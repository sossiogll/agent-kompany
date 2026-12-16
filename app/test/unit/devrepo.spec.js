"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { SITE, describeBranch, flaggedFiles, importBundle, prepareClone } = require("../../lib/devrepo");

const THEME_DIR = "website/wp-content/themes/qrevely";
const THEME_CSS = `${THEME_DIR}/style.css`;
const SRC_SENZA_BUILD = "src/ cambiato ma build/ no: il rilascio porterebbe il build vecchio";
const REF = "agenti/Dev/2026-11-12-x";

// I commit dei repo di prova hanno bisogno di un'identità, e la configurazione
// dell'utente non deve entrare nei test.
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
// process.env è condiviso fra le suite: si rimette com'era.
afterAll(() => {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const roots = [];
// Le cartelle hanno uno spazio nel nome, come il repo vero.
function tmp(prefix = "devrepo ") {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	roots.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function write(root, file, text) {
	fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	fs.writeFileSync(path.join(root, file), text);
}

function commit(root, file, text, message = "Cambio") {
	write(root, file, text);
	git(root, "add", "--", file);
	git(root, "commit", "-m", message);
	return git(root, "rev-parse", "HEAD");
}

// Un repo con `main`, il ramo `website` (website/… e backend/…) e basta.
function makeRepo() {
	const repoRoot = tmp();
	git(repoRoot, "init", "-q", "-b", "main");
	commit(repoRoot, "backend/app.js", "backend\n", "Backend");
	git(repoRoot, "branch", "website");
	git(repoRoot, "switch", "-q", "website");
	commit(repoRoot, "website/index.php", "<?php\n", "Sito");
	commit(repoRoot, "README.md", "radice\n", "File alla radice");
	commit(repoRoot, THEME_CSS, "body {}\n", "Tema");
	git(repoRoot, "switch", "-q", "main");
	return repoRoot;
}

// Il repo, la copia ridotta e il suo punto di partenza.
function setup() {
	const repoRoot = makeRepo();
	const dest = path.join(tmp("devrepo-dest "), "repo");
	const { base } = prepareClone({ repoRoot, dest });
	return { repoRoot, dest, base };
}

function bundleOf(dest, base, name = "consegna.bundle") {
	const file = path.join(tmp("devrepo-bundle "), name);
	git(dest, "bundle", "create", file, `${base}..HEAD`);
	return file;
}

const refExists = (repoRoot, ref) => {
	try {
		git(repoRoot, "rev-parse", "--verify", "--quiet", ref);
		return true;
	} catch {
		return false;
	}
};

test("SITE: ramo, cartella, tema, percorsi consentiti e contenuto del tema", () => {
	assert.deepEqual(SITE, {
		branch: "website",
		folder: "website",
		theme: "website/wp-content/themes/qrevely",
		allowed: ["website/wp-content/themes/qrevely/", "website/migrazione/contenuti/"],
		themeContent: [
			"assets/",
			"build/",
			"inc/",
			"parts/",
			"patterns/",
			"src/",
			"styles/",
			"templates/",
			"functions.php",
			"style.css",
			"theme.json"
		]
	});
});

describe("prepareClone", () => {
	test("copia solo website/, un commit, senza remoto, base = punta di website", () => {
		const { repoRoot, dest, base } = setup();
		assert.ok(fs.existsSync(path.join(dest, "website", "index.php")));
		assert.ok(!fs.existsSync(path.join(dest, "backend")));
		// Nemmeno i file alla radice (README, .env.example, docker-compose…).
		assert.ok(!fs.existsSync(path.join(dest, "README.md")));
		assert.deepEqual([...fs.readdirSync(dest)].sort(), [".git", "website"]);
		assert.equal(git(dest, "rev-list", "--count", "HEAD"), "1");
		assert.equal(git(dest, "remote"), "");
		assert.equal(git(dest, "branch", "--show-current"), "website");
		assert.equal(base, git(repoRoot, "rev-parse", "website"));
		assert.equal(base, git(dest, "rev-parse", "HEAD"));
	});

	test("una seconda chiamata sulla stessa cartella lancia e non tocca la copia", () => {
		const { repoRoot, dest, base } = setup();
		assert.throws(() => prepareClone({ repoRoot, dest }), /Copia del repo già presente/);
		assert.equal(git(dest, "rev-parse", "HEAD"), base);
	});

	test("senza il ramo website la cartella non resta a metà", () => {
		const repoRoot = tmp();
		git(repoRoot, "init", "-q", "-b", "main");
		commit(repoRoot, "backend/app.js", "backend\n");
		const dest = path.join(tmp("devrepo-dest "), "repo");
		assert.throws(() => prepareClone({ repoRoot, dest }));
		assert.ok(!fs.existsSync(dest));
	});
});

describe("importBundle e describeBranch", () => {
	test("importa il ramo e lo descrive: un commit, un file, nessun avviso", () => {
		const { repoRoot, dest, base } = setup();
		const sha = commit(dest, THEME_CSS, "body {}\na {}\n", "Aggiunge un link");
		const bundle = bundleOf(dest, base);

		assert.equal(importBundle({ repoRoot, bundle, base, ref: REF }), sha);
		assert.equal(git(repoRoot, "rev-parse", `refs/heads/${REF}`), sha);
		assert.equal(git(repoRoot, "for-each-ref", "refs/ai-company"), "");

		const info = describeBranch({ repoRoot, base, ref: REF });
		assert.equal(info.ramo, REF);
		assert.deepEqual(info.commits, [{ sha, titolo: "Aggiunge un link" }]);
		assert.deepEqual(info.file, [{ path: THEME_CSS, aggiunte: 1, tolte: 0 }]);
		assert.deepEqual(info.avvisi, []);
	});

	test("i file fuori dal tema o del tema da guardare finiscono negli avvisi", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, THEME_CSS, "body {}\na {}\n");
		commit(dest, "website/docker-compose.yml", "services: {}\n");
		commit(dest, "website/wp-content/themes/qrevely/scripts/build.js", "x\n");
		const bundle = bundleOf(dest, base);
		importBundle({ repoRoot, bundle, base, ref: REF });

		const info = describeBranch({ repoRoot, base, ref: REF });
		assert.equal(info.commits.length, 3);
		assert.deepEqual(info.avvisi, [
			"website/docker-compose.yml",
			"website/wp-content/themes/qrevely/scripts/build.js"
		]);
	});

	test("un link simbolico nel tema finisce negli avvisi", () => {
		const { repoRoot, dest, base } = setup();
		fs.mkdirSync(path.join(dest, THEME_DIR, "assets"));
		fs.symlinkSync("/Users/alessandro/.ssh", path.join(dest, THEME_DIR, "assets", "chiavi"));
		git(dest, "add", "--all");
		git(dest, "commit", "-m", "Link");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });
		const info = describeBranch({ repoRoot, base, ref: REF });
		assert.deepEqual(info.avvisi, [`${THEME_DIR}/assets/chiavi`]);
	});

	test("un sottomodulo nel tema finisce negli avvisi", () => {
		const { repoRoot, dest, base } = setup();
		git(dest, "update-index", "--add", "--cacheinfo", `160000,${base},${THEME_DIR}/inc/esterno`);
		git(dest, "commit", "-m", "Sottomodulo");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });
		const info = describeBranch({ repoRoot, base, ref: REF });
		assert.deepEqual(info.avvisi, [`${THEME_DIR}/inc/esterno`]);
	});

	test("un link tolto o un file che diventa link: avviso anche così", () => {
		const { repoRoot, dest, base } = setup();
		fs.rmSync(path.join(dest, THEME_CSS));
		fs.symlinkSync("theme.json", path.join(dest, THEME_CSS));
		git(dest, "add", "--all");
		git(dest, "commit", "-m", "style.css diventa un link");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });
		assert.deepEqual(describeBranch({ repoRoot, base, ref: REF }).avvisi, [THEME_CSS]);
	});

	test("src/ cambiato senza build/: l'avviso del build vecchio", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, `${THEME_DIR}/src/blocks/faq/index.js`, "export {};\n");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });
		assert.deepEqual(describeBranch({ repoRoot, base, ref: REF }).avvisi, [SRC_SENZA_BUILD]);
	});

	test("src/ e build/ cambiati insieme: nessun avviso", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, `${THEME_DIR}/src/blocks/faq/index.js`, "export {};\n");
		commit(dest, `${THEME_DIR}/build/blocks/faq/index.js`, "(()=>{})();\n");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });
		assert.deepEqual(describeBranch({ repoRoot, base, ref: REF }).avvisi, []);
	});

	test("un file con nome strano e uno binario si leggono comunque", () => {
		const { repoRoot, dest, base } = setup();
		write(dest, "website/migrazione/contenuti/è à.json", "{}\n");
		fs.writeFileSync(path.join(dest, "website/wp-content/themes/qrevely/logo.png"), Buffer.from([0, 1, 2, 0]));
		git(dest, "add", "--all");
		git(dest, "commit", "-m", "File vari");
		importBundle({ repoRoot, bundle: bundleOf(dest, base), base, ref: REF });

		const files = describeBranch({ repoRoot, base, ref: REF }).file;
		assert.deepEqual(files.map(f => f.path).sort(), [
			"website/migrazione/contenuti/è à.json",
			"website/wp-content/themes/qrevely/logo.png"
		]);
		assert.deepEqual(files.find(f => f.path.endsWith("logo.png")), {
			path: "website/wp-content/themes/qrevely/logo.png",
			aggiunte: 0,
			tolte: 0
		});
	});

	test("un commit nuovo su website dopo la copia non entra nei file del ramo", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, THEME_CSS, "body {}\na {}\n");
		const bundle = bundleOf(dest, base);

		git(repoRoot, "switch", "-q", "website");
		commit(repoRoot, "website/altro.php", "<?php // nuovo\n", "Cambio di Alessandro");
		git(repoRoot, "switch", "-q", "main");

		importBundle({ repoRoot, bundle, base, ref: REF });
		const info = describeBranch({ repoRoot, base, ref: REF });
		assert.deepEqual(
			info.file.map(f => f.path),
			[THEME_CSS]
		);
		assert.equal(info.commits.length, 1);
	});

	// fetch con fsckObjects: un oggetto malformato (qui un commit senza email
	// del committer) ferma l'import.
	test("un pacchetto con un oggetto malformato viene rifiutato e non lascia ref", () => {
		const { repoRoot, dest, base } = setup();
		const tree = git(dest, "rev-parse", `${base}^{tree}`);
		const text = [
			`tree ${tree}`,
			`parent ${base}`,
			"author Prova <prova@example.com> 1700000000 +0000",
			"committer Prova 1700000000 +0000",
			"",
			"Malformato",
			""
		].join("\n");
		const file = path.join(tmp("devrepo-oggetto "), "commit.txt");
		fs.writeFileSync(file, text);
		const sha = git(dest, "hash-object", "--literally", "-t", "commit", "-w", file);
		git(dest, "update-ref", "refs/heads/website", sha);
		const bundle = bundleOf(dest, base);

		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: REF }));
		assert.equal(refExists(repoRoot, `refs/heads/${REF}`), false);
		assert.equal(git(repoRoot, "for-each-ref", "refs/ai-company"), "");
	});

	test("un ramo con una radice nuova viene rifiutato e non lascia ref", () => {
		const { repoRoot, dest, base } = setup();
		git(dest, "checkout", "-q", "--orphan", "altro");
		git(dest, "rm", "-rq", "--cached", ".");
		commit(dest, THEME_CSS, "body {}\n", "Radice nuova");
		const bundle = path.join(tmp("devrepo-bundle "), "orfano.bundle");
		git(dest, "bundle", "create", bundle, "HEAD");

		assert.throws(
			() => importBundle({ repoRoot, bundle, base, ref: REF }),
			/Il ramo non parte dalla copia di partenza/
		);
		assert.equal(refExists(repoRoot, `refs/heads/${REF}`), false);
		assert.equal(git(repoRoot, "for-each-ref", "refs/ai-company"), "");
	});

	test("un link a un pacchetto vero viene rifiutato", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, THEME_CSS, "body {}\na {}\n");
		const real = bundleOf(dest, base);
		const link = path.join(tmp("devrepo-link "), "link.bundle");
		fs.symlinkSync(real, link);

		assert.throws(() => importBundle({ repoRoot, bundle: link, base, ref: REF }), /pacchetto/i);
		assert.equal(refExists(repoRoot, `refs/heads/${REF}`), false);
	});

	test("una cartella al posto del pacchetto viene rifiutata", () => {
		const { repoRoot, base } = setup();
		const bundle = path.join(tmp("devrepo-bundle "), "cartella.bundle");
		fs.mkdirSync(bundle);
		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: REF }), /pacchetto/i);
		assert.equal(refExists(repoRoot, `refs/heads/${REF}`), false);
	});

	test("un pacchetto che non esiste viene rifiutato", () => {
		const { repoRoot, base } = setup();
		const bundle = path.join(tmp("devrepo-bundle "), "manca.bundle");
		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: REF }), /pacchetto/i);
	});

	test("l'import lavora su una copia e la cartella temporanea sparisce, anche se fallisce", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, THEME_CSS, "body {}\na {}\n");
		const bundle = bundleOf(dest, base);
		const temps = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith("devrepo-import")).sort();
		const before = temps();

		importBundle({ repoRoot, bundle, base, ref: REF });
		assert.deepEqual(temps(), before);

		const finto = path.join(tmp("devrepo-bundle "), "finto.bundle");
		fs.writeFileSync(finto, "no");
		assert.throws(() => importBundle({ repoRoot, bundle: finto, base, ref: REF + "2" }));
		assert.deepEqual(temps(), before);
	});

	test("un file che non è un pacchetto viene rifiutato", () => {
		const { repoRoot, base } = setup();
		const bundle = path.join(tmp("devrepo-bundle "), "finto.bundle");
		fs.writeFileSync(bundle, "non sono un pacchetto");
		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: REF }));
		assert.equal(refExists(repoRoot, `refs/heads/${REF}`), false);
	});

	test("un nome di ramo non valido viene rifiutato", () => {
		const { repoRoot, dest, base } = setup();
		commit(dest, THEME_CSS, "body {}\na {}\n");
		const bundle = bundleOf(dest, base);
		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: "agenti/../x" }), /ramo/i);
		assert.throws(() => importBundle({ repoRoot, bundle, base, ref: "a b" }), /ramo/i);
	});

	test("due import sullo stesso ref: vale il secondo", () => {
		const { repoRoot, dest, base } = setup();
		const first = commit(dest, THEME_CSS, "body {}\na {}\n", "Primo");
		importBundle({ repoRoot, bundle: bundleOf(dest, base, "uno.bundle"), base, ref: REF });
		assert.equal(git(repoRoot, "rev-parse", `refs/heads/${REF}`), first);

		const second = commit(dest, THEME_CSS, "body {}\na {}\nb {}\n", "Secondo");
		const got = importBundle({ repoRoot, bundle: bundleOf(dest, base, "due.bundle"), base, ref: REF });
		assert.equal(got, second);
		assert.equal(git(repoRoot, "rev-parse", `refs/heads/${REF}`), second);
		assert.equal(describeBranch({ repoRoot, base, ref: REF }).commits.length, 2);
	});
});

const T = THEME_DIR;

test("flaggedFiles: nel tema passano solo le voci di contenuto", () => {
	assert.deepEqual(
		flaggedFiles([
			`${T}/style.css`,
			`${T}/theme.json`,
			`${T}/functions.php`,
			`${T}/inc/tools.php`,
			`${T}/build/blocks/faq/index.js`,
			`${T}/src/blocks/faq/index.js`,
			`${T}/src/blocks/faq/block.json`,
			`${T}/assets/img/logo.png`,
			`${T}/parts/header.html`,
			`${T}/patterns/hero.php`,
			`${T}/templates/index.html`,
			`${T}/styles/blocchi/faq.json`,
			"website/migrazione/contenuti/home.json"
		]),
		[]
	);
});

test("flaggedFiles: tutto il resto del tema si segnala", () => {
	const paths = [
		`${T}/package.json`,
		`${T}/package-lock.json`,
		`${T}/tools/x.js`,
		`${T}/scripts/y.sh`,
		`${T}/test/a.spec.js`,
		`${T}/webpack.config.js`,
		`${T}/postcss.config.js`,
		`${T}/.babelrc`,
		`${T}/.browserslistrc`,
		`${T}/.npmrc`,
		`${T}/.nvmrc`,
		`${T}/readme.txt`,
		`${T}/nuovo.php`,
		`${T}/style.css.bak`,
		`${T}/srcx/a.js`
	];
	assert.deepEqual(flaggedFiles(paths), paths);
});

test("flaggedFiles: dentro le cartelle di contenuto, dotfile, config e package.json si segnalano", () => {
	const paths = [
		`${T}/src/.babelrc`,
		`${T}/src/blocks/.npmrc`,
		`${T}/assets/js/.eslintrc.json`,
		`${T}/src/postcss.config.js`,
		`${T}/src/blocks/faq/webpack.config.mjs`,
		`${T}/src/tailwind.config.cjs`,
		`${T}/src/blocks/faq/package.json`,
		`${T}/build/package-lock.json`,
		`${T}/inc/.htaccess`
	];
	assert.deepEqual(flaggedFiles(paths), paths);
});

test("flaggedFiles: fuori dal tema e dai contenuti si segnala tutto", () => {
	assert.deepEqual(
		flaggedFiles([
			"website/docker-compose.yml",
			"website/wp-content/themes/qrevely-child/style.css",
			"website/migrazione/script.py",
			"backend/app.js"
		]),
		[
			"website/docker-compose.yml",
			"website/wp-content/themes/qrevely-child/style.css",
			"website/migrazione/script.py",
			"backend/app.js"
		]
	);
	assert.deepEqual(flaggedFiles([]), []);
});
