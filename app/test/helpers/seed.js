"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DB_SERVICES = [
	"organizzazioni",
	"utenti",
	"sessioni",
	"iscrizioni",
	"inviti",
	"orgs",
	"agents",
	"tasks",
	"punti",
	"documenti",
	"campagne",
	"uscite",
	"grafiche",
	"cartelle",
	"note",
	"runs",
	"activity"
];

function restoreEnv(name, value) {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

/**
 * Una cartella dati usa e getta per il file di test, e il database di prima su
 * un file che non c'è. I percorsi si leggono al caricamento di lib/paths: va
 * chiamata prima di caricare i servizi o il flusso. La cartella dati non c'è
 * ancora: la crea il servizio di sistema all'avvio.
 */
function useTempData(prefix) {
	const previous = { data: process.env.AI_COMPANY_DATA, db: process.env.AI_COMPANY_DB };
	const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const dir = path.join(base, "dati");
	process.env.AI_COMPANY_DATA = dir;
	process.env.AI_COMPANY_DB = path.join(base, "ai-company.sqlite");
	return {
		dir,
		// Il broker è fermo: il prossimo avvio riparte da una cartella dati vuota.
		reset() {
			fs.rmSync(dir, { recursive: true, force: true });
		},
		restore() {
			restoreEnv("AI_COMPANY_DATA", previous.data);
			restoreEnv("AI_COMPANY_DB", previous.db);
			fs.rmSync(base, { recursive: true, force: true });
		}
	};
}

// Con i servizi dati anche istanze e accesso: tasks, orgs e agents aspettano
// istanze, il gateway aspetta accesso. Con il
// database di prima su un file che non c'è (useTempData) prende solo la
// cartella dati, e la lascia allo spegnimento. I due aspettano i servizi dati
// controllando ogni 10 ms: con il secondo di Moleculer ogni avvio di broker
// delle prove durerebbe un secondo in più.
function dbServices() {
	const quick = service => ({
		...service,
		settings: { ...service.settings, $dependencyInterval: 10 }
	});
	return [
		...DB_SERVICES.map(name => require(`../../services/db/${name}.service`)),
		quick(require("../../services/istanze.service")),
		quick(require("../../services/accesso.service"))
	];
}

const SOFIA = {
	nome: "Sofia",
	ruolo: "SEO",
	plugins: ["claude-seo"],
	skill: ["claude-seo:seo-audit"],
	istruzioni: "Sei Sofia."
};

// lib/db e lib/paths si caricano solo qui dentro: chi carica questo file prima
// di useTempData non fissa i percorsi di setup.js.

/** Le chiamate ai servizi dati di un'organizzazione: `call` con orgMeta. */
function forOrg(call, orgId) {
	const { orgMeta } = require("../../lib/db");
	return (action, params) => call(action, params, orgMeta(orgId));
}

/**
 * La cartella dell'organizzazione, la sua riga in sistema.sqlite e poi
 * organizzazione, agenti e task scritti nel suo database come li lasciano
 * l'importazione e il passaggio dei plugin agli agenti. `plugin` scrive la
 * colonna vecchia dell'organizzazione, che l'app non legge più.
 */
async function seedOrg(
	call,
	{
		id = "qrevely",
		name = "QRevely",
		read = [],
		domains = [],
		credentials = [],
		plugin,
		agents = [SOFIA],
		tasks = []
	} = {}
) {
	const { orgDbPath } = require("../../lib/paths");
	fs.mkdirSync(path.dirname(orgDbPath(id)), { recursive: true });
	await call("db-organizzazioni.create", { id, name, createdAt: Date.now() });
	const org = forOrg(call, id);
	await org("db-orgs.create", { id, name, read, domains, credentials, plugin });
	for (const agent of agents) {
		await org("db-agents.create", { orgId: id, attivo: true, ...agent });
	}
	for (const task of tasks) {
		await org("db-tasks.create", {
			orgId: id,
			titolo: "Task",
			agente: "",
			fase: "da-fare",
			lavoro: "",
			sessione: "",
			errore: "",
			avviso: "",
			creato: new Date().toISOString(),
			richiesta: "",
			trovato: "",
			documenti: [],
			note: "",
			...task
		});
	}
}

/**
 * Un utente scritto direttamente in db-utenti, con la password già in hash e
 * senza iscrizioni. Restituisce quello che accesso mostra di lui.
 */
async function seedUser(
	call,
	{
		nome = "Marta",
		email = "marta@example.com",
		password = "password-di-marta",
		proprietario = false
	} = {}
) {
	const { hashPassword, publicUser } = require("../../lib/accesso");
	const now = Date.now();
	const row = await call("db-utenti.create", {
		id: randomUUID(),
		nome,
		email,
		password: await hashPassword(password),
		proprietario,
		attivo: true,
		createdAt: now,
		passwordAt: now
	});
	return publicUser(row);
}

module.exports = { useTempData, dbServices, seedOrg, seedUser, forOrg, SOFIA };
