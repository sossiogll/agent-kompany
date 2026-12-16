"use strict";

const os = require("node:os");
const path = require("node:path");

const { assertId } = require("./store");

// La radice del repo di ai-company: il programma e, di prima, i file e il
// database delle organizzazioni. AI_COMPANY_ROOT la sposta, per le prove.
const AI_ROOT = path.resolve(process.env.AI_COMPANY_ROOT ?? path.join(__dirname, "..", ".."));

// Il repo del sito su cui lavorano gli agenti: di base bg_qr-codes, accanto al
// repo di ai-company. AI_COMPANY_REPO lo sposta; vuoto (l'app del Mac senza un
// repository scelto) vale nessuno: null.
// Senza repository le cartelle da leggere e le consegne dello sviluppatore si
// rifiutano (NESSUN_REPOSITORY, in lib/permissions) e la 8093 non si accende.
const REPO_ROOT =
	process.env.AI_COMPANY_REPO === ""
		? null
		: path.resolve(
				process.env.AI_COMPANY_REPO ?? path.join(path.dirname(AI_ROOT), "bg_qr-codes")
			);

// La cartella dati del server: sistema.sqlite con l'elenco delle organizzazioni
// e, in orgs/, una cartella per organizzazione con il suo database e i suoi
// task. AI_COMPANY_DATA la sposta, per le prove.
function defaultDataDir() {
	if (process.platform === "darwin")
		return path.join(os.homedir(), "Library", "Application Support", "ai-company");
	return path.join(os.homedir(), ".local", "share", "ai-company");
}

const DATA_DIR = path.resolve(process.env.AI_COMPANY_DATA ?? defaultDataDir());
const SYSTEM_DB = path.join(DATA_DIR, "sistema.sqlite");
const ORGS_DIR = path.join(DATA_DIR, "orgs");

// Il database unico di prima, con tutte le organizzazioni: la sorgente del
// passaggio. AI_COMPANY_DB lo sposta, per le prove.
const LEGACY_DB = process.env.AI_COMPANY_DB ?? path.join(AI_ROOT, "data", "ai-company.sqlite");

// Il database di un'organizzazione. L'id passa da assertId prima di diventare
// un percorso: niente `..`, barre o maiuscole.
function orgDbPath(orgId) {
	assertId(orgId, "Organizzazione");
	return path.join(ORGS_DIR, orgId, "org.sqlite");
}

module.exports = {
	AI_ROOT,
	REPO_ROOT,
	DATA_DIR,
	SYSTEM_DB,
	ORGS_DIR,
	LEGACY_DB,
	orgDbPath
};
