"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
	avvisoNonAggiunti,
	fileDelServer,
	fileNonAggiunti
} = require("../scripts/file-del-server");

const git = (cwd, ...argomenti) => execFileSync("git", argomenti, { cwd, stdio: "pipe" });

function scrivi(radice, relativo, testo = "x") {
	const file = path.join(radice, relativo);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, testo);
}

// Nel pacchetto vanno solo i file di app tracciati da git: un .env, un log o
// la cartella data/ di chi costruisce non devono finire nel .dmg.
test("fileDelServer: solo i file tracciati di app, senza test/, coverage/ e node_modules/", () => {
	const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aic-prepara-")));
	git(radice, "init", "-q");
	scrivi(radice, ".gitignore", "app/.env\napp/*.log\napp/data/\n");
	scrivi(radice, "app/server.js");
	scrivi(radice, "app/services/api.service.js");
	scrivi(radice, "app/test/unit/a.spec.js");
	scrivi(radice, "app/coverage/x.json");
	scrivi(radice, "app/data/.gitkeep");
	scrivi(radice, "app/con spazio.js");
	scrivi(radice, "web/index.html");
	git(radice, "add", "-f", ".gitignore", "app", "web");
	git(radice, "-c", "user.name=p", "-c", "user.email=p@p", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x");
	// Dopo il commit: file locali, ignorati o non ancora aggiunti.
	scrivi(radice, "app/.env", "SEGRETO=1");
	scrivi(radice, "app/server.log", "log");
	scrivi(radice, "app/data/ai-company.sqlite", "db");
	scrivi(radice, "app/nuovo.js", "non aggiunto");
	scrivi(radice, "app/node_modules/x/index.js");
	// Un file tracciato tolto dalla copia di lavoro non si copia.
	scrivi(radice, "app/tolto.js");
	git(radice, "add", "app/tolto.js");
	fs.rmSync(path.join(radice, "app", "tolto.js"));

	assert.deepEqual(fileDelServer({ radice }), [
		"con spazio.js",
		"data/.gitkeep",
		"server.js",
		"services/api.service.js"
	]);
});

// Un file nuovo del server che non è in git mancherebbe nel .dmg e il server
// non partirebbe: npm run prepara si ferma e li elenca. Non i file ignorati,
// né quelli di test/, coverage/ e node_modules/.
test("fileNonAggiunti e avvisoNonAggiunti: i file nuovi di app che git non traccia", () => {
	const radice = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aic-prepara-")));
	git(radice, "init", "-q");
	scrivi(radice, ".gitignore", "app/.env\napp/*.log\napp/data/\n");
	scrivi(radice, "app/server.js");
	git(radice, "add", ".gitignore", "app");
	git(radice, "-c", "user.name=p", "-c", "user.email=p@p", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x");
	assert.deepEqual(fileNonAggiunti({ radice }), []);
	assert.equal(avvisoNonAggiunti([]), null);

	scrivi(radice, "app/.env", "SEGRETO=1");
	scrivi(radice, "app/server.log", "log");
	scrivi(radice, "app/data/ai-company.sqlite", "db");
	scrivi(radice, "app/test/unit/nuova.spec.js");
	scrivi(radice, "app/coverage/x.json");
	scrivi(radice, "app/node_modules/x/index.js");
	scrivi(radice, "web/src/nuova.tsx");
	assert.deepEqual(fileNonAggiunti({ radice }), []);

	scrivi(radice, "app/lib/attese.js");
	scrivi(radice, "app/services/db/note.service.js");
	scrivi(radice, "app/lib/città.js");
	const mancano = fileNonAggiunti({ radice });
	assert.deepEqual(mancano, ["lib/attese.js", "lib/città.js", "services/db/note.service.js"]);
	assert.equal(
		avvisoNonAggiunti(mancano),
		[
			"Il pacchetto non si prepara: questi 3 file di app/ non sono in git e mancherebbero nel .dmg (il server dell'app potrebbe non partire).",
			"Aggiungi a git quelli che servono (git add) e rilancia npm run prepara:",
			"  app/lib/attese.js",
			"  app/lib/città.js",
			"  app/services/db/note.service.js"
		].join("\n")
	);
	assert.match(avvisoNonAggiunti(["lib/attese.js"]), /questo file di app\/ non è in git e mancherebbe nel/);
	// Aggiunti a git, la preparazione va avanti.
	git(radice, "add", "app/lib", "app/services");
	assert.deepEqual(fileNonAggiunti({ radice }), []);
});
