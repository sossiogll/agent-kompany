"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolvePluginDir } = require("./policy");

// --plugin-dir passa all'agente tutto il plugin: a ogni giro gli si dà invece
// una copia con le sole skill scelte. Manifest, script, sottoagenti e comandi
// restano (le skill usano gli script del plugin) e il nome del plugin non
// cambia, così le skill restano `plugin:skill`. Le copie stanno fuori da ogni
// cartella in cui l'agente può scrivere; l'originale non si tocca mai.
// Non nella cartella temporanea: Claude Code nel sandbox sposta TMPDIR in una
// cartella scrivibile, e un'app avviata da lì la erediterebbe.
const defaultCopiesRoot = (home = os.homedir()) =>
	path.join(home, "Library", "Caches", "ai-company", "plugin-copies");
const COPIES_ROOT = process.env.AI_COMPANY_PLUGIN_COPIES || defaultCopiesRoot();

// Nomi di plugin e skill diventano cartelle: niente separatori né «..».
const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

const lstat = file => fs.lstatSync(file, { throwIfNoEntry: false });

// Il percorso vero anche se non esiste ancora: si risolve il pezzo che c'è.
function realPath(file) {
	const absolute = path.resolve(file);
	try {
		return fs.realpathSync(absolute);
	} catch {
		const parent = path.dirname(absolute);
		if (parent === absolute) return absolute;
		return path.join(realPath(parent), path.basename(absolute));
	}
}

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

/**
 * Un valore sbagliato di AI_COMPANY_PLUGIN_COPIES non deve far cancellare a
 * removeStaleCopies una cartella che conta. Le copie non stanno dentro
 * ai-company (né quindi in work/ o deliverables/) né nel repo, e non li
 * contengono; non sono la radice, la home o una sua madre, né stanno in
 * ~/.claude, dove ci sono i plugin installati.
 */
function checkCopiesRoot({
	aiRoot,
	repoRoot = aiRoot && path.dirname(aiRoot),
	home = os.homedir(),
	root = COPIES_ROOT
} = {}) {
	if (!aiRoot) throw new Error("Copie dei plugin: manca aiRoot da proteggere");
	const copies = realPath(root);
	const ai = realPath(aiRoot);
	// Senza repository (l'app del Mac, REPO_ROOT null) non ce n'è uno da proteggere.
	const repo = repoRoot ? realPath(repoRoot) : null;
	const casa = realPath(home);
	const fail = reason => {
		throw new Error(`La cartella delle copie dei plugin (${root}) ${reason}`);
	};
	if (copies === path.parse(copies).root) fail("non può essere la radice del disco");
	if (inside(casa, copies)) fail("non può essere la home né contenerla");
	// ~/.claude è spesso un link (gestori dei dotfile): vale anche dove punta.
	const claude = [path.join(casa, ".claude"), realPath(path.join(home, ".claude"))];
	if (claude.some(dir => inside(copies, dir))) fail("non può stare in ~/.claude");
	if (inside(copies, ai) || inside(ai, copies)) {
		fail(`non può stare dentro ${aiRoot} né contenerla`);
	}
	if (repo && (inside(copies, repo) || inside(repo, copies))) {
		fail(`non può stare dentro ${repoRoot} né contenerlo`);
	}
}

function installedDir(name, home, pluginsFile) {
	let dir;
	try {
		dir = SAFE_NAME.test(name) ? resolvePluginDir(name, home, pluginsFile) : undefined;
	} catch {
		dir = undefined;
	}
	if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
		throw new Error(`Plugin non installato: ${name}`);
	}
	const real = fs.realpathSync(dir);
	// Un manifest che è un link sparirebbe dalla copia, e col manifest il nome
	// del plugin: meglio fermarsi.
	const manifestDir = lstat(path.join(real, ".claude-plugin"));
	const manifest = manifestDir?.isDirectory()
		? lstat(path.join(real, ".claude-plugin", "plugin.json"))
		: undefined;
	if ((manifestDir && !manifestDir.isDirectory()) || (manifest && !manifest.isFile())) {
		throw new Error(`Plugin non valido: ${name}`);
	}
	return real;
}

// Una skill c'è se skills/, la sua cartella e il suo SKILL.md sono veri, non link.
function chosenSkills(name, dir, skills) {
	const prefix = `${name}:`;
	const chosen = skills.filter(s => s.startsWith(prefix)).map(s => s.slice(prefix.length));
	const skillsReal = lstat(path.join(dir, "skills"))?.isDirectory();
	for (const skill of chosen) {
		const skillDir = path.join(dir, "skills", skill);
		const ok =
			skillsReal &&
			SAFE_NAME.test(skill) &&
			lstat(skillDir)?.isDirectory() &&
			lstat(path.join(skillDir, "SKILL.md"))?.isFile();
		if (!ok) throw new Error(`Skill non disponibile: ${name}:${skill}`);
	}
	return new Set(chosen);
}

// Solo file e cartelle veri: i link simbolici (e socket e simili) non si
// seguono e non si copiano, così un plugin non porta ~/.ssh nella copia.
function copyTree(from, to, skip) {
	fs.mkdirSync(to, { mode: 0o700 });
	for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
		const source = path.join(from, entry.name);
		const target = path.join(to, entry.name);
		if (skip(source)) continue;
		if (entry.isDirectory()) {
			copyTree(source, target, skip);
		} else if (entry.isFile()) {
			fs.copyFileSync(source, target);
			fs.chmodSync(target, fs.lstatSync(source).mode & 0o755);
		}
	}
}

// Le cartelle dei giri: giro-<runId>-XXXXXX (o giro-XXXXXX senza runId), col
// suffisso di mkdtemp. removeStaleCopies toglie solo quelle.
const runPrefix = runId =>
	runId == null ? "giro-" : `giro-${String(runId).replace(/[^A-Za-z0-9_]/g, "_")}-`;
const RUN_DIR = /^giro-(?:[A-Za-z0-9_]+-)?[A-Za-z0-9]{6}$/;

/**
 * Per ogni plugin dell'agente una copia in COPIES_ROOT/<runId>-xxxxxx/<plugin>/
 * senza le cartelle `skills/<nome>` non scelte. Tutto si controlla prima di
 * copiare; se qualcosa va storto non resta niente. `cleanup` toglie le copie.
 */
function preparePluginCopies({ plugins, skills = [], home = os.homedir(), pluginsFile, runId }) {
	const sources = [...new Set(plugins)].map(name => {
		const dir = installedDir(name, home, pluginsFile);
		return { name, dir, chosen: chosenSkills(name, dir, skills) };
	});

	fs.mkdirSync(COPIES_ROOT, { recursive: true, mode: 0o700 });
	const runDir = fs.mkdtempSync(path.join(fs.realpathSync(COPIES_ROOT), runPrefix(runId)));
	const cleanup = () => fs.rmSync(runDir, { recursive: true, force: true });
	try {
		const dirs = sources.map(({ name, dir, chosen }) => {
			const skillsDir = path.join(dir, "skills");
			const skip = source =>
				path.dirname(source) === skillsDir &&
				!chosen.has(path.basename(source)) &&
				lstat(source)?.isDirectory();
			const target = path.join(runDir, name);
			copyTree(dir, target, skip);
			return target;
		});
		return { dirs, cleanup };
	} catch (error) {
		cleanup();
		throw error;
	}
}

/**
 * All'avvio: via le copie rimaste da uno spegnimento brusco. `guard` è quello
 * di checkCopiesRoot: se la cartella non passa il controllo non si cancella
 * niente. Si tolgono solo le cartelle vere (non i link) col nome di un giro;
 * la radice e tutto il resto restano.
 */
function removeStaleCopies(guard) {
	checkCopiesRoot(guard);
	let entries;
	try {
		entries = fs.readdirSync(COPIES_ROOT, { withFileTypes: true });
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw error;
	}
	for (const entry of entries) {
		if (entry.isDirectory() && RUN_DIR.test(entry.name)) {
			fs.rmSync(path.join(COPIES_ROOT, entry.name), { recursive: true, force: true });
		}
	}
}

module.exports = {
	COPIES_ROOT,
	checkCopiesRoot,
	defaultCopiesRoot,
	preparePluginCopies,
	removeStaleCopies
};
