"use strict";

const { orgDbMixin } = require("../../lib/db");

/** Le cartelle dell'archivio: un albero, `padreId` vuoto per quelle in cima. */
module.exports = {
	name: "db-cartelle",

	mixins: [
		orgDbMixin("cartelle", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			nome: { type: "string", columnType: "string" },
			padreId: {
				type: "number",
				integer: true,
				columnType: "integer",
				optional: true,
				nullable: true
			}
		})
	]
};
