"use strict";

const { orgDbMixin } = require("../../lib/db");

const rif = {
	type: "number",
	integer: true,
	columnType: "integer",
	optional: true,
	nullable: true
};
const nullable = { type: "string", columnType: "string", optional: true, nullable: true };

/**
 * Le grafiche delle uscite (lib/pubblicazioni): i posti da riempire, in ordine
 * di `posizione` (da 1). `documentoId` è il documento dell'archivio che lo
 * riempie, vuoto finché manca; `stessaDi` l'id di un'altra grafica (anche di
 * un'altra uscita) di cui usa il documento. Chi l'ha agganciato, se dipendente
 * o persona, e quando (ms).
 */
module.exports = {
	name: "db-grafiche",

	mixins: [
		orgDbMixin("grafiche", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			uscitaId: { type: "number", integer: true, columnType: "integer" },
			posizione: { type: "number", integer: true, columnType: "integer" },
			tipo: { type: "string", columnType: "string" },
			descrizione: { type: "string", columnType: "text", optional: true },
			alt: { type: "string", columnType: "text", optional: true },
			documentoId: rif,
			stessaDi: rif,
			agganciataDa: nullable,
			agganciataTipo: nullable,
			agganciata: { type: "number", columnType: "bigInteger", optional: true, nullable: true }
		})
	]
};
