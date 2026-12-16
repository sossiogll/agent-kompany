"use strict";

const { systemDbMixin } = require("../../lib/db");

/**
 * Le sessioni aperte, in sistema.sqlite. L'id è lo SHA-256 del token del
 * cookie: chi legge il database non ha i token.
 */
module.exports = {
	name: "db-sessioni",

	mixins: [
		systemDbMixin("sessioni", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			utenteId: { type: "string", columnType: "string" },
			createdAt: { type: "number", columnType: "bigInteger" },
			// L'ultimo uso: dopo 30 giorni senza, la sessione non vale più.
			usataAt: { type: "number", columnType: "bigInteger" }
		})
	],

	settings: {
		indexes: [{ fields: ["utenteId"], name: "sessioni_utente" }]
	}
};
