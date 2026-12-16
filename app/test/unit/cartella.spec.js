"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { commitFolder, openFolder } = require("../../lib/cartella");

const GIT_ENV = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "Prova",
	GIT_AUTHOR_EMAIL: "prova@example.com",
	GIT_COMMITTER_NAME: "Prova",
	GIT_COMMITTER_EMAIL: "prova@example.com"
};
const saved = {};
for (const key of Object.keys(GIT_ENV)) saved[key] = process.env[key];
Object.assign(process.env, GIT_ENV);
afterAll(() => {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let root;
let worktree;
beforeEach(() => {
	// Come il repo vero: uno spazio nel nome e il ramo in un worktree.
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cartella ")));
	git(root, "init", "-q", "-b", "main");
	fs.mkdirSync(path.join(root, "website", "tema"), { recursive: true });
	fs.writeFileSync(path.join(root, "website", "tema", "style.css"), "a {}\n");
	fs.writeFileSync(path.join(root, "README.md"), "repo\n");
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "primo");
	git(root, "branch", "website");
	worktree = path.join(root, ".worktrees", "website");
	git(root, "worktree", "add", "-q", worktree, "website");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("openFolder", () => {
	test("una cartella del worktree sul ramo giusto si apre", () => {
		const folder = openFolder(path.join(worktree, "website"), "website");
		assert.equal(folder.top, worktree);
		assert.equal(folder.ramo, "website");
		assert.equal(folder.head, git(worktree, "rev-parse", "HEAD"));
	});

	test("una cartella che non c'è si rifiuta", () => {
		assert.throws(
			() => openFolder(path.join(root, "manca"), "website"),
			/La cartella di lavoro non c'è/
		);
	});

	test("sul ramo sbagliato si rifiuta e dice quale ramo ha", () => {
		assert.throws(
			() => openFolder(root, "website"),
			/La cartella di lavoro è sul ramo main, non su website/
		);
	});

	test("con modifiche non salvate si rifiuta, se si chiede pulita", () => {
		fs.writeFileSync(path.join(worktree, "README.md"), "cambiato\n");
		assert.doesNotThrow(() => openFolder(worktree, "website"));
		assert.throws(
			() => openFolder(worktree, "website", { clean: true }),
			/modifiche non salvate \(1 file\)/
		);
	});
});

describe("commitFolder", () => {
	test("fa un commit sul ramo con le modifiche della cartella, a nome dell'agente", () => {
		const dir = path.join(worktree, "website");
		const folder = openFolder(dir, "website", { clean: true });
		fs.writeFileSync(path.join(dir, "tema", "style.css"), "a { color: red }\n");
		fs.writeFileSync(path.join(dir, "tema", "nuovo.css"), "b {}\n");
		const result = commitFolder(folder, { nome: "Leo", titolo: "Home più rossa", id: "t-1" });
		assert.equal(result.base, folder.head);
		assert.equal(result.commits.length, 1);
		assert.equal(result.commits[0].titolo, "Home più rossa");
		assert.equal(git(worktree, "rev-parse", "website"), result.commits[0].sha);
		assert.equal(git(worktree, "log", "-1", "--format=%an"), "Leo");
		expect(result.file).toStrictEqual([
			{ path: "website/tema/nuovo.css", aggiunte: 1, tolte: 0 },
			{ path: "website/tema/style.css", aggiunte: 1, tolte: 1 }
		]);
		assert.equal(git(worktree, "status", "--porcelain"), "");
	});

	test("fuori dalla cartella non committa niente", () => {
		const dir = path.join(worktree, "website");
		const folder = openFolder(dir, "website", { clean: true });
		fs.writeFileSync(path.join(dir, "tema", "style.css"), "a { color: red }\n");
		fs.writeFileSync(path.join(worktree, "README.md"), "fuori\n");
		const result = commitFolder(folder, { nome: "Leo", titolo: "x", id: "t-1" });
		expect(result.file.map(f => f.path)).toStrictEqual(["website/tema/style.css"]);
		assert.equal(git(worktree, "status", "--porcelain"), "M README.md");
	});

	test("senza modifiche nessun commit", () => {
		const folder = openFolder(worktree, "website", { clean: true });
		const result = commitFolder(folder, { nome: "Leo", titolo: "x", id: "t-1" });
		expect(result).toMatchObject({ base: folder.head, commits: [], file: [] });
		assert.equal(git(worktree, "rev-parse", "HEAD"), folder.head);
	});

	test("un repo git creato dentro la cartella non entra nel commit", () => {
		const folder = openFolder(worktree, "website", { clean: true });
		const nested = path.join(worktree, "website", "dentro");
		fs.mkdirSync(nested);
		git(nested, "init", "-q");
		fs.writeFileSync(path.join(nested, "x.txt"), "x\n");
		git(nested, "add", "-A");
		git(nested, "commit", "-q", "-m", "dentro");
		assert.throws(
			() => commitFolder(folder, { nome: "Leo", titolo: "x", id: "t-1" }),
			/repository git dentro la cartella di lavoro: website\/dentro/
		);
		assert.equal(git(worktree, "rev-parse", "HEAD"), folder.head);
		assert.equal(git(worktree, "diff", "--cached", "--name-only"), "");
	});

	test("se nel frattempo la cartella ha cambiato ramo, non committa", () => {
		const folder = openFolder(worktree, "website", { clean: true });
		git(worktree, "switch", "-q", "-c", "altro");
		fs.writeFileSync(path.join(worktree, "README.md"), "cambiato\n");
		assert.throws(
			() => commitFolder(folder, { nome: "Leo", titolo: "x", id: "t-1" }),
			/è sul ramo altro, non su website/
		);
	});
});
