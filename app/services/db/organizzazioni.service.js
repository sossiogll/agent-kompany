"use strict";

const { systemDbMixin } = require("../../lib/db");

/**
 * L'elenco delle organizzazioni del server, in sistema.sqlite. Il resto di
 * ogni organizzazione sta nel suo orgs/<id>/org.sqlite.
 */
module.exports = {
	name: "db-organizzazioni",

	mixins: [
		systemDbMixin("organizzazioni", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			name: { type: "string", columnType: "string" },
			createdAt: { type: "number", columnType: "bigInteger" }
		})
	]
};
