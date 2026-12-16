"use strict";

const fs = require("node:fs");
const path = require("node:path");
const DbService = require("@moleculer/database").Service;
const { MoleculerClientError } = require("moleculer").Errors;

const { SYSTEM_DB, orgDbPath } = require("./paths");

// Ogni connessione: WAL (più servizi aprono lo stesso file) e attesa sui blocchi.
function afterCreate(connection, done) {
	connection.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;", done);
}

/**
 * Campo array o oggetto: SQLite lo tiene come testo JSON. @moleculer/database
 * lo serializza in scrittura e lo rilegge in lettura quando l'adattatore non ha
 * campi annidati (Knex): serve solo dire che la colonna è di testo.
 */
function jsonField(type, extra = {}) {
	return { type, columnType: "text", ...extra };
}

/** Booleano: SQLite lo restituisce come 0/1. */
function booleanField(extra = {}) {
	return {
		type: "boolean",
		columnType: "boolean",
		...extra,
		get: ({ value }) => (value === undefined || value === null ? value : Boolean(value))
	};
}

// Ogni servizio apre la sua connessione allo stesso file (sistema.sqlite
// all'avvio, org.sqlite alla prima richiesta per l'organizzazione): il passaggio
// a WAL di un file nuovo chiede un blocco esclusivo e, con le altre connessioni
// che creano le loro tabelle, risponde SQLITE_BUSY senza aspettare. Le
// inizializzazioni quindi si mettono in fila; dopo, WAL resta nel file.
let initQueue = Promise.resolve();

function inSequence(task) {
	const run = initQueue.then(task);
	initQueue = run.catch(() => {});
	return run;
}

// Allo spegnimento Moleculer ferma tutti i servizi insieme, ma l'esito del giro
// in corso va ancora scritto nel task: chi deve scrivere registra qui una
// funzione che dice quando ha finito, e le connessioni si chiudono dopo (al più
// CLOSE_WAIT ms). Senza, una scrittura tardiva riaprirebbe una connessione.
const CLOSE_WAIT = 5000;
const closeWaiters = new Set();

function waitBeforeClose(fn) {
	closeWaiters.add(fn);
	return () => closeWaiters.delete(fn);
}

async function writersDone() {
	let timer;
	await Promise.race([
		Promise.allSettled([...closeWaiters].map(fn => fn())),
		new Promise(resolve => {
			timer = setTimeout(resolve, CLOSE_WAIT);
		})
	]);
	clearTimeout(timer);
}

// Un campo nuovo su una tabella creata prima: la colonna si aggiunge, vuota.
async function addMissingColumns(adapter, tableName, fields) {
	for (const field of fields) {
		if (field.virtual || field.primaryKey) continue;
		if (await adapter.getSchemaClient().hasColumn(tableName, field.columnName)) continue;
		await adapter.getSchemaClient().alterTable(tableName, table => {
			table[field.columnType](field.columnName);
		});
	}
}

// L'adattatore Knex di una tabella in un file SQLite.
function knexAdapter(tableName, filename) {
	return {
		type: "Knex",
		options: {
			tableName,
			knex: {
				client: "sqlite3",
				connection: { filename },
				useNullAsDefault: true,
				pool: { min: 1, max: 1, afterCreate }
			}
		}
	};
}

/**
 * Mixin comune: la tabella nel file dell'adattatore, le azioni CRUD standard di
 * @moleculer/database e la tabella creata, se manca, appena l'adattatore apre
 * il file. Una tabella che esiste non si cancella mai: le si aggiungono solo le
 * colonne nuove.
 */
function tableMixin(tableName, adapter) {
	// Senza autoReconnect @moleculer/database riproverebbe ogni secondo, per
	// sempre, con la richiesta in attesa e un client Knex nuovo a ogni giro.
	const db = DbService({ adapter, createActions: true, autoReconnect: false });
	const connect = db.methods._connect;

	return {
		mixins: [db],

		methods: {
			// Un'apertura fallita (SQLITE_BUSY oltre l'attesa, disco pieno) non resta
			// nella cache degli adattatori: la richiesta riceve l'errore, la
			// connessione si chiude e la richiesta dopo riprova ad aprire il file.
			async _connect(connecting, hash, opts) {
				try {
					return await connect.call(this, connecting, hash, opts);
				} catch (err) {
					if (this.adapters.get(hash)?.adapter === connecting) this.adapters.delete(hash);
					await connecting.disconnect().catch(() => {});
					throw err;
				}
			}
		},

		hooks: {
			customs: {
				adapterConnected(connected) {
					return inSequence(async () => {
						const exists = await connected.getSchemaClient().hasTable(tableName);
						// createTable cancella la tabella che trova, salvo questa opzione. Gli
						// indici di `settings.indexes` (come l'email unica degli utenti)
						// nascono con la tabella.
						if (!exists)
							await connected.createTable(null, {
								dropTableIfExists: false,
								createIndexes: true
							});
						else await addMissingColumns(connected, tableName, this.$fields);
					});
				}
			}
		},

		// Gira prima della chiusura delle connessioni di @moleculer/database.
		stopped() {
			return writersDone();
		}
	};
}

/** Servizio dati del server, in sistema.sqlite: il file si apre all'avvio. */
function systemDbMixin(tableName, fields) {
	return {
		mixins: [tableMixin(tableName, knexAdapter(tableName, SYSTEM_DB))],

		settings: { fields },

		started() {
			fs.mkdirSync(path.dirname(SYSTEM_DB), { recursive: true });
			return this.getAdapter();
		}
	};
}

// I tipi dei due rifiuti dei servizi dati di un'organizzazione: l'API li passa
// alla bacheca con il loro codice e il loro messaggio.
const ORG_MISSING = "ORGANIZZAZIONE_MANCANTE";
const ORG_NOT_FOUND = "ORGANIZZAZIONE_NON_TROVATA";

/**
 * Servizio dati di un'organizzazione: ogni organizzazione ha la sua tabella nel
 * suo orgs/<orgId>/org.sqlite, aperto alla prima richiesta che lo riguarda.
 * L'organizzazione arriva in `ctx.meta.orgId` (vedi orgMeta).
 */
function orgDbMixin(tableName, fields) {
	return {
		mixins: [tableMixin(tableName, knexAdapter(tableName, null))],

		settings: { fields },

		actions: {
			/**
			 * Chiude gli adattatori aperti sul database dell'organizzazione
			 * `orgId`, prima che la sua cartella vada nel cestino. Non ha una
			 * rotta: la chiama solo il servizio orgs. Una richiesta dopo riapre
			 * il file, se la cartella c'è ancora.
			 */
			async chiudiOrg(ctx) {
				const prefix = `${ctx.params.orgId}:`;
				const items = [...this.adapters.values()].filter(item =>
					item.hash.startsWith(prefix)
				);
				for (const { adapter, hash, connectPromise } of items) {
					await connectPromise?.catch(() => {});
					// Un'apertura fallita l'ha già tolto e chiuso (_connect).
					if (this.adapters.get(hash)?.adapter === adapter)
						await this._disconnect(adapter, hash);
				}
				return items.length;
			}
		},

		methods: {
			// Il meccanismo multi-tenant di @moleculer/database: un adattatore per
			// chiave, qui l'organizzazione, creato alla prima richiesta e poi tenuto.
			// Si rifiuta prima di aprire il file: SQLite creerebbe un database vuoto.
			getAdapterByContext(ctx) {
				const orgId = ctx?.meta?.orgId;
				if (!orgId)
					throw new MoleculerClientError(
						"Richiesta senza organizzazione",
						400,
						ORG_MISSING
					);
				const filename = orgDbPath(orgId);
				const dir = fs.statSync(path.dirname(filename), { throwIfNoEntry: false });
				if (!dir?.isDirectory())
					// L'id l'ha scritto chi chiede, nell'indirizzo: può tornargli indietro,
					// e nel log dice quale organizzazione manca.
					throw new MoleculerClientError(
						`Organizzazione non trovata: ${orgId}`,
						404,
						ORG_NOT_FOUND
					);
				// Nella chiave anche la cartella stessa (il suo inode): una cartella tolta
				// e rifatta, come dopo una creazione fallita, non riusa la connessione al
				// file che non c'è più.
				return [`${orgId}:${dir.ino}`, knexAdapter(tableName, filename)];
			}
		}
	};
}

/** Il rifiuto del servizio dati per un'organizzazione senza la sua cartella. */
function isOrgNotFound(error) {
	return error?.type === ORG_NOT_FOUND;
}

/** Il terzo argomento di `call`/`ctx.call` verso i servizi dati di un'organizzazione. */
function orgMeta(orgId) {
	return { meta: { orgId } };
}

module.exports = {
	orgDbMixin,
	systemDbMixin,
	orgMeta,
	ORG_MISSING,
	ORG_NOT_FOUND,
	isOrgNotFound,
	jsonField,
	booleanField,
	waitBeforeClose
};
