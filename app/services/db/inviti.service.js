"use strict";

const { systemDbMixin, booleanField } = require("../../lib/db");

/**
 * I link da usare una volta, in sistema.sqlite: gli inviti in
 * un'organizzazione (`tipo` "invito") e quelli per reimpostare la password
 * (`tipo` "password"). L'id è lo SHA-256 del token del link.
 */
module.exports = {
	name: "db-inviti",

	mixins: [
		systemDbMixin("inviti", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			tipo: { type: "string", columnType: "string" },
			// Per un invito: dove, a chi e con che ruolo.
			orgId: { type: "string", columnType: "string", optional: true, nullable: true },
			email: { type: "string", columnType: "string", optional: true, nullable: true },
			ruolo: { type: "string", columnType: "string", optional: true, nullable: true },
			// Per un link della password: di chi è l'account.
			utenteId: { type: "string", columnType: "string", optional: true, nullable: true },
			creatoDa: { type: "string", columnType: "string", optional: true, nullable: true },
			createdAt: { type: "number", columnType: "bigInteger" },
			scade: { type: "number", columnType: "bigInteger" },
			usato: booleanField({ default: false })
		})
	]
};
