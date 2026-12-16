"use strict";

const fs = require("node:fs");

const { createArchivio } = require("../lib/archivio");
const { ORGS_DIR } = require("../lib/paths");
const { ETICHETTA_CANALE, checkUscita, createPubblicazioni } = require("../lib/pubblicazioni");
const { TASK_TITLE_MAX } = require("../lib/prompts");
const { WorkflowError } = require("../lib/workflow");

// Chi scrive dalla bacheca: sempre una persona, l'utente della richiesta, che
// il gateway mette in ctx.meta.utente dopo aver controllato la sessione. Un
// dipendente crea uscite e aggancia grafiche solo con le sue consegne
// (lib/pubblicazioni-import), mai da qui.
const chiDi = ctx => ({ nome: ctx.meta?.utente?.nome ?? "", tipo: "persona" });

// I campi di un'uscita che arrivano dal modulo; gli altri (taskId, autore,
// pubblicato…) non si scrivono da qui.
const CAMPI = [
	"campagnaId",
	"canale",
	"account",
	"formato",
	"data",
	"ora",
	"testo",
	"variante",
	"primoCommento",
	"link",
	"avvertenze",
	"grafiche"
];

function campiDi(params) {
	return Object.fromEntries(
		CAMPI.filter(nome => params[nome] !== undefined).map(nome => [nome, params[nome]])
	);
}

// La campagna scelta nel modulo: una che c'è (campagnaId) o una nuova per nome
// ({ nome, link }, o solo il nome).
function campagnaNuova(value) {
	if (value === undefined || value === null || value === "") return null;
	return typeof value === "object" ? { nome: value.nome, link: value.link } : { nome: value };
}

// Una riga su un solo rigo, nella descrizione del task.
const unaRiga = value =>
	String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();

// Al più `max` caratteri come li conta il flusso del task (length), con «…» in
// fondo se si taglia, senza spezzare un carattere fuori dal piano di base.
function taglia(value, max) {
	if (value.length <= max) return value;
	let corto = "";
	for (const char of value) {
		if (corto.length + char.length > max - 1) break;
		corto += char;
	}
	return `${corto}…`;
}

// Il nome dello zip: niente barre, che separerebbero cartelle, né caratteri di
// controllo.
function nomeZip(uscita) {
	const base = `${uscita.campagna?.nome ?? "grafiche"}-${uscita.canale}`;
	// eslint-disable-next-line no-control-regex -- si tolgono proprio quelli
	return `${base.replace(/[/\\\u0000-\u001f\u007f]/g, "-")}.zip`;
}

/**
 * Le pubblicazioni per la bacheca: azioni sottili sopra lib/pubblicazioni, che
 * controlla campi e limiti, tiene in fila le scritture di ogni organizzazione e
 * annuncia ogni modifica con `ai.pubblicazioni.changed`. Il flusso dei task ha
 * la sua istanza (servizio tasks) sulle stesse tabelle, e la stessa fila.
 */
module.exports = {
	name: "pubblicazioni",

	dependencies: ["db-campagne", "db-uscite", "db-grafiche", "documenti", "tasks"],

	settings: {
		// Le cartelle delle organizzazioni, nella cartella dati.
		aiRoot: ORGS_DIR
	},

	actions: {
		list(ctx) {
			return this.pubblicazioni.list(ctx.params.orgId);
		},

		get(ctx) {
			return this.pubblicazioni.get(ctx.params.orgId, ctx.params.id);
		},

		async create(ctx) {
			const { orgId } = ctx.params;
			const input = campiDi(ctx.params);
			const uscita = await this.pubblicazioni.createUscita(
				orgId,
				{ ...input, campagnaId: await this.campagnaIdDi(ctx, input, true) },
				chiDi(ctx)
			);
			ctx.meta.$statusCode = 201;
			return uscita;
		},

		async update(ctx) {
			const { orgId, id } = ctx.params;
			const input = campiDi(ctx.params);
			const campagnaId = await this.campagnaIdDi(ctx, input, false);
			return this.pubblicazioni.updateUscita(
				orgId,
				id,
				campagnaId === undefined ? input : { ...input, campagnaId },
				chiDi(ctx)
			);
		},

		setGrafiche(ctx) {
			const { orgId, id, grafiche } = ctx.params;
			return this.pubblicazioni.setGrafiche(orgId, id, grafiche, chiDi(ctx));
		},

		segnaPubblicato(ctx) {
			const { orgId, id, link } = ctx.params;
			return this.pubblicazioni.segnaPubblicato(orgId, id, { link }, chiDi(ctx));
		},

		annullaPubblicato(ctx) {
			return this.pubblicazioni.annullaPubblicato(ctx.params.orgId, ctx.params.id);
		},

		async remove(ctx) {
			await this.pubblicazioni.removeUscita(ctx.params.orgId, ctx.params.id);
			return { ok: true };
		},

		renameCampagna(ctx) {
			const { orgId, id, nome, link } = ctx.params;
			return this.pubblicazioni.renameCampagna(orgId, id, { nome, link });
		},

		async removeCampagna(ctx) {
			await this.pubblicazioni.removeCampagna(ctx.params.orgId, ctx.params.id);
			return { ok: true };
		},

		/**
		 * «Chiedi la grafica»: un task nel Backlog per il dipendente `agente`,
		 * con il link della scheda (che il flusso riconosce: le uscite collegate
		 * dalla descrizione) e i posti vuoti. L'autore è la persona della
		 * richiesta, che passa in ctx.meta.
		 */
		async chiediGrafica(ctx) {
			const { orgId, id, agente } = ctx.params;
			const uscita = await this.pubblicazioni.get(orgId, id);
			if (typeof agente !== "string" || !agente.trim())
				throw new WorkflowError(400, "Scegli il dipendente");
			if (uscita.pubblicato !== null && uscita.pubblicato !== undefined)
				throw new WorkflowError(409, "L'uscita è già pubblicata");
			const vuoti = uscita.grafiche.filter(g => !g.documento);
			if (!vuoti.length) throw new WorkflowError(409, "L'uscita non ha posti vuoti");
			const canale = ETICHETTA_CANALE[uscita.canale] ?? uscita.canale;
			const campagna = uscita.campagna?.nome ?? "";
			const quando = [uscita.data, uscita.ora].filter(Boolean).join(" ") || "senza data";
			const descrizione = [
				`Servono le grafiche che mancano a questa uscita: /o/${orgId}/pubblicazioni/${uscita.id}`,
				"",
				`${campagna} · ${canale} ${uscita.account} · ${uscita.formato} · ${quando}`,
				"",
				"Posti vuoti:",
				...vuoti.map(
					g =>
						`- ${g.posizione} · ${g.tipo}: ${unaRiga(g.descrizione) || "(senza descrizione)"}`
				)
			].join("\n");
			const task = await ctx.call("tasks.create", {
				orgId,
				titolo: taglia(
					`Grafica per ${campagna} · ${canale} ${uscita.account}`,
					TASK_TITLE_MAX
				),
				agente: agente.trim(),
				descrizione,
				fase: "backlog"
			});
			ctx.meta.$statusCode = 201;
			return task;
		},

		// Per il gateway, che scrive lo zip in stream: il nome dello zip e i file
		// delle grafiche in ordine, numerati per posizione (01-…, 02-…). I posti
		// vuoti si saltano; una grafica con stessaDi usa il documento dell'altra
		// (la vista l'ha già risolto). Il percorso lo dà lib/archivio. Nessuna
		// rotta la chiama.
		async zip(ctx) {
			const { orgId, id } = ctx.params;
			const uscita = await this.pubblicazioni.get(orgId, id);
			const voci = [];
			for (const grafica of uscita.grafiche) {
				if (!grafica.documento) continue;
				const file = this.archivio.filePath(orgId, grafica.documento);
				// Un file sparito dal disco non ferma lo zip delle altre.
				if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
					this.logger.warn(`Zip dell'uscita ${uscita.id}: manca il file ${file}`);
					continue;
				}
				const numero = String(grafica.posizione).padStart(2, "0");
				voci.push({ nome: `${numero}-${grafica.documento.file}`, file });
			}
			if (!voci.length) throw new WorkflowError(404, "Nessuna grafica da scaricare");
			return { nome: nomeZip(uscita), voci };
		}
	},

	methods: {
		/**
		 * La campagna dell'uscita: `campagnaId`, o quella col nome di `campagna`
		 * (si crea con la sua cartella se non c'è). I campi si controllano prima,
		 * perché un'uscita sbagliata non lasci una campagna nuova vuota.
		 * Undefined in una modifica che non cambia campagna.
		 */
		async campagnaIdDi(ctx, input, nuova) {
			const { orgId, campagna } = ctx.params;
			const { errori } = checkUscita(input, { parziale: !nuova });
			if (errori.length) throw new WorkflowError(400, errori.join("; "));
			if (input.campagnaId !== undefined) return input.campagnaId;
			const perNome = campagnaNuova(campagna);
			if (perNome) {
				// Una modifica controlla anche che l'uscita ci sia, prima di creare.
				if (!nuova) await this.pubblicazioni.get(orgId, ctx.params.id);
				return (await this.pubblicazioni.campagnaPerNome(orgId, perNome, chiDi(ctx))).id;
			}
			if (nuova) throw new WorkflowError(400, "Scegli la campagna");
			return undefined;
		}
	},

	created() {
		this.archivio = createArchivio({
			aiRoot: this.settings.aiRoot,
			call: (action, params, opts) => this.broker.call(action, params, opts),
			emit: (name, payload) => this.broker.emit(name, payload)
		});
		this.pubblicazioni = createPubblicazioni({
			call: (action, params, opts) => this.broker.call(action, params, opts),
			archivio: this.archivio,
			emit: (name, payload) => this.broker.emit(name, payload)
		});
	}
};
