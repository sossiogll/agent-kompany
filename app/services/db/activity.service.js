"use strict";

const { orgDbMixin } = require("../../lib/db");

/** Il registro di ciò che un agente fa durante un'esecuzione. */
module.exports = {
	name: "db-activity",

	mixins: [
		orgDbMixin("activity", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			runId: { type: "number", integer: true, columnType: "integer", optional: true },
			orgId: { type: "string", columnType: "string" },
			taskId: { type: "string", columnType: "string", optional: true },
			agente: { type: "string", columnType: "string", optional: true },
			at: { type: "number", columnType: "bigInteger" },
			kind: { type: "string", columnType: "string" },
			text: { type: "string", columnType: "text", optional: true }
		})
	]
};
