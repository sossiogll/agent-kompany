"use strict";

const { orgDbMixin } = require("../../lib/db");

/**
 * Le campagne delle pubblicazioni (lib/pubblicazioni): un gruppo di uscite con
 * un nome, unico nell'organizzazione senza badare a maiuscole e accenti, e se
 * c'è il link dell'articolo. `cartellaId` è la sua cartella dell'archivio,
 * Social/<nome>, dove vanno le grafiche. `creato` è un istante in ms.
 */
module.exports = {
	name: "db-campagne",

	mixins: [
		orgDbMixin("campagne", {
			id: { type: "number", integer: true, primaryKey: true, columnType: "integer" },
			orgId: { type: "string", columnType: "string" },
			nome: { type: "string", columnType: "string" },
			link: { type: "string", columnType: "string", optional: true, nullable: true },
			cartellaId: {
				type: "number",
				integer: true,
				columnType: "integer",
				optional: true,
				nullable: true
			},
			creato: { type: "number", columnType: "bigInteger", optional: true },
			// Chi l'ha creata: un dipendente o una persona.
			creatoDa: { type: "string", columnType: "string", optional: true }
		})
	]
};
