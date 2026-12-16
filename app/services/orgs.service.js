"use strict";

const os = require("node:os");
const path = require("node:path");

const { PERMESSI } = require("../lib/accesso");
const {
	checkAzienda,
	obiettivoSalvato,
	rinfrescaIdoneita,
	senzaAgente
} = require("../lib/azienda");
const { orgMeta } = require("../lib/db");
const { AI_ROOT, DATA_DIR, ORGS_DIR, REPO_ROOT } = require("../lib/paths");
const { checkPermissions, diffPermissions } = require("../lib/permissions");
const { listPlugins, listSkills, pluginsFileOf } = require("../lib/policy");
const { createRepo, slugOf } = require("../lib/repo");
const { WorkflowError } = require("../lib/workflow");

// Cartelle di ai-company che non erano organizzazioni: i nomi restano esclusi.
const RESERVED = ["app", "web", "data", "node_modules"];

// I servizi dati con un adattatore per organizzazione: si chiudono prima che la
// cartella vada nel cestino.
const ORG_DB = [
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
	"db-activity"
];

const NOME_ESATTO = "Scrivi il nome esatto dell'organizzazione";

function requireName(value) {
	const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
	if (!name) throw new WorkflowError(400, "Scrivi il nome dell'organizzazione");
	return name;
}

/**
 * Le organizzazioni e i loro permessi: che cosa leggono i loro agenti, con
 * quali credenziali e su quali domini. Ogni permesso passa da lib/permissions
 * prima di arrivare nel database; ogni cambiamento si annuncia con
 * `ai.org.changed`. Il plugin è dell'agente: un campo `plugin` si ignora.
 * `plugins` elenca quelli installati, per il modulo dell'agente.
 */
module.exports = {
	name: "orgs",

	// Le organizzazioni del database di prima arrivano con istanze.
	dependencies: ["istanze", "db-organizzazioni", "db-orgs", "db-agents", "db-tasks", "db-punti"],

	settings: {
		// Le cartelle delle organizzazioni, nella cartella dati.
		aiRoot: ORGS_DIR,
		repoRoot: REPO_ROOT,
		// La cartella ai-company del repo e la cartella dati: gli agenti non le
		// leggono (lib/permissions).
		aiDir: AI_ROOT,
		dataDir: DATA_DIR,
		// Dove vanno le organizzazioni eliminate: nella cartella dati, sullo
		// stesso disco delle loro cartelle.
		cestino: path.join(DATA_DIR, "cestino"),
		home: os.homedir(),
		// Se manca: quello di Claude Code nella home.
		pluginsFile: null
	},

	actions: {
		get(ctx) {
			return this.repo.getOrg(ctx.params.orgId);
		},

		create(ctx) {
			return this.inTurn(async () => {
				const name = requireName(ctx.params.name);
				const id = slugOf(name);
				// slugOf ripiega su "task" quando il nome non ha lettere né cifre.
				const plain = name.normalize("NFD").replace(/\p{M}/gu, "");
				if (RESERVED.includes(id) || !/[a-z0-9]/i.test(plain))
					throw new WorkflowError(409, "Nome non ammesso");
				// Una cartella rimasta senza organizzazione tiene il nome occupato.
				if (await this.repo.isOrgTaken(id))
					throw new WorkflowError(409, "Esiste già un'organizzazione con questo nome");
				const value = this.permissionsOf(ctx.params);
				// Iscrizioni e inviti rimasti di un'organizzazione eliminata con lo
				// stesso id (togliOrg non riuscito dopo lo spostamento nel cestino)
				// non passano a quella nuova. Se non si tolgono, non si crea.
				await ctx.call("accesso.togliOrg", { orgId: id });
				await this.repo.createOrg({ id, name, ...value });
				this.changed(id);
				ctx.meta.$statusCode = 201;
				return this.repo.getOrg(id);
			});
		},

		update(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				await this.repo.getOrg(orgId);
				const name = requireName(ctx.params.name);
				const value = this.permissionsOf(ctx.params);
				await this.repo.saveOrg(orgId, { name, ...value });
				this.changed(orgId);
				return this.repo.getOrg(orgId);
			});
		},

		/**
		 * Elimina l'organizzazione, solo per il proprietario e con il nome
		 * riscritto in `conferma`: la ferma come la pausa e aspetta i suoi giri,
		 * toglie la riga dell'elenco, chiude le connessioni al suo database e
		 * sposta la sua cartella nel cestino; poi toglie iscrizioni e inviti.
		 * Nulla si cancella. Il gateway la chiama con un'attesa lunga (i giri).
		 */
		remove(ctx) {
			return this.inTurn(async () => {
				const { orgId, conferma } = ctx.params;
				const org = await this.repo.getOrg(orgId);
				if (typeof conferma !== "string" || conferma.trim() !== org.name)
					throw new WorkflowError(400, NOME_ESATTO);
				if (ctx.meta.utente?.proprietario !== true) throw new WorkflowError(403, PERMESSI);
				await ctx.call("tasks.fermaOrg", { orgId });
				const closeDb = id =>
					Promise.all(ORG_DB.map(name => ctx.call(`${name}.chiudiOrg`, { orgId: id })));
				await this.repo.trashOrg(orgId, { cestino: this.settings.cestino, closeDb });
				// Iscrizioni e inviti si tolgono solo a cartella spostata: se lo
				// spostamento fallisce restano tutti. Nel frattempo l'organizzazione
				// risponde già 404. Da qui è nel cestino: un intoppo si annota, e
				// risposta e annuncio restano quelli di un'eliminazione riuscita.
				for (const action of ["accesso.togliOrg", "tasks.dimenticaOrg"]) {
					await ctx
						.call(action, { orgId })
						.catch(error =>
							this.logger.error(
								`Organizzazione ${orgId} nel cestino, ma ${action} non riuscito: ${error.message}`
							)
						);
				}
				this.changed(orgId);
				return { id: orgId };
			});
		},

		/** Missione, obiettivi e pausa. */
		async azienda(ctx) {
			const { orgId } = ctx.params;
			return this.repo.getAzienda(orgId, { agents: await this.repo.listAgents(orgId) });
		},

		saveAzienda(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				await this.inObiettivi(async () => {
					const { obiettivi } = await this.repo.readAzienda(orgId);
					const rows = await ctx.call(
						"db-agents.find",
						{ query: { orgId } },
						orgMeta(orgId)
					);
					const { errors, value } = checkAzienda(ctx.params, obiettivi, {
						agenti: rows.map(row => row.nome),
						usati: await this.repo.obiettiviUsati(orgId)
					});
					if (errors.length) throw new WorkflowError(400, errors.join("\n"));
					await this.repo.saveAzienda(orgId, {
						...value,
						obiettivi: value.obiettivi.map(obiettivoSalvato)
					});
				});
				this.changed(orgId);
				return this.repo.getAzienda(orgId, { agents: await this.repo.listAgents(orgId) });
			});
		},

		/**
		 * Per il flusso dei task: il punto dell'obiettivo `id` è partito
		 * all'istante `at`. Cambia solo il suo ultimo tentativo, in fila con gli
		 * altri salvataggi degli obiettivi (che non lo perdono). Non ha una rotta.
		 */
		segnaTentativo(ctx) {
			const { orgId, id, at } = ctx.params;
			return this.inObiettivi(async () => {
				await this.repo.setUltimoTentativo(orgId, id, at);
				this.changed(orgId);
				return { id, ultimoTentativo: at };
			});
		},

		/**
		 * Un agente eliminato esce dagli obiettivi: tolto dai destinatari (se
		 * restano vuoti, l'obiettivo va in pausa) e dal posto di responsabile.
		 */
		dropAgente(ctx) {
			return this.inTurn(async () => {
				const { orgId, nome } = ctx.params;
				await this.inObiettivi(async () => {
					const { missione, obiettivi } = await this.repo.readAzienda(orgId);
					await this.saveObiettivi(
						orgId,
						missione,
						obiettivi,
						senzaAgente(nome, obiettivi)
					);
				});
				return { nome };
			});
		},

		/**
		 * Un agente rinominato: il nome nuovo prende il posto del vecchio in tutto
		 * il database dell'organizzazione (db-agents.rinomina), obiettivi compresi.
		 * Sta nelle code dei salvataggi degli obiettivi: un salvataggio insieme alla
		 * rinomina legge il nome vecchio e lo riscrive sopra a quello nuovo, o legge
		 * già il nuovo. Gli obiettivi non stanno in memoria, si leggono a ogni
		 * salvataggio. Risponde con gli id dei task toccati. Non ha una rotta.
		 */
		rinominaAgente(ctx) {
			return this.inTurn(async () => {
				const { orgId, vecchio, nuovo } = ctx.params;
				const { tasks } = await this.inObiettivi(() =>
					ctx.call("db-agents.rinomina", { orgId, vecchio, nuovo }, orgMeta(orgId))
				);
				this.changed(orgId);
				return { tasks };
			});
		},

		/**
		 * Un agente riattivato riparte da ora: gli obiettivi settimanali di cui
		 * è responsabile non risultano in ritardo per il tempo che è stato fermo.
		 */
		rinfrescaIdoneita(ctx) {
			return this.inTurn(async () => {
				const { orgId, nome } = ctx.params;
				await this.inObiettivi(async () => {
					const { missione, obiettivi } = await this.repo.readAzienda(orgId);
					await this.saveObiettivi(
						orgId,
						missione,
						obiettivi,
						rinfrescaIdoneita(nome, obiettivi, new Date())
					);
				});
				return { nome };
			});
		},

		/** Che cosa cambierebbe salvando questi permessi; non salva nulla. */
		async diff(ctx) {
			const current = await this.repo.getOrg(ctx.params.orgId);
			const { errors, value } = checkPermissions(ctx.params, this.where());
			return { ...diffPermissions(current, value), errors };
		},

		plugins() {
			let plugins;
			try {
				plugins = listPlugins(this.pluginsFile());
			} catch {
				return [];
			}
			return plugins
				.map(({ id, dir }) => ({ id, skills: listSkills(dir) }))
				.sort((a, b) => a.id.localeCompare(b.id));
		}
	},

	methods: {
		pluginsFile() {
			return this.settings.pluginsFile ?? pluginsFileOf(this.settings.home);
		},

		where() {
			const { aiDir, repoRoot, home, dataDir } = this.settings;
			return { aiRoot: aiDir, repoRoot, home, dataDir };
		},

		permissionsOf(params) {
			const { errors, value } = checkPermissions(params, this.where());
			if (errors.length) throw new WorkflowError(400, errors.join("\n"));
			return value;
		},

		// Salva gli obiettivi cambiati da un agente che esce o rientra, e lo
		// annuncia: se non è cambiato nulla, niente da salvare né da annunciare.
		async saveObiettivi(orgId, missione, prima, dopo) {
			const salvati = dopo.map(obiettivoSalvato);
			if (JSON.stringify(prima.map(obiettivoSalvato)) === JSON.stringify(salvati)) return;
			await this.repo.saveAzienda(orgId, { missione, obiettivi: salvati });
			this.changed(orgId);
		},

		changed(id) {
			this.broker.emit("ai.org.changed", { id });
		},

		// Una scrittura alla volta: due creazioni con lo stesso nome non passano
		// entrambe il controllo.
		inTurn(fn) {
			const result = this.turn.then(fn);
			this.turn = result.catch(() => {});
			return result;
		},

		// Una lettura e scrittura degli obiettivi alla volta. Più stretta di
		// inTurn: segnaTentativo arriva dal turno del flusso dei task, e remove,
		// nel turno di orgs, aspetta quel flusso (tasks.fermaOrg). Qui dentro
		// niente chiama il flusso, così nessuno dei due resta ad aspettare l'altro.
		inObiettivi(fn) {
			const result = this.obiettiviTurn.then(fn);
			this.obiettiviTurn = result.catch(() => {});
			return result;
		}
	},

	created() {
		this.turn = Promise.resolve();
		this.obiettiviTurn = Promise.resolve();
		this.repo = createRepo({
			aiRoot: this.settings.aiRoot,
			call: (action, params, opts) => this.broker.call(action, params, opts),
			warn: message => this.logger.warn(message)
		});
	}
};
