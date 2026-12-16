"use strict";

const { systemDbMixin } = require("../../lib/db");

/**
 * Chi è in quale organizzazione, e con che ruolo (lib/accesso RUOLI), in
 * sistema.sqlite. Il proprietario non ha bisogno di iscrizioni: è
 * amministratore di tutte.
 */
module.exports = {
	name: "db-iscrizioni",

	mixins: [
		systemDbMixin("iscrizioni", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			utenteId: { type: "string", columnType: "string" },
			ruolo: { type: "string", columnType: "string" },
			createdAt: { type: "number", columnType: "bigInteger" }
		})
	],

	settings: {
		// Una persona sta in un'organizzazione una volta sola.
		indexes: [
			{ fields: ["orgId", "utenteId"], unique: true, name: "iscrizioni_org_utente_unique" }
		]
	}
};
