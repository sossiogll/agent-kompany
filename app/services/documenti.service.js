"use strict";

const { createArchivio, eUnCaricamento } = require("../lib/archivio");
const { ORGS_DIR } = require("../lib/paths");
const { WorkflowError } = require("../lib/workflow");

// Chi carica o cambia: il nome dell'utente della richiesta, che il gateway
// mette in ctx.meta.utente dopo aver controllato la sessione.
const nomeDi = ctx => ctx.meta?.utente?.nome ?? "";

// I tag arrivano come lista (JSON) o come testo separato da virgole (il
// modulo del caricamento); undefined lascia quelli che ci sono.
function tagsOf(value) {
	if (value === undefined) return undefined;
	if (typeof value === "string") return value.split(",");
	return value;
}

// Il contenuto di un file caricato: solo un Buffer, che arriva dal gestore del
// multipart del gateway e mai da un corpo JSON.
function contenutoOf(value) {
	if (!Buffer.isBuffer(value)) throw new WorkflowError(400, "Manca il file");
	return value;
}

// Il file di un caricamento: o il contenuto (un Buffer) o `sorgente`, il
// percorso di un file temporaneo che il gateway ha scritto a pezzi nella
// cartella dei documenti di quell'organizzazione (e non altrove: da qui non si
// legge nient'altro). Restituisce l'una o l'altra voce per lib/archivio.
function fileOf(aiRoot, orgId, { contenuto, sorgente }) {
	if (sorgente === undefined) return { contenuto: contenutoOf(contenuto) };
	let valido = false;
	try {
		valido = eUnCaricamento(aiRoot, orgId, sorgente);
	} catch {
		// Un'organizzazione con un id non valido: non c'è un file suo.
	}
	if (!valido) throw new WorkflowError(400, "File non valido");
	return { sorgente };
}

/**
 * L'archivio dei documenti per la bacheca: azioni sottili sopra lib/archivio,
 * che controlla nomi, formati, limiti e cartelle, riscrive indice.md e annuncia
 * ogni modifica con `ai.documenti.changed`. Il flusso dei task ha la sua
 * istanza dell'archivio (servizio tasks) sugli stessi file e tabelle.
 */
module.exports = {
	name: "documenti",

	dependencies: ["db-documenti", "db-cartelle", "db-tasks"],

	settings: {
		// Le cartelle delle organizzazioni, nella cartella dati.
		aiRoot: ORGS_DIR
	},

	actions: {
		list(ctx) {
			const { orgId, taskId } = ctx.params;
			return this.archivio.list(orgId, {
				taskId: typeof taskId === "string" && taskId ? taskId : undefined
			});
		},

		get(ctx) {
			return this.archivio.get(ctx.params.orgId, ctx.params.id);
		},

		// Per il gateway, che manda il file in stream: il documento e il percorso
		// del suo file, controllato da lib/archivio. Nessuna rotta la chiama.
		async file(ctx) {
			const { orgId, id } = ctx.params;
			const documento = await this.archivio.get(orgId, id);
			return { documento, percorso: this.archivio.filePath(orgId, documento) };
		},

		async create(ctx) {
			const { orgId, nomeFile, contenuto, sorgente, titolo, cartellaId, tag } = ctx.params;
			const documento = await this.archivio.create(orgId, {
				nomeFile,
				...fileOf(this.settings.aiRoot, orgId, { contenuto, sorgente }),
				titolo,
				cartellaId,
				tag: tagsOf(tag),
				autore: nomeDi(ctx),
				autoreTipo: "persona"
			});
			ctx.meta.$statusCode = 201;
			return documento;
		},

		update(ctx) {
			const { orgId, id, titolo, cartellaId, tag } = ctx.params;
			return this.archivio.update(
				orgId,
				id,
				{ titolo, cartellaId, tag: tagsOf(tag) },
				nomeDi(ctx)
			);
		},

		writeText(ctx) {
			const { orgId, id, testo } = ctx.params;
			if (typeof testo !== "string") throw new WorkflowError(400, "Scrivi il testo");
			return this.archivio.writeText(orgId, id, testo, nomeDi(ctx));
		},

		replaceFile(ctx) {
			const { orgId, id, nomeFile, contenuto, sorgente } = ctx.params;
			return this.archivio.replaceFile(
				orgId,
				id,
				{ nomeFile, ...fileOf(this.settings.aiRoot, orgId, { contenuto, sorgente }) },
				nomeDi(ctx)
			);
		},

		async remove(ctx) {
			await this.archivio.remove(ctx.params.orgId, ctx.params.id);
			return { ok: true };
		},

		async createFolder(ctx) {
			const { orgId, nome, padreId } = ctx.params;
			const cartella = await this.archivio.createFolder(orgId, { nome, padreId });
			ctx.meta.$statusCode = 201;
			return cartella;
		},

		updateFolder(ctx) {
			const { orgId, id, nome, padreId } = ctx.params;
			return this.archivio.updateFolder(orgId, id, { nome, padreId });
		},

		async removeFolder(ctx) {
			await this.archivio.removeFolder(ctx.params.orgId, ctx.params.id);
			return { ok: true };
		},

		// Per i servizi: i documenti sono cambiati fuori dall'archivio (un autore
		// rinominato) e indice.md, che gli agenti leggono, va riscritto. Nessuna
		// rotta la chiama.
		async riscriviIndice(ctx) {
			await this.archivio.changed(ctx.params.orgId);
			return { ok: true };
		}
	},

	created() {
		this.archivio = createArchivio({
			aiRoot: this.settings.aiRoot,
			call: (action, params, opts) => this.broker.call(action, params, opts),
			emit: (name, payload) => this.broker.emit(name, payload)
		});
	}
};
