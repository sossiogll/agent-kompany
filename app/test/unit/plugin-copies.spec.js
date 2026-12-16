"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
	COPIES_ROOT,
	checkCopiesRoot,
	preparePluginCopies,
	removeStaleCopies
} = require("../../lib/plugin-copies");
const { fakePluginHome, listTree, pluginDirOf } = require("../helpers/plugins");

const runs = () => (fs.existsSync(COPIES_ROOT) ? fs.readdirSync(COPIES_ROOT) : []);

// ai-company dei test: quella che il runner protegge.
const GUARD = { aiRoot: process.env.AI_COMPANY_ROOT };

afterEach(() => removeStaleCopies(GUARD));

test("i test lavorano su una cartella di copie usa e getta", () => {
	assert.notEqual(COPIES_ROOT, path.join(os.tmpdir(), "ai-company-plugin"));
	assert.ok(COPIES_ROOT.startsWith(os.tmpdir()), COPIES_ROOT);
});

test("la copia ha tutto il plugin tranne le skill non scelte", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno", "due", "tre"] });
	const original = pluginDirOf(home, "finto");
	const before = listTree(original);

	const { dirs, cleanup } = preparePluginCopies({
		plugins: ["finto"],
		skills: ["finto:due"],
		home,
		runId: 7
	});

	assert.equal(dirs.length, 1);
	const copy = dirs[0];
	assert.ok(copy.startsWith(fs.realpathSync(COPIES_ROOT) + path.sep), copy);
	assert.equal(path.basename(copy), "finto");
	expect(listTree(copy)).toStrictEqual([
		".claude-plugin",
		".claude-plugin/plugin.json",
		"agents",
		"agents/x.md",
		"scripts",
		"scripts/a.py",
		"skills",
		"skills/due",
		"skills/due/SKILL.md"
	]);
	assert.equal(
		fs.readFileSync(path.join(copy, ".claude-plugin", "plugin.json"), "utf8"),
		'{"name":"finto"}'
	);
	expect(listTree(original)).toStrictEqual(before);

	cleanup();
	assert.ok(!fs.existsSync(copy));
	expect(runs()).toStrictEqual([]);
});

test("una copia per plugin, ognuno con le sue skill", () => {
	const home = fakePluginHome("ai-company-copie-", { uno: ["a", "b"], due: ["c"] });
	const { dirs, cleanup } = preparePluginCopies({
		plugins: ["uno", "due"],
		skills: ["uno:b", "due:c"],
		home,
		runId: 1
	});
	expect(dirs.map(dir => path.basename(dir))).toStrictEqual(["uno", "due"]);
	assert.equal(path.dirname(dirs[0]), path.dirname(dirs[1]));
	expect(fs.readdirSync(path.join(dirs[0], "skills"))).toStrictEqual(["b"]);
	expect(fs.readdirSync(path.join(dirs[1], "skills"))).toStrictEqual(["c"]);
	cleanup();
});

test("due giri dello stesso agente non si pestano i piedi", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const params = { plugins: ["finto"], skills: ["finto:uno"], home, runId: 3 };
	const first = preparePluginCopies(params);
	const second = preparePluginCopies(params);
	assert.notEqual(first.dirs[0], second.dirs[0]);
	first.cleanup();
	assert.ok(fs.existsSync(second.dirs[0]));
	second.cleanup();
});

test("skill scelta sparita: errore chiaro e nessuna copia lasciata", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno", "due"] });
	assert.throws(
		() =>
			preparePluginCopies({
				plugins: ["finto"],
				skills: ["finto:due", "finto:quattro"],
				home,
				runId: 2
			}),
		{ message: "Skill non disponibile: finto:quattro" }
	);
	expect(runs()).toStrictEqual([]);
});

test("una skill con un percorso al posto del nome non è disponibile", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	for (const skill of ["..", "../finto/skills/uno", "uno/../uno"]) {
		assert.throws(
			() => preparePluginCopies({ plugins: ["finto"], skills: [`finto:${skill}`], home }),
			{ message: `Skill non disponibile: finto:${skill}` }
		);
	}
	expect(runs()).toStrictEqual([]);
});

test("plugin non più installato: errore chiaro e nessuna copia", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	assert.throws(() => preparePluginCopies({ plugins: ["sparito"], skills: [], home }), {
		message: "Plugin non installato: sparito"
	});
	fs.rmSync(pluginDirOf(home, "finto"), { recursive: true });
	assert.throws(() => preparePluginCopies({ plugins: ["finto"], skills: [], home }), {
		message: "Plugin non installato: finto"
	});
	expect(runs()).toStrictEqual([]);
});

test("i link simbolici dentro il plugin non si seguono e non si copiano", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno", "due"] });
	const original = pluginDirOf(home, "finto");
	const ssh = path.join(home, ".ssh");
	fs.mkdirSync(ssh);
	fs.writeFileSync(path.join(ssh, "id_ed25519"), "chiave finta\n");
	fs.symlinkSync(ssh, path.join(original, "scripts", "ssh"));
	fs.symlinkSync(path.join(ssh, "id_ed25519"), path.join(original, "scripts", "chiave"));
	// Una skill scelta che è solo un link: non disponibile, non la si segue.
	fs.symlinkSync(ssh, path.join(original, "skills", "finta"));

	const { dirs, cleanup } = preparePluginCopies({
		plugins: ["finto"],
		skills: ["finto:uno"],
		home
	});
	expect(fs.readdirSync(path.join(dirs[0], "scripts"))).toStrictEqual(["a.py"]);
	assert.doesNotMatch(listTree(dirs[0]).join("\n"), /id_ed25519|ssh|chiave|finta/);
	cleanup();

	assert.throws(
		() => preparePluginCopies({ plugins: ["finto"], skills: ["finto:finta"], home }),
		{
			message: "Skill non disponibile: finto:finta"
		}
	);
	assert.ok(fs.existsSync(path.join(ssh, "id_ed25519")));
});

test("removeStaleCopies toglie le copie rimaste da uno spegnimento brusco", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const { dirs } = preparePluginCopies({ plugins: ["finto"], skills: ["finto:uno"], home });
	assert.ok(fs.existsSync(dirs[0]));
	assert.match(path.basename(path.dirname(dirs[0])), /^giro-[A-Za-z0-9]{6}$/);
	removeStaleCopies(GUARD);
	assert.ok(!fs.existsSync(path.dirname(dirs[0])));
	expect(runs()).toStrictEqual([]);
	assert.ok(fs.existsSync(pluginDirOf(home, "finto")));
	removeStaleCopies(GUARD);
});

test("removeStaleCopies toglie solo le cartelle dei giri, non la radice né altro", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const { dirs } = preparePluginCopies({
		plugins: ["finto"],
		skills: ["finto:uno"],
		home,
		runId: 12
	});
	const run = path.dirname(dirs[0]);
	assert.match(path.basename(run), /^giro-12-[A-Za-z0-9]{6}$/);
	const root = fs.realpathSync(COPIES_ROOT);
	const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-fuori-")));
	fs.mkdirSync(path.join(outside, "giro-1-abcdef"));
	fs.writeFileSync(path.join(root, "nota.txt"), "nota\n");
	fs.mkdirSync(path.join(root, "documenti"));
	fs.writeFileSync(path.join(root, "documenti", "a.txt"), "a\n");
	// Un link che ha il nome di un giro: è un link, non si tocca e non si segue.
	fs.symlinkSync(path.join(outside, "giro-1-abcdef"), path.join(root, "giro-2-abcdef"));
	fs.symlinkSync(outside, path.join(root, "collegamento"));

	removeStaleCopies(GUARD);

	expect(fs.readdirSync(root).sort()).toStrictEqual([
		"collegamento",
		"documenti",
		"giro-2-abcdef",
		"nota.txt"
	]);
	assert.ok(fs.existsSync(path.join(root, "documenti", "a.txt")));
	assert.ok(fs.existsSync(path.join(outside, "giro-1-abcdef")));
	for (const name of ["collegamento", "documenti", "giro-2-abcdef", "nota.txt"]) {
		fs.rmSync(path.join(root, name), { recursive: true, force: true });
	}
});

test("checkCopiesRoot: le copie non stanno dentro ai-company né la contengono", () => {
	const message = /La cartella delle copie dei plugin/;
	const check = aiRoot => checkCopiesRoot({ aiRoot });
	assert.throws(() => check(path.join(COPIES_ROOT, "ai-company")), message);
	assert.throws(() => check(COPIES_ROOT), message);
	assert.throws(() => check(path.dirname(COPIES_ROOT)), message);
	check(path.join(os.tmpdir(), "altrove", "ai-company"));
});

test("checkCopiesRoot: mai la radice, la home, ~/.claude o il repo", () => {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-casa-")));
	const repoRoot = path.join(os.tmpdir(), "altrove");
	const guard = { aiRoot: path.join(repoRoot, "ai-company"), repoRoot, home };
	const message = /La cartella delle copie dei plugin/;
	for (const root of [
		"/",
		home,
		path.dirname(home),
		path.join(home, ".claude"),
		path.join(home, ".claude", "plugins"),
		repoRoot,
		path.join(repoRoot, "website")
	]) {
		assert.throws(() => checkCopiesRoot({ ...guard, root }), message, root);
	}
	checkCopiesRoot({
		...guard,
		root: path.join(home, "Library", "Caches", "ai-company", "plugin-copies")
	});
});

test("removeStaleCopies con un valore sbagliato non cancella niente", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const wrong = path.join(home, ".claude", "plugins");
	const previous = process.env.AI_COMPANY_PLUGIN_COPIES;
	process.env.AI_COMPANY_PLUGIN_COPIES = wrong;
	try {
		jest.isolateModules(() => {
			const copies = require("../../lib/plugin-copies");
			assert.equal(copies.COPIES_ROOT, wrong);
			assert.throws(
				() => copies.removeStaleCopies({ ...GUARD, home }),
				/La cartella delle copie dei plugin/
			);
		});
	} finally {
		process.env.AI_COMPANY_PLUGIN_COPIES = previous;
	}
	assert.ok(fs.existsSync(path.join(wrong, "installed_plugins.json")));
	assert.ok(fs.existsSync(path.join(pluginDirOf(home, "finto"), "skills", "uno", "SKILL.md")));
});

test("~/.claude come link simbolico: le copie non possono stare nella sua destinazione", () => {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-casa-")));
	const dotfiles = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-dotfiles-"))
	);
	fs.symlinkSync(dotfiles, path.join(home, ".claude"));
	const wrong = path.join(dotfiles, "plugins");
	fs.mkdirSync(path.join(wrong, "giro-1-abcdef"), { recursive: true });
	fs.writeFileSync(path.join(wrong, "installed_plugins.json"), "{}\n");

	assert.throws(
		() => checkCopiesRoot({ ...GUARD, home, root: wrong }),
		/La cartella delle copie dei plugin/
	);
	const previous = process.env.AI_COMPANY_PLUGIN_COPIES;
	process.env.AI_COMPANY_PLUGIN_COPIES = wrong;
	try {
		jest.isolateModules(() => {
			const copies = require("../../lib/plugin-copies");
			assert.throws(
				() => copies.removeStaleCopies({ ...GUARD, home }),
				/La cartella delle copie dei plugin/
			);
		});
	} finally {
		process.env.AI_COMPANY_PLUGIN_COPIES = previous;
	}
	expect(fs.readdirSync(wrong).sort()).toStrictEqual(["giro-1-abcdef", "installed_plugins.json"]);
});

test("removeStaleCopies senza ai-company non parte", () => {
	assert.throws(() => removeStaleCopies(), /aiRoot/);
});

test("skills/ come link simbolico: la skill scelta non è disponibile", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const original = pluginDirOf(home, "finto");
	const elsewhere = path.join(home, "altre-skill");
	fs.renameSync(path.join(original, "skills"), elsewhere);
	fs.symlinkSync(elsewhere, path.join(original, "skills"));
	assert.throws(() => preparePluginCopies({ plugins: ["finto"], skills: ["finto:uno"], home }), {
		message: "Skill non disponibile: finto:uno"
	});
	expect(runs()).toStrictEqual([]);
});

test(".claude-plugin come link simbolico, o il suo manifest: plugin non valido", () => {
	const home = fakePluginHome("ai-company-copie-", { finto: ["uno"] });
	const original = pluginDirOf(home, "finto");
	const manifestDir = path.join(original, ".claude-plugin");
	const elsewhere = path.join(home, "altro-manifest");
	const params = { plugins: ["finto"], skills: ["finto:uno"], home };

	fs.renameSync(manifestDir, elsewhere);
	fs.symlinkSync(elsewhere, manifestDir);
	assert.throws(() => preparePluginCopies(params), { message: "Plugin non valido: finto" });
	expect(runs()).toStrictEqual([]);

	fs.unlinkSync(manifestDir);
	fs.mkdirSync(manifestDir);
	fs.symlinkSync(path.join(elsewhere, "plugin.json"), path.join(manifestDir, "plugin.json"));
	assert.throws(() => preparePluginCopies(params), { message: "Plugin non valido: finto" });
	expect(runs()).toStrictEqual([]);
});
