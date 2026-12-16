"use strict";

const { orgDbMixin, jsonField, booleanField } = require("../../lib/db");

const nullable = { type: "string", columnType: "string", optional: true, nullable: true };
const testo = { type: "string", columnType: "text", optional: true };
const ms = { type: "number", columnType: "bigInteger", optional: true, nullable: true };

/**
 * Le uscite delle pubblicazioni (lib/pubblicazioni): un post su un account, in
 * un momento. `data` («AAAA-MM-GG») e `ora` («HH:MM», di Roma) sono
 * facoltative, l'ora mai senza la data. Lo stato non si salva: si calcola a
 * ogni lettura (statoDi). Le date sono istanti in millisecondi.
 */
module.exports = {
	name: "db-uscite",

	mixins: [
		orgDbMixin("uscite", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			campagnaId: { type: "number", integer: true, columnType: "integer" },
			canale: { type: "string", columnType: "string" },
			account: { type: "string", columnType: "string", optional: true },
			formato: { type: "string", columnType: "string" },
			data: nullable,
			ora: nullable,
			testo,
			variante: testo,
			primoCommento: testo,
			// Il link da mettere nel post, con gli UTM.
			link: { type: "string", columnType: "text", optional: true, nullable: true },
			avvertenze: jsonField("array", { default: [] }),
			// Chi l'ha creata, e da quale task se è di un dipendente.
			taskId: nullable,
			autore: { type: "string", columnType: "string", optional: true },
			autoreTipo: { type: "string", columnType: "string", optional: true },
			// Vero dopo una modifica di una persona dalla bacheca.
			modificatoDaPersona: booleanField({ default: false }),
			pubblicato: ms,
			pubblicatoDa: nullable,
			linkPubblicato: { type: "string", columnType: "text", optional: true, nullable: true },
			creato: ms,
			modificato: ms
		})
	]
};
