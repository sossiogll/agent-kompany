"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { buildSettings, listDeniedFiles, resolvePluginDir } = require("../../lib/policy");

const T = "/r/ai-company/qrevely/tasks/t1";
const base = {
	phase: "analisi",
	taskDir: T,
	readDirs: ["/r/website"],
	deniedFiles: [],
	pluginDirs: ["/pl"],
	credentialFiles: [],
	domains: ["qrevely.com"]
};

test("analisi: deliverables chiusa per i tool e per la shell", () => {
	const s = buildSettings({ ...base, phase: "analisi" });
	assert.ok(s.permissions.deny.includes(`Write(/${T}/deliverables/**)`));
	assert.ok(s.permissions.deny.includes(`Edit(/${T}/deliverables/**)`));
	assert.ok(!s.permissions.allow.some(r => r.includes("/deliverables/")));
	expect(s.sandbox.filesystem.allowWrite).toStrictEqual([`${T}/work`]);
});

test("consegna: deliverables aperta, website sempre chiusa in scrittura", () => {
	const s = buildSettings({ ...base, phase: "consegna" });
	expect(s.sandbox.filesystem.allowWrite).toStrictEqual([`${T}/work`, `${T}/deliverables`]);
	assert.ok(s.permissions.allow.includes(`Write(/${T}/deliverables/**)`));
	assert.ok(!s.permissions.deny.some(r => r.includes("/deliverables/")));
	assert.ok(!s.permissions.allow.some(r => /^(Write|Edit)/.test(r) && r.includes("/website")));
});

test("le copie dei plugin si leggono da tool e shell, mai si scrivono", () => {
	const pluginDirs = ["/copie/7-a/claude-seo", "/copie/7-a/plugin-finto"];
	for (const phase of ["analisi", "consegna"]) {
		const s = buildSettings({ ...base, phase, pluginDirs });
		const { allowRead, allowWrite } = s.sandbox.filesystem;
		for (const dir of pluginDirs) {
			assert.ok(allowRead.includes(dir), dir);
			assert.ok(s.permissions.allow.includes(`Read(/${dir}/**)`), dir);
		}
		assert.ok(!allowWrite.some(dir => dir.startsWith("/copie")), phase);
		expect(s.sandbox.filesystem.denyWrite).toStrictEqual(pluginDirs);
		for (const dir of pluginDirs) {
			assert.ok(s.permissions.deny.includes(`Write(/${dir}/**)`), dir);
			assert.ok(s.permissions.deny.includes(`Edit(/${dir}/**)`), dir);
		}
		assert.ok(
			!s.permissions.allow.some(r => /^(Write|Edit)/.test(r) && r.includes("/copie")),
			phase
		);
	}
});

test("la shell non può uscire dal sandbox", () => {
	const s = buildSettings(base);
	assert.equal(s.sandbox.enabled, true);
	assert.equal(s.sandbox.allowUnsandboxedCommands, false);
	assert.equal(s.sandbox.failIfUnavailable, true);
	assert.equal(s.sandbox.filesystem.denyRead[0], "~/");
});

test("la lettura da shell è chiusa anche fuori dalla home", () => {
	const { denyRead } = buildSettings(base).sandbox.filesystem;
	for (const dir of ["/Users", "/Volumes"]) assert.ok(denyRead.includes(dir), dir);
	assert.ok(!denyRead.includes("/tmp"), "la shell di Claude Code ha bisogno di /tmp");
});

test(".env è chiuso per percorso assoluto", () => {
	const s = buildSettings(base);
	assert.ok(s.permissions.deny.includes("Read(//r/website/.env*)"));
	assert.ok(s.permissions.deny.includes("Read(//r/website/**/.env*)"));
});

test("i file negati sono negati per tool e shell", () => {
	const s = buildSettings({ ...base, deniedFiles: ["/r/website/dump.sql"] });
	assert.ok(s.permissions.deny.includes("Read(//r/website/dump.sql)"));
	assert.ok(s.permissions.deny.includes("Read(//r/website/dump.sql/**)"));
	assert.ok(s.sandbox.filesystem.denyRead.includes("/r/website/dump.sql"));
});

test("le credenziali si leggono solo dalla shell", () => {
	const s = buildSettings({
		...base,
		credentialFiles: ["~/.config/claude-seo/service-account.json"]
	});
	assert.ok(s.sandbox.filesystem.allowRead.includes("~/.config/claude-seo/service-account.json"));
	assert.ok(!s.permissions.allow.some(r => r.includes("service-account")));
});

test("la rete della shell è limitata ai domini indicati", () => {
	expect(buildSettings(base).sandbox.network.allowedDomains).toStrictEqual(["qrevely.com"]);
});

// La copia del repo dello sviluppatore: si scrive solo nella consegna, prima
// la legge e basta.
const CLONE = `${T}/repo`;

test("consegna: la copia del repo è scrivibile da tool e shell", () => {
	const s = buildSettings({ ...base, phase: "consegna", cloneDir: CLONE });
	expect(s.sandbox.filesystem.allowWrite).toStrictEqual([
		`${T}/work`,
		`${T}/deliverables`,
		CLONE
	]);
	assert.ok(s.permissions.allow.includes(`Write(/${CLONE}/**)`));
	assert.ok(s.permissions.allow.includes(`Edit(/${CLONE}/**)`));
	assert.ok(!s.permissions.deny.some(r => r.includes(`${CLONE}/`)));
});

test("analisi: la copia del repo si legge e non si scrive", () => {
	const s = buildSettings({ ...base, phase: "analisi", cloneDir: CLONE });
	expect(s.sandbox.filesystem.allowWrite).toStrictEqual([`${T}/work`]);
	assert.ok(s.permissions.deny.includes(`Write(/${CLONE}/**)`));
	assert.ok(s.permissions.deny.includes(`Edit(/${CLONE}/**)`));
	assert.ok(!s.permissions.allow.some(r => /^(Write|Edit)/.test(r) && r.includes(CLONE)));
	// La legge come il resto della cartella del task.
	assert.ok(s.permissions.allow.includes(`Read(/${T}/**)`));
	assert.ok(s.sandbox.filesystem.allowRead.includes(T));
});

test("cartelle in più da leggere, domini e strumenti si aggiungono", () => {
	const s = buildSettings({
		...base,
		phase: "consegna",
		extraRead: ["/n/node/v24"],
		extraDomains: ["registry.npmjs.org"],
		tools: ["mcp__sito__pagina"]
	});
	assert.ok(s.sandbox.filesystem.allowRead.includes("/n/node/v24"));
	assert.ok(s.permissions.allow.includes("Read(//n/node/v24/**)"));
	assert.ok(!s.sandbox.filesystem.allowWrite.includes("/n/node/v24"));
	expect(s.sandbox.network.allowedDomains).toStrictEqual(["qrevely.com", "registry.npmjs.org"]);
	assert.ok(s.permissions.allow.includes("mcp__sito__pagina"));
});

test("senza le aggiunte dello sviluppatore le impostazioni restano quelle di prima", () => {
	for (const phase of ["analisi", "consegna"]) {
		const plain = buildSettings({ ...base, phase });
		const empty = buildSettings({
			...base,
			phase,
			cloneDir: null,
			extraRead: [],
			extraDomains: [],
			tools: []
		});
		expect(empty).toStrictEqual(plain);
		assert.ok(!JSON.stringify(plain).includes("/repo"), phase);
	}
});

// Ricerca e lettura web sono permessi dell'agente: senza, in deny.
test("WebSearch e WebFetch in allow solo se permessi, altrimenti in deny", () => {
	const off = buildSettings(base);
	for (const tool of ["WebSearch", "WebFetch"]) {
		assert.ok(!off.permissions.allow.includes(tool), tool);
		assert.ok(off.permissions.deny.includes(tool), tool);
	}
	const on = buildSettings({ ...base, webSearch: true, webFetch: true });
	for (const tool of ["WebSearch", "WebFetch"]) {
		assert.ok(on.permissions.allow.includes(tool), tool);
		assert.ok(!on.permissions.deny.includes(tool), tool);
	}
	const search = buildSettings({ ...base, webSearch: true, webFetch: false });
	assert.ok(search.permissions.allow.includes("WebSearch"));
	assert.ok(search.permissions.deny.includes("WebFetch"));
	assert.ok(!search.permissions.allow.includes("WebFetch"));
});

function tempRepo(
	real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-policy-")))
) {
	fs.mkdirSync(real, { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd: real });
	fs.mkdirSync(path.join(real, "website", "wp-content", "cache"), { recursive: true });
	fs.writeFileSync(
		path.join(real, ".gitignore"),
		"dump.sql\n.env-prod\nwebsite/wp-content/cache/\n"
	);
	fs.writeFileSync(path.join(real, "website", "index.php"), "<?php");
	fs.writeFileSync(path.join(real, "website", "dump.sql"), "x");
	fs.writeFileSync(path.join(real, "website", ".env-prod"), "x");
	fs.writeFileSync(path.join(real, "website", ".env.example"), "x");
	fs.writeFileSync(path.join(real, "website", "wp-content", "cache", "a.html"), "x");
	execFileSync("git", ["add", ".gitignore", "website/index.php", "website/.env.example"], {
		cwd: real
	});
	return real;
}

test("listDeniedFiles usa il git della cartella, anche dentro un repo che la ignora", () => {
	const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-outer-")));
	execFileSync("git", ["init", "-q"], { cwd: outer });
	fs.writeFileSync(path.join(outer, ".gitignore"), "inner/\n");
	const inner = tempRepo(path.join(outer, "inner"));
	fs.writeFileSync(path.join(inner, "website", "nuovo.txt"), "x");
	const site = path.join(inner, "website");
	const denied = listDeniedFiles([site]);
	expect([...denied].sort()).toStrictEqual(
		[".env-prod", ".env.example", "dump.sql", "nuovo.txt", "wp-content", "wp-content/cache"]
			.map(file => path.join(site, file))
			.sort()
	);
});

test("listDeniedFiles: una cartella che è la radice del suo repository", () => {
	const repo = tempRepo();
	fs.writeFileSync(path.join(repo, "appunti.txt"), "x");
	const denied = listDeniedFiles([repo]);
	expect([...denied].sort()).toStrictEqual(
		[
			"appunti.txt",
			"website/.env-prod",
			"website/.env.example",
			"website/dump.sql",
			"website/wp-content",
			"website/wp-content/cache"
		]
			.map(file => path.join(repo, file))
			.sort()
	);
});

test("listDeniedFiles: una cartella fuori da git è un errore", () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-nogit-")));
	assert.throws(() => listDeniedFiles([dir]), /fuori da git/);
});

test("listDeniedFiles trova i file ignorati da git e i .env", () => {
	const repo = tempRepo();
	const denied = listDeniedFiles([path.join(repo, "website")]);
	assert.ok(denied.includes(path.join(repo, "website", "dump.sql")));
	assert.ok(denied.includes(path.join(repo, "website", ".env-prod")));
	assert.ok(denied.includes(path.join(repo, "website", ".env.example")));
	assert.ok(!denied.includes(path.join(repo, "website", "index.php")));
});

test("listDeniedFiles toglie la barra finale dalle cartelle ignorate", () => {
	const repo = tempRepo();
	const denied = listDeniedFiles([path.join(repo, "website")]);
	assert.ok(denied.includes(path.join(repo, "website", "wp-content", "cache")));
});

test("listDeniedFiles chiude anche i file non ancora versionati", () => {
	const repo = tempRepo();
	fs.writeFileSync(path.join(repo, "website", "appunti.txt"), "x");
	const denied = listDeniedFiles([path.join(repo, "website")]);
	assert.ok(denied.includes(path.join(repo, "website", "appunti.txt")));
});

test("resolvePluginDir legge il percorso di installazione", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-home-"));
	fs.mkdirSync(path.join(home, ".claude", "plugins"), { recursive: true });
	fs.writeFileSync(
		path.join(home, ".claude", "plugins", "installed_plugins.json"),
		JSON.stringify({
			plugins: { "claude-seo@mercato": [{ installPath: "/pl/claude-seo/2.5.0" }] }
		})
	);
	assert.equal(resolvePluginDir("claude-seo", home), "/pl/claude-seo/2.5.0");
	assert.throws(() => resolvePluginDir("altro", home));
});

// La cartella di lavoro di un agente: si legge come le readDirs, si scrive solo
// in consegna, il suo .git mai.
const WORK_DIR = "/r/.worktrees/website";

test("consegna: la cartella di lavoro si scrive, il suo .git no", () => {
	const s = buildSettings({
		...base,
		phase: "consegna",
		readDirs: [WORK_DIR],
		workDirs: [WORK_DIR]
	});
	assert.ok(s.sandbox.filesystem.allowWrite.includes(WORK_DIR));
	assert.ok(s.permissions.allow.includes(`Write(/${WORK_DIR}/**)`));
	expect(s.sandbox.filesystem.denyWrite).toContain(`${WORK_DIR}/.git`);
	assert.ok(s.permissions.deny.includes(`Write(/${WORK_DIR}/.git)`));
	assert.ok(s.permissions.deny.includes(`Edit(/${WORK_DIR}/.git/**)`));
});

test("analisi: la cartella di lavoro si legge e non si scrive", () => {
	const s = buildSettings({ ...base, phase: "analisi", readDirs: [WORK_DIR], workDirs: [WORK_DIR] });
	assert.ok(!s.sandbox.filesystem.allowWrite.includes(WORK_DIR));
	assert.ok(s.permissions.deny.includes(`Write(/${WORK_DIR}/**)`));
	assert.ok(s.permissions.allow.includes(`Read(/${WORK_DIR}/**)`));
	assert.ok(s.sandbox.filesystem.allowRead.includes(WORK_DIR));
});

test("consegna: i file che i comandi per applicare usano non si scrivono", () => {
	const script = `${WORK_DIR}/scripts/applica.sh`;
	const compose = `${WORK_DIR}/compose.yaml`;
	const s = buildSettings({
		...base,
		phase: "consegna",
		readDirs: [WORK_DIR],
		workDirs: [WORK_DIR],
		protectedFiles: [script, compose]
	});
	expect(s.sandbox.filesystem.denyWrite).toEqual(expect.arrayContaining([script, compose]));
	for (const file of [script, compose])
		for (const tool of ["Write", "Edit"])
			assert.ok(s.permissions.deny.includes(`${tool}(/${file})`));
	// Il resto della cartella si scrive come prima.
	assert.ok(s.permissions.allow.includes(`Write(/${WORK_DIR}/**)`));
});
