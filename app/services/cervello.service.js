"use strict";

const { createCervello, STATI } = require("../lib/cervello");
const { WorkflowError } = require("../lib/workflow");

// Chi scrive: l'utente della richiesta, che il gateway mette in ctx.meta.utente
// dopo aver controllato la sessione.
const chiDi = ctx => ({ nome: ctx.meta?.utente?.nome ?? "" });

// Un filtro della query: un testo, o niente (una query ripetuta arriva come lista).
const testoDi = valore => (typeof valore === "string" && valore.trim() ? valore : undefined);

// Dei campi del corpo, solo quelli che ci sono: la libreria cambia ciò che trova.
function campiDi(params, nomi) {
	const campi = {};
	for (const nome of nomi) if (params[nome] !== undefined) campi[nome] = params[nome];
	return campi;
}

/**
 * Il cervello dell'azienda per la bacheca: azioni sottili sopra lib/cervello,
 * che controlla titoli, limiti, fissate e proposte, e annuncia ogni modifica con
 * `ai.cervello.changed`. Il flusso dei giri ha la sua istanza della libreria
 * (servizio tasks) sulle stesse tabelle.
 */
module.exports = {
	name: "cervello",

	dependencies: ["db-note"],

	actions: {
		// Gli argomenti con il numero di note confermate e da rivedere.
		async argomenti(ctx) {
			return { argomenti: await this.cervello.argomenti(ctx.params.orgId) };
		},

		async elenco(ctx) {
			const { orgId, argomento, stato, q } = ctx.params;
			if (stato !== undefined && stato !== "" && !STATI.includes(stato))
				throw new WorkflowError(400, "Stato non valido");
			const note = await this.cervello.elenco(orgId, {
				argomento: testoDi(argomento),
				stato: testoDi(stato),
				q: testoDi(q)
			});
			return { note };
		},

		get(ctx) {
			return this.cervello.leggi(ctx.params.orgId, ctx.params.id);
		},

		mappa(ctx) {
			return this.cervello.mappa(ctx.params.orgId);
		},

		// Una nota scritta da una persona: sempre confermata, fonte la persona
		// (stato e fonte del corpo si ignorano) e senza `sostituisce`: le proposte
		// le lasciano i dipendenti. Scartare o rimandare da rivedere è un PATCH.
		async create(ctx) {
			const { orgId } = ctx.params;
			const chi = chiDi(ctx);
			const nota = await this.cervello.crea(
				orgId,
				{
					...campiDi(ctx.params, [
						"titolo",
						"argomento",
						"testo",
						"tipo",
						"fissata",
						"contrasto"
					]),
					stato: "confermata",
					fonte: { tipo: "persona", nome: chi.nome }
				},
				chi
			);
			ctx.meta.$statusCode = 201;
			return nota;
		},

		update(ctx) {
			const { orgId, id } = ctx.params;
			const campi = campiDi(ctx.params, [
				"titolo",
				"argomento",
				"testo",
				"tipo",
				"stato",
				"fissata"
			]);
			if (!Object.keys(campi).length) throw new WorkflowError(400, "Niente da modificare");
			return this.cervello.modifica(orgId, id, campi, chiDi(ctx));
		},

		applica(ctx) {
			return this.cervello.applica(ctx.params.orgId, ctx.params.id, chiDi(ctx));
		},

		async remove(ctx) {
			await this.cervello.elimina(ctx.params.orgId, ctx.params.id);
			return { ok: true };
		}
	},

	created() {
		this.cervello = createCervello({
			call: (action, params, opts) => this.broker.call(action, params, opts),
			emit: (name, payload) => this.broker.emit(name, payload)
		});
	}
};
