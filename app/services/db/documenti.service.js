"use strict";

const { orgDbMixin, jsonField } = require("../../lib/db");

const text = { type: "string", columnType: "string", optional: true };
const ms = { type: "number", columnType: "bigInteger", optional: true };

/**
 * I documenti dell'archivio: una riga per file, il file sta in
 * documenti/<id>/<file> nella cartella dell'organizzazione (lib/archivio).
 * `impronta` è lo SHA-256 del file consegnato da un task: la consegna ripetuta
 * con lo stesso file non lo reimporta. Le date sono istanti in millisecondi.
 */
module.exports = {
	name: "db-documenti",

	mixins: [
		orgDbMixin("documenti", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			titolo: { type: "string", columnType: "string" },
			// Il nome del file dentro la cartella del documento, e il suo formato
			// (l'estensione, minuscola).
			file: { type: "string", columnType: "string" },
			formato: text,
			dimensione: { type: "number", integer: true, columnType: "integer", default: 0 },
			cartellaId: {
				type: "number",
				integer: true,
				columnType: "integer",
				optional: true,
				nullable: true
			},
			tag: jsonField("array", { default: [] }),
			// Chi l'ha creato: il nome di una persona o di un agente.
			autore: text,
			autoreTipo: text,
			// Il task da cui viene, col titolo e la data di creazione (il suo `creato`)
			// di allora; vuoti per un file caricato. Un task eliminato e rifatto con lo
			// stesso id ha un'altra data: i documenti di quello non sono suoi.
			taskId: { type: "string", columnType: "string", optional: true, nullable: true },
			taskTitolo: { type: "string", columnType: "string", optional: true, nullable: true },
			taskCreato: { type: "string", columnType: "string", optional: true, nullable: true },
			origine: { type: "string", columnType: "string", optional: true, nullable: true },
			impronta: { type: "string", columnType: "string", optional: true, nullable: true },
			creato: ms,
			modificato: ms,
			modificatoDa: text
		})
	]
};
