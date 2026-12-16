"use strict";

const { orgDbMixin, jsonField, booleanField } = require("../../lib/db");

/** Le organizzazioni (prima org.json), con missione e obiettivi dell'azienda. */
module.exports = {
	name: "db-orgs",

	mixins: [
		orgDbMixin("orgs", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			name: { type: "string", columnType: "string" },
			read: jsonField("array"),
			domains: jsonField("array"),
			credentials: jsonField("array"),
			plugin: { type: "string", columnType: "string", optional: true },
			// In markdown; le righe di prima della colonna la leggono vuota (lib/repo).
			missione: { type: "string", columnType: "text", optional: true },
			obiettivi: jsonField("array", { default: [] }),
			// L'azienda ferma: nessun giro nuovo parte. Il comportamento è del flusso.
			pausa: booleanField({ default: false }),
			// Le AI usabili dai dipendenti: { claude: { usabile }, codex: { usabile } }.
			// Vuoto: Claude sì, GPT no (lib/fornitori, impostazioniDi).
			fornitori: jsonField("object", { optional: true }),
			createdAt: { type: "number", columnType: "bigInteger", optional: true }
		})
	]
};
