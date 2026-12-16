"use strict";

const { orgDbMixin, jsonField, booleanField } = require("../../lib/db");
const { rinominaDipendente } = require("../../lib/rinomina");

/** Gli agenti di ogni organizzazione (prima agents/*.md). */
module.exports = {
	name: "db-agents",

	mixins: [
		orgDbMixin("agents", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			nome: { type: "string", columnType: "string" },
			ruolo: { type: "string", columnType: "string", optional: true },
			// I plugin dell'agente e le sue skill, come `plugin:skill`.
			plugins: jsonField("array", { default: [] }),
			skill: jsonField("array", { default: [] }),
			// L'AI del dipendente: "claude" (Claude Code) o "codex" (GPT, con
			// Codex). Vuoto negli agenti di prima: vale "claude" (lib/repo).
			fornitore: { type: "string", columnType: "string", optional: true },
			// Il modello di quel fornitore (`claude --model`, `codex -m`); vuoto:
			// il predefinito di Claude Code. Un dipendente GPT ne ha sempre uno.
			modello: { type: "string", columnType: "string", optional: true },
			// Lavora sul tema del sito in una copia sua e consegna un ramo.
			sviluppo: booleanField({ default: false }),
			istruzioni: { type: "string", columnType: "text", optional: true },
			// A chi risponde: il nome di un altro agente, vuoto per la direzione
			// (lib/organigramma). Avvia i task senza l'approvazione della direzione,
			// se ha chi risponde a lui.
			rispondeA: { type: "string", columnType: "string", optional: true },
			avviaDaSe: booleanField({ default: false }),
			// Ricerca e lettura web, domini in più, browser, cartelle (lib/permissions).
			// Vuoto negli agenti di prima: vale come allora, e lib/migrations lo
			// scrive all'avvio.
			permessi: jsonField("object", { optional: true }),
			attivo: booleanField({ default: true }),
			createdAt: { type: "number", columnType: "bigInteger", optional: true }
		})
	],

	actions: {
		/**
		 * Rinomina un dipendente in tutto il database dell'organizzazione: colonne,
		 * JSON e testo libero (vedi lib/rinomina), in una sola transazione. Tutte
		 * le tabelle stanno nello stesso file, quindi la transazione di questa
		 * connessione le copre tutte. Non ha una rotta: la chiama il servizio
		 * agents. Risponde con gli id dei task toccati, per gli eventi.
		 */
		rinomina: {
			params: {
				orgId: "string",
				vecchio: { type: "string", empty: false },
				nuovo: { type: "string", empty: false }
			},
			async handler(ctx) {
				const { orgId, vecchio, nuovo } = ctx.params;
				if (vecchio === nuovo) throw new Error("Il nome nuovo è uguale al vecchio");
				if (ctx.meta.orgId !== orgId)
					throw new Error("L'organizzazione della richiesta non è quella indicata");
				const adapter = await this.getAdapter(ctx);
				const tasks = await adapter.client.transaction(trx =>
					rinominaDipendente(trx, vecchio, nuovo)
				);
				return { tasks };
			}
		}
	}
};
