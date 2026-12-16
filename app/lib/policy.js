"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

// Il sandbox di macOS copre solo la shell; i tool Read/Write/Edit seguono le
// regole dei permessi. Le due liste vanno tenute allineate.
//
// Le aggiunte dello sviluppatore: `cloneDir` è la sua copia del repo, dentro la
// cartella del task e quindi sempre leggibile, scrivibile solo in consegna;
// `workDirs` le cartelle in scrittura dell'agente (vanno anche fra le
// readDirs, per leggerle), scrivibili solo in consegna e mai nel loro .git;
// `extraRead` le cartelle in più da leggere (Node e npm), `extraDomains` i
// domini in più, `tools` le regole in più di permissions.allow.
// `protectedFiles` (assoluti) sono i file delle cartelle in scrittura che i
// comandi per applicare usano sul Mac (lib/applica): mai scrivibili.
//
// Ricerca (`webSearch`) e lettura delle pagine web (`webFetch`) sono permessi
// dell'agente: senza, lo strumento è in deny, non solo fuori da allow.

const rule = (tool, absolute) => `${tool}(/${absolute})`;

function buildSettings({
	phase,
	taskDir,
	readDirs,
	deniedFiles,
	pluginDirs,
	credentialFiles,
	domains,
	cloneDir = null,
	workDirs = [],
	extraRead = [],
	extraDomains = [],
	tools = [],
	protectedFiles = [],
	webSearch = false,
	webFetch = false
}) {
	const work = `${taskDir}/work`;
	const deliverables = `${taskDir}/deliverables`;
	const delivery = phase === "consegna";

	const writeRules = dir => [rule("Write", `${dir}/**`), rule("Edit", `${dir}/**`)];
	// Le cartelle in scrittura si scrivono come la copia: solo in consegna. Il
	// loro .git mai: git ci lavora il programma, con hook e config di quel repo.
	const clone = [cloneDir, ...workDirs].filter(Boolean);
	const gitOf = workDirs.map(dir => `${dir}/.git`);
	const web = { WebFetch: webFetch === true, WebSearch: webSearch === true };
	const webTools = allowed => Object.keys(web).filter(tool => web[tool] === allowed);

	const allow = [
		rule("Read", `${taskDir}/**`),
		...readDirs.map(dir => rule("Read", `${dir}/**`)),
		...pluginDirs.map(dir => rule("Read", `${dir}/**`)),
		...extraRead.map(dir => rule("Read", `${dir}/**`)),
		...writeRules(work),
		...(delivery ? [deliverables, ...clone].flatMap(writeRules) : []),
		"Bash",
		...webTools(true),
		"Skill",
		"Agent",
		...tools
	];

	// Le copie dei plugin si leggono soltanto: chiuse in scrittura per nome,
	// anche se una regola più larga aprisse la cartella che le contiene.
	const deny = [
		...readDirs.flatMap(dir => [rule("Read", `${dir}/.env*`), rule("Read", `${dir}/**/.env*`)]),
		...pluginDirs.flatMap(writeRules),
		...deniedFiles.flatMap(file => [rule("Read", file), rule("Read", `${file}/**`)]),
		...(delivery ? [] : [deliverables, ...clone].flatMap(writeRules)),
		...gitOf.flatMap(dir => [rule("Write", dir), rule("Edit", dir), ...writeRules(dir)]),
		...protectedFiles.flatMap(file => [rule("Write", file), rule("Edit", file)]),
		...webTools(false)
	];

	return {
		permissions: { allow, deny },
		sandbox: {
			enabled: true,
			allowUnsandboxedCommands: false,
			failIfUnavailable: true,
			filesystem: {
				denyRead: ["~/", "/Users", "/Volumes", ...deniedFiles],
				allowRead: [...readDirs, taskDir, ...pluginDirs, ...credentialFiles, ...extraRead],
				allowWrite: delivery ? [work, deliverables, ...clone] : [work],
				denyWrite: [...pluginDirs, ...gitOf, ...protectedFiles]
			},
			network: { allowedDomains: [...domains, ...extraDomains] }
		}
	};
}

function gitList(repoRoot, args, relative) {
	const output = execFileSync(
		"git",
		["-C", repoRoot, "ls-files", "-z", ...args, "--", relative],
		{
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024
		}
	);
	return output.split("\0").filter(Boolean);
}

function gitRoot(dir) {
	try {
		return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"]
		}).trim();
	} catch {
		throw new Error(`Cartella da leggere fuori da git: ${dir}`);
	}
}

// Di ogni cartella leggibile restano aperti solo i file versionati: ignorati e
// non ancora aggiunti restano chiusi, e i .env lo sono anche se versionati.
// Conta il git della cartella stessa: un worktree dentro il repo principale è
// tutto ignorato per quest'ultimo. I percorsi restano espressi come readDirs.
function listDeniedFiles(readDirs) {
	const denied = readDirs.flatMap(dir => {
		const root = gitRoot(dir);
		const relative = path.relative(root, fs.realpathSync(dir));
		// La cartella che è la radice del suo repository: git non accetta un
		// pathspec vuoto, «.» vale tutto il repository.
		const pathspec = relative || ".";
		const files = [
			...gitList(root, ["-o", "-i", "--exclude-standard", "--directory"], pathspec),
			...gitList(root, ["-o", "--exclude-standard", "--directory"], pathspec),
			...gitList(root, ["-c"], pathspec).filter(file =>
				path.basename(file).startsWith(".env")
			)
		];
		return files.map(file => path.join(dir, path.relative(relative, file.replace(/\/$/, ""))));
	});
	return [...new Set(denied)];
}

// Di ogni cartella leggibile restano chiusi ignorati e non versionati
// (listDeniedFiles); nelle cartelle in scrittura però node_modules serve al
// build, anche quando stanno dentro una cartella in lettura. Lo usano il
// runner e la verifica del recinto di Codex (scripts/verifica-recinto-codex.mjs).
function deniedOf(readOnly, workDirs) {
	const inWork = file =>
		workDirs.some(dir => file === dir || file.startsWith(`${dir}${path.sep}`));
	const isModules = file => path.basename(file) === "node_modules";
	return [
		...listDeniedFiles(readOnly).filter(file => !(isModules(file) && inWork(file))),
		...listDeniedFiles(workDirs).filter(file => !isModules(file))
	];
}

function pluginsFileOf(home) {
	return path.join(home, ".claude", "plugins", "installed_plugins.json");
}

/** I plugin installati da Claude Code: nome (senza `@mercato`) e cartella. */
function listPlugins(file) {
	const { plugins } = JSON.parse(fs.readFileSync(file, "utf8"));
	const found = new Map();
	for (const [key, installs] of Object.entries(plugins ?? {})) {
		const at = key.indexOf("@");
		const id = at < 0 ? key : key.slice(0, at);
		const dir = Array.isArray(installs) ? installs[0]?.installPath : undefined;
		if (id && typeof dir === "string" && !found.has(id)) found.set(id, dir);
	}
	return [...found].map(([id, dir]) => ({ id, dir }));
}

function resolvePluginDir(name, home = os.homedir(), file = pluginsFileOf(home)) {
	const { plugins } = JSON.parse(fs.readFileSync(file, "utf8"));
	const key = Object.keys(plugins).find(k => k.startsWith(`${name}@`));
	const installPath = key && plugins[key][0]?.installPath;
	if (!installPath) throw new Error(`Plugin ${name} non installato`);
	return installPath;
}

/** Le skill di un plugin: le cartelle di `skills/` con un SKILL.md, in ordine. */
function listSkills(pluginDir) {
	const dir = path.join(pluginDir, "skills");
	let entries;
	try {
		entries = fs.readdirSync(dir);
	} catch {
		return [];
	}
	return entries
		.filter(name =>
			fs.statSync(path.join(dir, name, "SKILL.md"), { throwIfNoEntry: false })?.isFile()
		)
		.sort();
}

module.exports = {
	buildSettings,
	deniedOf,
	gitRoot,
	listDeniedFiles,
	listPlugins,
	listSkills,
	pluginsFileOf,
	resolvePluginDir
};
