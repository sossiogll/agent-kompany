"use strict";

const { systemDbMixin, booleanField } = require("../../lib/db");

/**
 * Le persone che entrano nella bacheca, in sistema.sqlite: una sola tabella per
 * tutte le organizzazioni (le iscrizioni dicono a quali). Il servizio accesso
 * è l'unico che le scrive.
 */
module.exports = {
	name: "db-utenti",

	mixins: [
		systemDbMixin("utenti", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			nome: { type: "string", columnType: "string" },
			// In minuscolo (lib/accesso normalizeEmail), unica.
			email: { type: "string", columnType: "string" },
			// L'hash scrypt. Le letture lo danno solo a chi lo chiede in `fields`.
			password: { type: "string", columnType: "string", hidden: "byDefault" },
			proprietario: booleanField({ default: false }),
			attivo: booleanField({ default: true }),
			createdAt: { type: "number", columnType: "bigInteger" },
			passwordAt: { type: "number", columnType: "bigInteger" }
		})
	],

	settings: {
		indexes: [{ fields: ["email"], unique: true, name: "utenti_email_unique" }]
	}
};
