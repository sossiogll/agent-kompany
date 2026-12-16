"use strict";

const { orgDbMixin } = require("../../lib/db");

/**
 * Lo storico dei punti della situazione: uno per volta che il responsabile di
 * un obiettivo ne fa il punto. `valore` è l'ultima misura, se il punto ne ha
 * una; `esito` è «ok» o «senza-resoconto» (il giro è finito senza resoconto).
 */
module.exports = {
	name: "db-punti",

	mixins: [
		orgDbMixin("punti", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			obiettivoId: { type: "string", columnType: "string" },
			// L'istante del punto, ISO.
			at: { type: "string", columnType: "string" },
			agente: { type: "string", columnType: "string", optional: true },
			valore: { type: "number", columnType: "double", optional: true, nullable: true },
			resoconto: { type: "string", columnType: "text", optional: true },
			// Il task del punto.
			taskId: { type: "string", columnType: "string", optional: true },
			esito: { type: "string", columnType: "string", optional: true }
		})
	]
};
