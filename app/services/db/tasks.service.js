"use strict";

const { orgDbMixin, jsonField } = require("../../lib/db");

const text = { type: "string", columnType: "string", optional: true };

/** I task (prima task.md); i documenti prodotti dall'agente sono nel campo `documenti`. */
module.exports = {
	name: "db-tasks",

	mixins: [
		orgDbMixin("tasks", {
			id: { type: "string", primaryKey: true, generated: "user", columnType: "string" },
			orgId: { type: "string", columnType: "string" },
			titolo: { type: "string", columnType: "string" },
			agente: text,
			fase: text,
			lavoro: text,
			sessione: text,
			// Il fornitore della sessione ("claude", "codex"): si riprende solo con
			// lo stesso. Vuoto nei task di prima: Claude (lib/workflow).
			sessioneFornitore: text,
			// Per Codex, l'impronta del recinto con cui la sessione è nata: si
			// riprende solo con lo stesso recinto (lib/fornitori/codex).
			sessioneRecinto: text,
			errore: text,
			avviso: text,
			// La fase del giro in coda ("analisi" o "consegna"), "" se non aspetta:
			// un giro in attesa di un agente disattivato sopravvive al riavvio.
			inCoda: text,
			creato: text,
			richiesta: { type: "string", columnType: "text", optional: true },
			trovato: { type: "string", columnType: "text", optional: true },
			documenti: jsonField("array", { default: [] }),
			// Le attese del task (lib/attese): una data, un altro task, una condizione;
			// le righe di prima leggono [].
			attese: jsonField("array", { default: [] }),
			// Chi ha creato il task; le righe di prima della colonna restano vuote
			// e si leggono come «Alessandro» (lib/repo).
			creatoDa: text,
			// L'agente che ha proposto il task (lib/workflow, le proposte di
			// nuovi-task.json); vuoto se l'ha creato una persona. Lo decide solo la
			// strada delle proposte, mai il testo di `creatoDa`: il prompt avverte
			// chi lo riceve (lib/prompts).
			propostoDa: text,
			// Chi l'ha approvato: chi l'ha spostato dal Backlog in Da fare
			// (lib/workflow, move) o, con l'interruttore, l'agente stesso che lo
			// propone e lo fa partire subito. Il prompt di un task proposto da un
			// agente dice chi l'ha approvato.
			approvatoDa: text,
			// Chi ha chiesto le ultime modifiche: il prompt delle modifiche lo dice.
			modificheDa: text,
			// Il lavoro di un agente sviluppatore: ramo, commit, file, avvisi.
			sviluppo: jsonField("object", { optional: true, default: null }),
			// I commit fatti dal programma nelle cartelle in scrittura dell'agente,
			// uno per cartella: { cartella, ramo, base, commits, file, avvisi }.
			cartelle: jsonField("array", { optional: true, default: [] }),
			// «punto» per un punto della situazione di un obiettivo (lib/workflow),
			// vuoto per un task normale; `obiettivoId` è l'obiettivo del punto
			// (anche nei task proposti durante il punto, che restano di tipo vuoto)
			// e `puntoId` il punto (db-punti) da cui nasce un task proposto.
			tipo: text,
			obiettivoId: text,
			puntoId: {
				type: "number",
				integer: true,
				columnType: "integer",
				optional: true,
				nullable: true
			},
			note: { type: "string", columnType: "text", optional: true },
			// I documenti passati nell'archivio (lib/archivio), uno per origine con
			// l'impronta dell'ultimo contenuto importato: [{ origine, impronta }].
			// null = mai importato: la migrazione dei documenti di prima lo prende.
			documentiImportati: jsonField("array", { optional: true, nullable: true }),
			// Le pubblicazioni passate dalle consegne (lib/pubblicazioni-import): per
			// pubblicazioni.json { voce, uscitaId, impronta } (la voce N è
			// quell'uscita, con l'impronta della voce), per grafiche.json { uscita,
			// posizione, impronta } (l'aggancio fatto, con l'impronta del documento).
			// Un nuovo giro non duplica le uscite né ripete gli agganci.
			pubblicazioniImportate: jsonField("array", { optional: true, nullable: true })
		})
	]
};
