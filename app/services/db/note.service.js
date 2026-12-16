"use strict";

const { orgDbMixin, jsonField, booleanField } = require("../../lib/db");

const text = { type: "string", columnType: "string", optional: true };
const ms = { type: "number", columnType: "bigInteger", optional: true };
const id = {
	type: "number",
	integer: true,
	columnType: "integer",
	optional: true,
	nullable: true
};

// La tabella di ricerca: FTS5 non si crea con il mixin di @moleculer/database
// (non è una tabella di colonne), quindi il servizio la crea con SQL grezzo,
// sulla stessa connessione delle altre scritture, la prima volta che
// l'organizzazione la usa. `rowid` è l'id della nota.
const FTS_CREA =
	"CREATE VIRTUAL TABLE note_fts USING fts5(titolo, argomento, testo, tokenize = 'unicode61 remove_diacritics 2')";
const FTS_RIEMPI =
	"INSERT INTO note_fts (rowid, titolo, argomento, testo) SELECT id, titolo, argomento, testo FROM note WHERE id NOT IN (SELECT rowid FROM note_fts)";
const FTS_ORFANE = "DELETE FROM note_fts WHERE rowid NOT IN (SELECT id FROM note)";

// Le colonne che `scrivi` accetta: il resto si ignora.
const COLONNE_SCRIVIBILI = [
	"orgId",
	"titolo",
	"argomento",
	"testo",
	"tipo",
	"stato",
	"fissata",
	"fonte",
	"creato",
	"modificato",
	"modificatoDa",
	"contrasto",
	"sostituisce"
];

const PAROLE_DI_SCRITTURA =
	/\b(?:insert|update|delete|replace|drop|alter|create|attach|detach|pragma|vacuum)\b/i;

/**
 * Il SQL è una lettura: comincia con SELECT, ha una sola istruzione e, fuori
 * dalle stringhe, nessuna parola di scrittura. Un `WITH … DELETE` non passa
 * (SQLite lo ammette), e nemmeno PRAGMA o ATTACH.
 */
function soloLettura(sql) {
	const senzaStringhe = String(sql)
		.replace(/'(?:[^']|'')*'/g, "''")
		.replace(/"(?:[^"]|"")*"/g, '""');
	return (
		/^\s*select\b/i.test(senzaStringhe) &&
		!/;\s*\S/.test(senzaStringhe) &&
		!PAROLE_DI_SCRITTURA.test(senzaStringhe)
	);
}

function paraRiga(campi) {
	const riga = {};
	for (const colonna of COLONNE_SCRIVIBILI) {
		if (!(colonna in campi)) continue;
		const valore = campi[colonna];
		riga[colonna] =
			colonna === "fonte" && valore && typeof valore === "object"
				? JSON.stringify(valore)
				: valore;
	}
	return riga;
}

// Una riga nell'indice di ricerca, rimpiazzata con quella di adesso della nota.
async function indicizza(trx, id) {
	await trx.raw("DELETE FROM note_fts WHERE rowid = ?", [id]);
	await trx.raw(
		"INSERT INTO note_fts (rowid, titolo, argomento, testo) SELECT id, titolo, argomento, testo FROM note WHERE id = ?",
		[id]
	);
}

async function eseguiOperazione(trx, { op, id, dati, campi }) {
	if (op === "crea") {
		const [nuovo] = await trx("note").insert(paraRiga(dati));
		await indicizza(trx, nuovo);
		return nuovo;
	}
	if (op === "aggiorna") {
		const modificate = await trx("note").where({ id }).update(paraRiga(campi));
		if (!modificate) throw new Error(`Nota ${id} non trovata`);
		await indicizza(trx, id);
		return id;
	}
	if (op === "rimuovi") {
		await trx("note").where({ id }).del();
		await trx.raw("DELETE FROM note_fts WHERE rowid = ?", [id]);
		return id;
	}
	throw new Error(`Operazione sconosciuta: ${op}`);
}

/**
 * Le note del cervello dell'azienda: brevi, per argomento, con uno stato
 * («da-rivedere», «confermata», «scartata»); vedi lib/cervello. `fonte` è
 * { tipo: "dipendente"|"persona", nome, taskId?, taskTitolo? }. `contrasto` è
 * l'id di una nota confermata che questa contraddice; `sostituisce` l'id della
 * nota che una proposta di aggiornamento vuole cambiare. Le date sono istanti
 * in millisecondi.
 *
 * Le righe si scrivono con `scrivi` (riga e indice di ricerca note_fts nella
 * stessa transazione): chi scrive con le azioni standard (create, update…)
 * lascia l'indice indietro, che si rimette in ordine alla prima apertura
 * dell'organizzazione (assicuraFts).
 */
module.exports = {
	name: "db-note",

	mixins: [
		orgDbMixin("note", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			titolo: { type: "string", columnType: "string" },
			argomento: { type: "string", columnType: "string" },
			testo: { type: "string", columnType: "text", default: "" },
			tipo: { type: "string", columnType: "string" },
			stato: { type: "string", columnType: "string" },
			fissata: booleanField({ default: false }),
			fonte: jsonField("object", { default: {} }),
			creato: ms,
			modificato: ms,
			modificatoDa: text,
			contrasto: id,
			sostituisce: id
		})
	],

	actions: {
		/**
		 * Una lettura SQL sul database dell'organizzazione, per le funzioni di
		 * lettura di lib/cervello-lettura, che sono le stesse del server MCP. Non ha
		 * una rotta. Solo un SELECT: vedi soloLettura.
		 */
		leggiSql: {
			params: {
				sql: "string",
				params: { type: "array", optional: true }
			},
			async handler(ctx) {
				const { sql, params = [] } = ctx.params;
				if (!soloLettura(sql)) throw new Error("Solo una lettura");
				const adapter = await this.assicuraFts(ctx);
				return adapter.client.raw(sql, params);
			}
		},

		/**
		 * Una scrittura logica sulle note: tutte le `operazioni`, righe e indice di
		 * ricerca, in una sola transazione. Se una fallisce non resta niente a metà.
		 * Operazioni: { op: "crea", dati } (riga nuova), { op: "aggiorna", id, campi },
		 * { op: "rimuovi", id }. Risponde con l'id della riga di ognuna.
		 */
		scrivi: {
			params: {
				operazioni: { type: "array", items: "object", min: 1 }
			},
			async handler(ctx) {
				const adapter = await this.assicuraFts(ctx);
				return adapter.client.transaction(async trx => {
					const ids = [];
					for (const operazione of ctx.params.operazioni)
						ids.push(await eseguiOperazione(trx, operazione));
					return ids;
				});
			}
		}
	},

	created() {
		// Per adattatore (uno per organizzazione, e uno nuovo se il file si
		// riapre): la promessa che note_fts c'è.
		this.ftsPronte = new WeakMap();
	},

	methods: {
		/** L'adattatore dell'organizzazione della richiesta, con note_fts creata se manca. */
		async assicuraFts(ctx) {
			const adapter = await this.getAdapter(ctx);
			if (!this.ftsPronte.has(adapter)) {
				const pronta = (async () => {
					const trovata = await adapter.client.raw(
						"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'note_fts'"
					);
					if (!trovata.length) await adapter.client.raw(FTS_CREA);
					// Note scritte prima dell'indice o senza passare da `scrivi`: quelle che
					// mancano si indicizzano, le righe d'indice senza nota si tolgono.
					await adapter.client.raw(FTS_RIEMPI);
					await adapter.client.raw(FTS_ORFANE);
				})();
				// Un errore non resta in cache: la richiesta dopo riprova.
				this.ftsPronte.set(adapter, pronta);
				pronta.catch(() => this.ftsPronte.delete(adapter));
			}
			await this.ftsPronte.get(adapter);
			return adapter;
		}
	}
};
