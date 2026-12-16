"use strict";

// I file di app che vanno nel pacchetto (scripts/prepara.mjs): solo quelli
// tracciati da git. Un .env, un log o la cartella data/ di chi costruisce il
// .dmg restano fuori. Senza test/, coverage/ e node_modules/ al primo livello;
// i file tracciati ma tolti dalla copia di lavoro non ci sono. Un file nuovo
// non ancora aggiunto a git (fileNonAggiunti) ferma la preparazione: senza,
// il server del pacchetto non partirebbe.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// Le cartelle di app che non vanno nel pacchetto, al primo livello.
const FUORI = new Set(["test", "coverage", "node_modules"]);

// I percorsi di app/ che git elenca con `argomenti`, senza le cartelle FUORI.
function elenco(radice, argomenti) {
	// -z: i nomi con spazi o accenti arrivano così come sono.
	const uscita = execFileSync("git", ["ls-files", "-z", ...argomenti, "--", "."], {
		cwd: path.join(radice, "app"),
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024
	});
	return uscita
		.split("\0")
		.filter(Boolean)
		.filter(relativo => !FUORI.has(relativo.split("/")[0]))
		.sort();
}

/** → i percorsi relativi ad app/, in ordine. `radice`: la radice del repo. */
function fileDelServer({ radice }) {
	const app = path.join(radice, "app");
	return elenco(radice, ["--cached"]).filter(relativo =>
		fs.statSync(path.join(app, relativo), { throwIfNoEntry: false })?.isFile()
	);
}

/**
 * I file di app/ che git non traccia e non ignora (fuori da test/, coverage/
 * e node_modules/): resterebbero fuori dal pacchetto. Relativi ad app/, in
 * ordine.
 */
function fileNonAggiunti({ radice }) {
	return elenco(radice, ["--others", "--exclude-standard"]);
}

/** Il messaggio per chi prepara il pacchetto, o null se non manca niente. */
function avvisoNonAggiunti(file) {
	if (!file.length) return null;
	const quali =
		file.length === 1
			? "questo file di app/ non è in git e mancherebbe"
			: `questi ${file.length} file di app/ non sono in git e mancherebbero`;
	return [
		`Il pacchetto non si prepara: ${quali} nel .dmg (il server dell'app potrebbe non partire).`,
		"Aggiungi a git quelli che servono (git add) e rilancia npm run prepara:",
		...file.map(relativo => `  app/${relativo}`)
	].join("\n");
}

module.exports = { fileDelServer, fileNonAggiunti, avvisoNonAggiunti, FUORI };
