"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { AI_ROOT, DATA_DIR, ORGS_DIR, REPO_ROOT } = require("../lib/paths");
const { createArchivio } = require("../lib/archivio");
const { createPubblicazioni } = require("../lib/pubblicazioni");
const { createImportPubblicazioni } = require("../lib/pubblicazioni-import");
const { createCervello } = require("../lib/cervello");
const { waitBeforeClose } = require("../lib/db");
const { importFromFiles } = require("../lib/importer");
const {
	migrateAgentPermissions,
	migrateDelegaToHierarchy,
	migrateDeliveredDocuments,
	migrateOrgAccessToAgents,
	migratePluginsToAgents,
	migrateTaskProvenance
} = require("../lib/migrations");
const { NESSUN_REPOSITORY } = require("../lib/permissions");
const { createRepo } = require("../lib/repo");
const { createSitoAgente } = require("../lib/sito-agente");
const { createWorkflow, WorkflowError } = require("../lib/workflow");
const { DOCUMENT_FILE, isRealDir, taskDir } = require("../lib/store");

const STOP_WAIT = 5000;
// Quanto aspetta il primo punto della situazione che orgs sia partito: lo
// scrive lui, l'ultimo tentativo (e tasks non lo mette fra le dipendenze, così
// le prove senza orgs partono lo stesso).
const ORGS_WAIT = 30 * 1000;

// Chi decide: il nome dell'utente della richiesta, che il gateway mette in
// ctx.meta.utente dopo aver controllato la sessione. Senza (una chiamata
// interna) vale il predefinito di lib/repo.
const nomeDi = ctx => ctx.meta?.utente?.nome || undefined;
// Allo spegnimento la 8093 si spegne anche lei, ma la chiusura non la aspetta
// più di così (Docker appeso, il Mac sospeso).
const SITE_STOP_WAIT = 20 * 1000;

// Il sito di prova delle consegne dello sviluppatore (:8093), sulla cartella
// del sito di Alessandro. Con AI_COMPANY_SITO_AGENTE=finto (la prova nel
// browser, i test) niente Docker: accensioni e spegnimenti finiscono, una riga
// ciascuno, in <cartella dati>/sito-agente.log. Senza repository (l'app del
// Mac quando non se n'è scelto uno) la 8093 non c'è: non si accende e non si
// spegne; le consegne dello sviluppatore si fermano prima (lib/workflow).
function sitoAgente(repoRoot) {
	if (!repoRoot) {
		return {
			start: async () => {
				throw new Error(NESSUN_REPOSITORY);
			},
			stop: async () => {}
		};
	}
	if (process.env.AI_COMPANY_SITO_AGENTE === "finto") {
		const log = path.join(DATA_DIR, "sito-agente.log");
		const write = line => async () => fs.appendFileSync(log, `${line}\n`);
		return { start: write("start"), stop: write("stop") };
	}
	return createSitoAgente({ siteDir: path.join(repoRoot, ".worktrees", "website", "website") });
}

/**
 * Le azioni della bacheca. La coda vive nel flusso del task (lib/workflow):
 * un giro alla volta per agente, al più due in tutto, ognuno affidato al
 * servizio runner. Organizzazioni,
 * agenti e task stanno nel database; le cartelle dei task restano su disco.
 * Ogni giro ha una riga in db-runs e il suo diario in db-activity; ogni task
 * salvato si annuncia con `ai.task.changed`.
 */
module.exports = {
	name: "tasks",

	// Le tabelle devono esistere prima dell'importazione e del recupero; il
	// runner prima del recupero, che rimette in coda i giri rimasti da fare.
	// Il passaggio dal database di prima (istanze) registra le organizzazioni
	// prima dell'importazione, che con l'elenco non vuoto non fa nulla.
	dependencies: [
		"istanze",
		"db-organizzazioni",
		"db-orgs",
		"db-agents",
		"db-tasks",
		"db-punti",
		"db-documenti",
		"db-cartelle",
		"db-campagne",
		"db-uscite",
		"db-grafiche",
		"db-note",
		"db-runs",
		"db-activity",
		"runner"
	],

	settings: {
		// Le cartelle delle organizzazioni, con i loro task, nella cartella dati.
		aiRoot: ORGS_DIR,
		// Il repo che contiene ai-company: da qui lo sviluppatore copia il ramo
		// `website` e qui torna il suo ramo.
		repoRoot: REPO_ROOT,
		// I file di prima (org.json, agents/*.md, task.md), per l'importazione.
		sourceRoot: AI_ROOT,
		// Quanto si aspettano i giri di un'organizzazione da eliminare, fermati
		// come dalla pausa (una consegna può dover spegnere la 8093).
		orgStopWait: 30 * 1000,
		// Ogni quanto la cadenza guarda se un obiettivo deve fare il punto.
		cadenzaOgni: 10 * 60 * 1000
	},

	actions: {
		listOrgs() {
			return this.repo.listOrgs();
		},

		// Per il gateway (GET riepilogo): di ogni organizzazione in `orgIds` (tutte
		// se manca) il nome, la pausa, i giri partiti, i task da decidere, quelli
		// in errore e le uscite da pubblicare (di oggi a Roma e in ritardo). Il
		// gateway passa solo le organizzazioni dell'utente e ci aggiunge il ruolo.
		// Una senza la sua cartella si salta, come in eachOrg.
		async riepilogo(ctx) {
			const wanted = Array.isArray(ctx.params.orgIds) ? new Set(ctx.params.orgIds) : null;
			const names = new Map((await this.repo.listOrgs()).map(org => [org.id, org.name]));
			const { running } = this.workflow.queueState();
			const orgs = [];
			await this.repo.eachOrg(async orgId => {
				if (wanted && !wanted.has(orgId)) return undefined;
				const tasks = await this.repo.listTasks(orgId);
				const brief = task => ({ id: task.id, titolo: task.titolo });
				orgs.push({
					id: orgId,
					nome: names.get(orgId),
					pausa: await this.repo.isPaused(orgId),
					alLavoro: running.filter(job => job.orgId === orgId).length,
					daDecidere: tasks
						.filter(t => t.fase === "da-confermare" && !t.inCoda && !t.errore)
						.map(brief),
					inErrore: tasks.filter(t => t.errore).map(brief),
					daPubblicare: await this.daPubblicare(orgId)
				});
				return undefined;
			}, "Riepilogo");
			return orgs;
		},

		async list(ctx) {
			await this.repo.getOrg(ctx.params.orgId);
			return this.workflow.listTasks(ctx.params.orgId);
		},

		get(ctx) {
			return this.workflow.getTask(ctx.params.orgId, ctx.params.id);
		},

		async dashboard(ctx) {
			await this.repo.getOrg(ctx.params.orgId);
			return this.repo.dashboard(ctx.params.orgId);
		},

		runs(ctx) {
			return this.workflow.listRuns(ctx.params.orgId, ctx.params.id);
		},

		// Per il servizio agents: chi lavora e chi aspetta. Non ha una rotta.
		queueState() {
			return this.workflow.queueState();
		},

		// Per il servizio agents: un agente riattivato riprende i suoi giri in
		// attesa. Non ha una rotta.
		resume(ctx) {
			this.workflow.resume(ctx.params.orgId, ctx.params.agente);
			return true;
		},

		// Ferma l'azienda o la riprende; `rilancia`, alla ripresa, rimette in coda
		// anche i task fermati dalla pausa. Solo booleani: un'altra cosa è un
		// errore, non un «no».
		async pausa(ctx) {
			const { orgId, pausa, rilancia } = ctx.params;
			if (typeof pausa !== "boolean") throw new WorkflowError(400, "Pausa non valida");
			if (rilancia !== undefined && typeof rilancia !== "boolean")
				throw new WorkflowError(400, "Rilancia non valido");
			const result = pausa
				? await this.workflow.pause(orgId)
				: await this.workflow.unpause(orgId, { rilancia: rilancia === true });
			this.broker.emit("ai.org.changed", { id: orgId });
			return result;
		},

		// Per il servizio orgs, prima di eliminare l'organizzazione: la pausa, e
		// l'attesa che i suoi giri abbiano scritto il loro esito. Non ha una rotta.
		async fermaOrg(ctx) {
			const { orgId } = ctx.params;
			await this.workflow.pause(orgId);
			if (!(await this.workflow.orgIdle(orgId, this.settings.orgStopWait)))
				throw new WorkflowError(
					409,
					"Un giro dell'organizzazione non si è ancora fermato: riprova fra poco"
				);
			return true;
		},

		// Per il servizio orgs, a organizzazione nel cestino: la coda la dimentica e
		// il runner la libera, così lo stesso id può tornare. Non ha una rotta.
		async dimenticaOrg(ctx) {
			const { orgId } = ctx.params;
			await this.workflow.forgetOrg(orgId);
			await this.broker.call("runner.releaseOrg", { orgId });
			return true;
		},

		async create(ctx) {
			const { orgId, titolo, agente, descrizione, fase, attese } = ctx.params;
			const task = await this.workflow.create(
				orgId,
				{ titolo, agente, descrizione, fase, attese },
				{ creatoDa: nomeDi(ctx) }
			);
			ctx.meta.$statusCode = 201;
			return task;
		},

		// Fra Backlog e Da fare, nei due sensi. Chi lo sposta in Da fare lo approva.
		move(ctx) {
			const { orgId, id, fase } = ctx.params;
			return this.workflow.move(orgId, id, fase, { da: nomeDi(ctx) });
		},

		remove(ctx) {
			return this.workflow.remove(ctx.params.orgId, ctx.params.id);
		},

		update(ctx) {
			const { orgId, id, titolo, agente, descrizione, attese } = ctx.params;
			return this.workflow.updateRequest(orgId, id, { titolo, agente, descrizione, attese });
		},

		// «È pronto» su un'attesa del task: porta il nome di chi l'ha segnata.
		pronta(ctx) {
			const { orgId, id, attesaId } = ctx.params;
			return this.workflow.segnaPronta(orgId, id, attesaId, { da: nomeDi(ctx) });
		},

		confirm(ctx) {
			const { orgId, id, files } = ctx.params;
			return this.workflow.confirm(orgId, id, files);
		},

		changes(ctx) {
			const { orgId, id, note } = ctx.params;
			return this.workflow.requestChanges(orgId, id, note, { da: nomeDi(ctx) });
		},

		retry(ctx) {
			return this.workflow.retry(ctx.params.orgId, ctx.params.id);
		},

		// Il pulsante «Fai il punto» dell'obiettivo `id`: passa davanti, come le
		// decisioni di una persona, e porta il suo nome.
		async punto(ctx) {
			const { orgId, id } = ctx.params;
			const task = await this.workflow.startPunto(orgId, id, {
				creatoDa: nomeDi(ctx),
				urgent: true
			});
			ctx.meta.$statusCode = 201;
			return task;
		},

		stop(ctx) {
			return this.workflow.halt(ctx.params.orgId, ctx.params.id);
		},

		// I documenti li scrive l'agente: niente link, solo file veri dentro una
		// deliverables vera.
		async deliverable(ctx) {
			const { orgId, id, file } = ctx.params;
			await this.repo.getTask(orgId, id);
			const deliverables = path.join(
				taskDir(this.settings.aiRoot, orgId, id),
				"deliverables"
			);
			const target = path.join(deliverables, file);
			if (
				!DOCUMENT_FILE.test(file) ||
				!isRealDir(deliverables) ||
				!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()
			) {
				throw new WorkflowError(404, "Documento non trovato");
			}
			ctx.meta.$responseType = "text/plain; charset=utf-8";
			return fs.readFileSync(target, "utf8");
		}
	},

	methods: {
		// Le uscite da pubblicare di un'organizzazione, per il riepilogo: una
		// lettura che non riesce lascia l'elenco vuoto, non il riepilogo.
		async daPubblicare(orgId) {
			try {
				return await this.pubblicazioni.daPubblicare(orgId, Date.now());
			} catch (error) {
				this.logger.warn(
					`Riepilogo: uscite da pubblicare di ${orgId} non lette (${error.message})`
				);
				return [];
			}
		},

		// Un controllo della cadenza su ogni organizzazione: un errore in una si
		// scrive e le altre si controllano lo stesso.
		async controllaPunti(now = Date.now()) {
			const warn = message => this.logger.warn(message);
			try {
				await this.repo.eachOrg(async orgId => {
					try {
						await this.workflow.checkPunti(orgId, now);
					} catch (error) {
						warn(
							`Punto della situazione: controllo di ${orgId} non riuscito (${error.message})`
						);
					}
					return undefined;
				}, "Punto della situazione");
			} catch (error) {
				warn(`Punto della situazione: controllo non riuscito (${error.message})`);
			}
		}
	},

	events: {
		// Un passo dell'agente, dal runner: va nel diario del suo giro.
		"ai.activity"(ctx) {
			const { runId, orgId, taskId, agente, at, kind, text } = ctx.params;
			return this.workflow.record({ runId, orgId, taskId, agente, at, kind, text });
		}
	},

	created() {
		this.dbCall = (action, params, opts) => this.broker.call(action, params, opts);
		this.repo = createRepo({
			aiRoot: this.settings.aiRoot,
			call: this.dbCall,
			emit: (name, payload) => this.broker.emit(name, payload),
			warn: message => this.logger.warn(message)
		});
		// L'archivio dei documenti: a consegna riuscita il flusso ci mette quelli
		// del task.
		this.archivio = createArchivio({
			aiRoot: this.settings.aiRoot,
			call: this.dbCall,
			emit: (name, payload) => this.broker.emit(name, payload)
		});
		// Le pubblicazioni: campagne, uscite e grafiche, con le cartelle delle
		// campagne nell'archivio; con le importazioni dalle consegne
		// (pubblicazioni.json e grafiche.json), che il flusso fa a consegna riuscita.
		const pubblicazioni = createPubblicazioni({
			call: this.dbCall,
			archivio: this.archivio,
			emit: (name, payload) => this.broker.emit(name, payload)
		});
		this.pubblicazioni = {
			...pubblicazioni,
			...createImportPubblicazioni({
				aiRoot: this.settings.aiRoot,
				call: this.dbCall,
				archivio: this.archivio,
				pubblicazioni
			})
		};
		// Il cervello dell'azienda: a giro riuscito il flusso ci mette le note di
		// work/cervello.json.
		this.cervello = createCervello({
			call: this.dbCall,
			emit: (name, payload) => this.broker.emit(name, payload)
		});
		const { repoRoot } = this.settings;
		this.sito = sitoAgente(repoRoot);
		// Quanti piani di un agente possono aspettare Alessandro insieme:
		// AI_COMPANY_PIANI_IN_ATTESA, se no quello del flusso (2).
		const piani = Number.parseInt(process.env.AI_COMPANY_PIANI_IN_ATTESA ?? "", 10);
		this.workflow = createWorkflow({
			aiRoot: this.settings.aiRoot,
			repo: this.repo,
			execute: job => this.broker.call("runner.execute", job, { timeout: 0 }),
			repoRoot,
			sito: this.sito,
			plansWaitingMax: piani > 0 ? piani : undefined,
			stopOrg: orgId => this.broker.call("runner.stopOrg", { orgId }, { timeout: 0 }),
			releaseOrg: orgId => this.broker.call("runner.releaseOrg", { orgId }),
			stopTask: (orgId, taskId) =>
				this.broker.call("runner.stopTask", { orgId, taskId }, { timeout: 0 }),
			releaseTask: (orgId, taskId) =>
				this.broker.call("runner.releaseTask", { orgId, taskId }),
			segnaTentativo: async (orgId, id, at) => {
				await this.broker.waitForServices(["orgs"], ORGS_WAIT);
				return this.broker.call("orgs.segnaTentativo", { orgId, id, at });
			},
			archivio: this.archivio,
			pubblicazioni: this.pubblicazioni,
			cervello: this.cervello
		});
	},

	// Alla prima partenza i file vecchi (org.json, agents/*.md, task.md) passano
	// nel database; il plugin dell'organizzazione passa ai suoi agenti, e gli
	// agenti di prima ricevono i permessi che avevano, i task delegati di prima
	// la loro provenienza e la delega a mano diventa organigramma, i documenti
	// già consegnati entrano nell'archivio; poi i task rimasti a metà
	// dall'ultimo spegnimento. Poi la cadenza: un controllo
	// subito (il Mac era spento il lunedì) e uno ogni dieci minuti.
	async started() {
		this.releaseDb = waitBeforeClose(() => this.workflow.idle());
		const { sourceRoot, aiRoot } = this.settings;
		await importFromFiles({ sourceRoot, aiRoot, call: this.dbCall });
		const warn = message => this.logger.warn(message);
		await migratePluginsToAgents(this.dbCall, warn);
		await migrateAgentPermissions(this.dbCall, warn);
		await migrateOrgAccessToAgents(this.dbCall, warn);
		await migrateTaskProvenance(this.dbCall, warn);
		await migrateDelegaToHierarchy(this.dbCall, warn);
		await migrateDeliveredDocuments(this.dbCall, aiRoot, warn);
		await this.workflow.recover();
		await this.controllaPunti();
		// Il timer non tiene acceso il processo; stopped lo ferma.
		this.cadenza = setInterval(() => this.controllaPunti(), this.settings.cadenzaOgni).unref();
	},

	// La coda si ferma; l'esecuzione in corso la chiude il runner, e il suo
	// esito va scritto nel task prima che il programma esca. Poi la 8093: una
	// consegna interrotta (o il suo spegnimento non riuscito) non deve
	// lasciarla accesa dopo Ctrl-C.
	async stopped() {
		clearInterval(this.cadenza);
		this.cadenza = null;
		this.workflow.stop();
		await Promise.race([
			this.workflow.idle(),
			new Promise(resolve => setTimeout(resolve, STOP_WAIT).unref())
		]);
		this.releaseDb?.();
		await Promise.race([
			Promise.resolve()
				.then(() => this.sito.stop())
				.catch(error =>
					console.error(
						`Sito di prova: spegnimento all'uscita non riuscito (${error.message})`
					)
				),
			new Promise(resolve => setTimeout(resolve, SITE_STOP_WAIT).unref())
		]);
	}
};
