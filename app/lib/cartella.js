"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { SITE, branchWarnings, linkedFiles } = require("./devrepo");

// La cartella di lavoro di un agente: una cartella di un repository git (di
// solito un worktree, come .worktrees/website) su un ramo scelto da chi lo
// configura. L'agente ne modifica solo i file; git lo usa soltanto il
// programma, prima del giro per controllarla e dopo la consegna per il commit.

// Modo git di un sottomodulo: un repository creato dall'agente dentro la
// cartella entrerebbe così, e chi fa checkout lo seguirebbe.
const GITLINK = "160000";

// Mai una shell; gli hook e la firma dei commit non girano. `env` fissa il
// repository: dopo il giro git non deve cercarlo dalla cartella, dove l'agente
// può aver creato un .git suo.
function git(cwd, args, env = {}) {
	return execFileSync(
		"git",
		["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
		{
			cwd,
			encoding: "utf8",
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
			maxBuffer: 64 * 1024 * 1024,
			stdio: ["ignore", "pipe", "pipe"]
		}
	);
}

function isRealDir(dir) {
	try {
		return fs.statSync(dir).isDirectory();
	} catch {
		return false;
	}
}

function currentBranch(cwd, env) {
	try {
		return git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"], env).trim();
	} catch {
		return "";
	}
}

function assertBranch(cwd, ramo, env) {
	const branch = currentBranch(cwd, env);
	if (!branch) throw new Error(`La cartella di lavoro non è su un ramo: va messa su ${ramo}`);
	if (branch !== ramo)
		throw new Error(`La cartella di lavoro è sul ramo ${branch}, non su ${ramo}`);
}

/**
 * Controlla la cartella di lavoro prima di un giro: c'è, sta in un repository
 * git ed è sul ramo `ramo`. Con `clean` (la consegna) il repository non ha
 * modifiche non salvate: finirebbero nel commit dell'agente. Restituisce
 * quello che serve a commitFolder, letto prima che l'agente ci scriva.
 */
function openFolder(abs, ramo, { clean = false } = {}) {
	if (!isRealDir(abs)) throw new Error(`La cartella di lavoro non c'è: ${abs}`);
	let top;
	let gitDir;
	try {
		top = git(abs, ["rev-parse", "--show-toplevel"]).trim();
		gitDir = git(abs, ["rev-parse", "--absolute-git-dir"]).trim();
	} catch {
		throw new Error(`La cartella di lavoro non è in un repository git: ${abs}`);
	}
	const env = { GIT_DIR: gitDir, GIT_WORK_TREE: top };
	assertBranch(top, ramo, env);
	if (clean) {
		const changes = git(top, ["status", "--porcelain=v1", "--untracked-files=all"], env)
			.split("\n")
			.filter(Boolean).length;
		if (changes > 0)
			throw new Error(
				`Nella cartella di lavoro ci sono modifiche non salvate (${changes} file): fai il commit o annullale, poi riprova`
			);
	}
	const head = git(top, ["rev-parse", "HEAD"], env).trim();
	return { abs, top, gitDir, ramo, head, rel: path.relative(top, abs) || "." };
}

/**
 * Dopo la consegna: un commit sul ramo con quello che è cambiato dentro la
 * cartella, a nome dell'agente. Fuori dalla cartella non si prende niente.
 * Un repository git creato dentro la cartella ferma il commit. Restituisce
 * base, commit (zero o uno), file con le righe e gli avvisi, come un ramo
 * consegnato dallo sviluppatore.
 */
function commitFolder(folder, { nome, titolo, id }) {
	const { top, gitDir, ramo, rel } = folder;
	const email = `${nome}@agenti.ai-company.invalid`;
	const env = {
		GIT_DIR: gitDir,
		GIT_WORK_TREE: top,
		GIT_AUTHOR_NAME: nome,
		GIT_AUTHOR_EMAIL: email,
		GIT_COMMITTER_NAME: nome,
		GIT_COMMITTER_EMAIL: email
	};
	assertBranch(top, ramo, env);
	const base = git(top, ["rev-parse", "HEAD"], env).trim();
	git(top, ["add", "-A", "--", rel], env);

	const raw = git(top, ["diff", "--cached", "--raw", "--no-renames", "-z"], env).split("\0");
	const staged = [];
	const nested = [];
	for (let i = 0; i + 1 < raw.length; i += 2) {
		const [before, after] = raw[i].slice(1).split(" ");
		staged.push(raw[i + 1]);
		if (before === GITLINK || after === GITLINK) nested.push(raw[i + 1]);
	}
	if (nested.length) {
		git(top, ["reset", "-q"], env);
		throw new Error(
			`C'è un repository git dentro la cartella di lavoro: ${nested.join(", ")}. Toglilo e riprova`
		);
	}
	if (staged.length === 0) return { base, commits: [], file: [], avvisi: [] };

	git(top, ["commit", "-q", "--no-verify", "-m", titolo, "-m", `Task ${id} di ${nome}`], env);
	const sha = git(top, ["rev-parse", "HEAD"], env).trim();
	const file = git(top, ["diff", "--numstat", "--no-renames", "-z", base, sha], env)
		.split("\0")
		.filter(Boolean)
		.map(entry => {
			const [added, removed, ...rest] = entry.split("\t");
			return {
				path: rest.join("\t"),
				aggiunte: Number(added) || 0,
				tolte: Number(removed) || 0
			};
		});
	// Gli avvisi sul tema valgono solo nel repository del sito.
	const site = isRealDir(path.join(top, SITE.theme));
	const avvisi = site
		? branchWarnings(
				top,
				base,
				sha,
				file.map(f => f.path)
			)
		: linkedFiles(top, base, sha);
	return { base, commits: [{ sha, titolo }], file, avvisi };
}

module.exports = { commitFolder, openFolder };
