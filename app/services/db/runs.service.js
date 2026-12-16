"use strict";

const { orgDbMixin, booleanField } = require("../../lib/db");

/** Le esecuzioni di `claude -p`: una per fase di un task. */
module.exports = {
	name: "db-runs",

	mixins: [
		orgDbMixin("runs", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			taskId: { type: "string", columnType: "string" },
			agente: { type: "string", columnType: "string", optional: true },
			phase: { type: "string", columnType: "string", optional: true },
			sessione: { type: "string", columnType: "string", optional: true },
			startedAt: { type: "number", columnType: "bigInteger", optional: true },
			endedAt: { type: "number", columnType: "bigInteger", optional: true, nullable: true },
			ok: booleanField({ optional: true, nullable: true }),
			errore: { type: "string", columnType: "string", optional: true },
			costUsd: { type: "number", columnType: "double", optional: true, nullable: true },
			steps: { type: "number", integer: true, columnType: "integer", default: 0 }
		})
	]
};
