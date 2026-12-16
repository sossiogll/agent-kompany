"use strict";

const os = require("node:os");

const { orgMeta } = require("../lib/db");
const fornitori = require("../lib/fornitori");
const codex = require("../lib/fornitori/codex");
const { AI_ROOT, DATA_DIR, ORGS_DIR, REPO_ROOT } = require("../lib/paths");
const { MODELS, checkModel } = require("../lib/models");
const {
	checkAgentPermissions,
	checkAgentPlugins,
	checkNonApplicati,
	credentialContext,
	folderContext,
	permessiOf
} = require("../lib/permissions");
const { checkRispondeA, decide, diretti, dopoRimozione } = require("../lib/organigramma");
const { pluginsFileOf } = require("../lib/policy");
const { createRepo } = require("../lib/repo");
const { notFound } = require("../lib/store");
const { WorkflowError } = require("../lib/workflow");

const NOME = /^[\p{L}\p{N}_-]{1,40}$/u;
// Chi dirige l'azienda: un agente con questo nome farebbe sembrare sue le
// proprie proposte (la bacheca e i prompt dicono «Alessandro»).
const NOME_RISERVATO = "alessandro";
// Un agente non ha il nome di una persona della sua organizzazione (iscritta o
// il proprietario): le decisioni nei prompt e nella bacheca portano quel nome.
const nomeDiPersona = nome => `Il nome ${nome} è di una persona dell'organizzazione`;
// La modalità sviluppo (copia del sito, ramo, 8093) c'è solo per Claude.
const SVILUPPO_SOLO_CLAUDE = "Lo sviluppo per ora è solo con Claude";
// Il modello di un dipendente GPT: l'id che Codex accetta con -m, scritto a
// mano se l'elenco non si legge. Mai qualcosa che cominci con «-».
const MODELLO_LIBERO = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

function text(value) {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * Lo stato di un agente, in quest'ordine: disattivato, in pausa con tutta
 * l'azienda, al lavoro su un giro, con giri in coda (non quelli fermi per i
 * piani da confermare), con task da confermare, libero.
 */
function describeAgent(agent, orgId, { tasks, queue, agents, spent = new Map(), pausa = false }) {
	const mine = job => job.orgId === orgId && job.agente === agent.nome;
	const running = queue.running.find(mine);
	let stato = "libero";
	if (!agent.attivo) stato = "disattivato";
	else if (pausa) stato = "in-pausa";
	else if (running) stato = "al-lavoro";
	// Un giro fermo per i piani da confermare non aspetta il turno: aspetta te.
	else if (queue.queued.some(job => mine(job) && !job.piani)) stato = "in-coda";
	else if (tasks.some(t => t.agente === agent.nome && t.fase === "da-confermare"))
		stato = "aspetta-te";

	return {
		nome: agent.nome,
		ruolo: agent.ruolo,
		plugins: agent.plugins,
		skill: agent.skill,
		fornitore: agent.fornitore,
		modello: agent.modello,
		sviluppo: agent.sviluppo,
		rispondeA: agent.rispondeA,
		avviaDaSe: agent.avviaDaSe,
		decide: decide(agent.nome, agents),
		sottoposti: diretti(agent.nome, agents)
			.map(a => a.nome)
			.sort((a, b) => a.localeCompare(b, "it", { sensitivity: "base" })),
		permessi: agent.permessi,
		attivo: agent.attivo,
		stato,
		spesoMese: spent.get(agent.nome) ?? 0,
		lavoro:
			stato === "al-lavoro"
				? {
						taskId: running.taskId,
						titolo: tasks.find(t => t.id === running.taskId)?.titolo ?? "",
						phase: running.phase,
						since: running.since
					}
				: null
	};
}

/**
 * Gli agenti di un'organizzazione con il loro stato, letto dalla coda dei task.
 * Si creano, cambiano e tolgono da qui; ogni cambiamento si annuncia con
 * `ai.agent.changed`.
 */
module.exports = {
	name: "agents",

	dependencies: ["istanze", "tasks", "accesso", "orgs"],

	settings: {
		// Le cartelle delle organizzazioni, nella cartella dati.
		aiRoot: ORGS_DIR,
		// Per le cartelle degli agenti: il repository e le cartelle che non si
		// danno a un agente (ai-company e la cartella dati).
		repoRoot: REPO_ROOT,
		aiDir: AI_ROOT,
		dataDir: DATA_DIR,
		// La porta della bacheca: il sito locale di un agente non può esserlo.
		port: Number(process.env.AI_COMPANY_PORT ?? 4700),
		home: os.homedir(),
		// Se manca: quello di Claude Code nella home.
		pluginsFile: null,
		// L'ambiente in cui si cercano i programmi delle AI (CLAUDE_BIN,
		// CODEX_BIN); null: quello del processo.
		env: null
	},

	actions: {
		// I modelli fra cui scegliere nel modulo.
		models() {
			return MODELS;
		},

		async list(ctx) {
			const { orgId } = ctx.params;
			const snapshot = await this.snapshot(ctx, orgId);
			return snapshot.agents.map(agent => describeAgent(agent, orgId, snapshot));
		},

		/**
		 * L'organigramma: la direzione (il proprietario e gli amministratori,
		 * per nome) e gli agenti con chi risponde a chi.
		 */
		async organigramma(ctx) {
			const { orgId } = ctx.params;
			const [{ iscritti }, snapshot] = await Promise.all([
				ctx.call("accesso.persone", { orgId }),
				this.snapshot(ctx, orgId)
			]);
			return {
				direzione: iscritti
					.filter(p => p.proprietario || p.ruolo === "amministratore")
					.map(p => p.nome)
					.sort((a, b) => a.localeCompare(b, "it", { sensitivity: "base" })),
				agenti: snapshot.agents.map(agent => describeAgent(agent, orgId, snapshot))
			};
		},

		async get(ctx) {
			const { orgId, nome } = ctx.params;
			const snapshot = await this.snapshot(ctx, orgId);
			const agent = snapshot.agents.find(a => a.nome === nome);
			if (!agent) throw notFound("Agente");
			// Le istruzioni solo nel dettaglio: servono al modulo di modifica.
			return {
				...describeAgent(agent, orgId, snapshot),
				istruzioni: agent.body,
				tasks: snapshot.tasks
					.filter(t => t.agente === agent.nome)
					.map(({ id, titolo, fase }) => ({ id, titolo, fase }))
			};
		},

		create(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				await this.repo.getOrg(orgId);
				const nome = typeof ctx.params.nome === "string" ? ctx.params.nome : "";
				if (!NOME.test(nome))
					throw new WorkflowError(
						400,
						"Nome non valido: solo lettere, cifre, - e _, al più 40"
					);
				if (nome.toLowerCase() === NOME_RISERVATO)
					throw new WorkflowError(400, "Il nome Alessandro è riservato");
				await this.checkPersonName(ctx, orgId, nome);
				const rows = await ctx.call("db-agents.find", { query: { orgId } }, orgMeta(orgId));
				if (rows.some(row => row.nome.toLowerCase() === nome.toLowerCase()))
					throw new WorkflowError(409, "Esiste già un agente con questo nome");
				const ai = await this.repo.getFornitori(orgId);
				await ctx.call(
					"db-agents.create",
					{
						orgId,
						nome,
						...this.fieldsOf(ctx.params, { nome }, rows, ai),
						createdAt: Date.now()
					},
					orgMeta(orgId)
				);
				this.changed(orgId, nome);
				ctx.meta.$statusCode = 201;
				return this.describe(ctx, orgId, nome);
			});
		},

		// Il nome non cambia qui: è quello dei tag @ nelle richieste e nei task, e
		// cambia solo con Rinomina (che controlla anche il nome delle persone).
		// Un agente di prima che si chiama come una persona si modifica e si
		// disattiva lo stesso.
		update(ctx) {
			return this.inTurn(async () => {
				const { orgId, nome } = ctx.params;
				await this.repo.getOrg(orgId);
				const row = await this.findRow(ctx, orgId, nome);
				const rows = await ctx.call("db-agents.find", { query: { orgId } }, orgMeta(orgId));
				const ai = await this.repo.getFornitori(orgId);
				const fields = this.fieldsOf(ctx.params, row, rows, ai);
				await ctx.call("db-agents.update", { id: row.id, ...fields }, orgMeta(orgId));
				// Riattivato: i suoi obiettivi settimanali ripartono da ora e i giri che
				// lo aspettavano ripartono. Prima gli obiettivi: un punto in ritardo per
				// il tempo che è stato fermo non passa nel frattempo.
				if (row.attivo === false && fields.attivo) {
					await ctx.call("orgs.rinfrescaIdoneita", { orgId, nome: row.nome });
					await ctx.call("tasks.resume", { orgId, agente: row.nome });
				}
				this.changed(orgId, row.nome);
				return this.describe(ctx, orgId, row.nome);
			});
		},

		/**
		 * Il nome di un dipendente cambia, con tutto quello che lo porta (task,
		 * obiettivi, diario, documenti, note: db-agents.rinomina). Le regole del
		 * nome sono quelle della creazione; non si rinomina chi ha un giro in corso
		 * o in coda (la coda tiene il nome): una guardia al meglio, come in remove,
		 * perché tasks.create non passa dalla coda di questo servizio. Cambiare
		 * solo le maiuscole è ammesso.
		 */
		rinomina(ctx) {
			return this.inTurn(async () => {
				const { orgId, nome } = ctx.params;
				await this.repo.getOrg(orgId);
				const row = await this.findRow(ctx, orgId, nome);
				const nuovo = typeof ctx.params.nuovo === "string" ? ctx.params.nuovo : "";
				if (!NOME.test(nuovo))
					throw new WorkflowError(
						400,
						"Nome non valido: solo lettere, cifre, - e _, al più 40"
					);
				if (nuovo === row.nome) throw new WorkflowError(400, "È già il suo nome");
				if (nuovo.toLowerCase() === NOME_RISERVATO)
					throw new WorkflowError(400, "Il nome Alessandro è riservato");
				await this.checkPersonName(ctx, orgId, nuovo);
				// Un agente di prima della regola può avere il nome di una persona:
				// le colonne con quel nome non si sanno dividere fra i due.
				if (await this.isPersonName(ctx, orgId, row.nome))
					throw new WorkflowError(
						409,
						`${row.nome} è anche il nome di una persona dell'organizzazione: rinominalo a mano`
					);
				const rows = await ctx.call("db-agents.find", { query: { orgId } }, orgMeta(orgId));
				if (rows.some(r => r.id !== row.id && r.nome.toLowerCase() === nuovo.toLowerCase()))
					throw new WorkflowError(409, "Esiste già un agente con questo nome");
				const sta = `${row.nome} sta lavorando: rinominalo quando ha finito il giro`;
				if (await this.hasWork(ctx, orgId, row.nome)) throw new WorkflowError(409, sta);
				// Di nuovo subito prima: un task messo in coda dopo il primo controllo
				// terrebbe il nome vecchio.
				if (await this.hasWork(ctx, orgId, row.nome)) throw new WorkflowError(409, sta);
				const { tasks } = await ctx.call("orgs.rinominaAgente", {
					orgId,
					vecchio: row.nome,
					nuovo
				});
				// I giri che aspettavano il dipendente ripartono sotto il nome nuovo.
				await ctx.call("tasks.resume", { orgId, agente: nuovo });
				this.changed(orgId, row.nome);
				this.changed(orgId, nuovo);
				for (const id of tasks) this.broker.emit("ai.task.changed", { orgId, id });
				// L'autore dei documenti è cambiato: indice.md, che gli agenti leggono,
				// si riscrive e l'archivio lo annuncia.
				await ctx.call("documenti.riscriviIndice", { orgId });
				this.broker.emit("ai.cervello.changed", { orgId });
				return this.describe(ctx, orgId, nuovo);
			});
		},

		remove(ctx) {
			return this.inTurn(async () => {
				const { orgId, nome } = ctx.params;
				await this.repo.getOrg(orgId);
				const row = await this.findRow(ctx, orgId, nome);
				if (await this.hasWork(ctx, orgId, row.nome))
					throw new WorkflowError(409, "L'agente ha task in corso o in coda");
				const rows = await ctx.call("db-agents.find", { query: { orgId } }, orgMeta(orgId));
				// Chi rispondeva a lui passa al suo capo (o alla direzione).
				const sale = dopoRimozione(row.nome, this.gerarchia(rows));
				await ctx.call("db-agents.remove", { id: row.id }, orgMeta(orgId));
				this.changed(orgId, row.nome);
				for (const { nome: sottoposto, rispondeA } of sale) {
					const other = rows.find(r => r.nome === sottoposto);
					await ctx.call("db-agents.update", { id: other.id, rispondeA }, orgMeta(orgId));
					this.changed(orgId, other.nome);
				}
				// Via anche dagli obiettivi: destinatario e responsabile.
				await ctx.call("orgs.dropAgente", { orgId, nome: row.nome });
				return { nome: row.nome };
			});
		}
	},

	methods: {
		// 400 se una persona dell'organizzazione (il proprietario compreso) si
		// chiama così, senza distinzione di maiuscole.
		async checkPersonName(ctx, orgId, nome) {
			if (await this.isPersonName(ctx, orgId, nome))
				throw new WorkflowError(400, nomeDiPersona(nome));
		},

		async isPersonName(ctx, orgId, nome) {
			const { iscritti } = await ctx.call("accesso.persone", { orgId });
			const wanted = nome.toLowerCase();
			return iscritti.some(persona => persona.nome.toLowerCase() === wanted);
		},

		async findRow(ctx, orgId, nome) {
			const [row] = await ctx.call(
				"db-agents.find",
				{ query: { orgId, nome } },
				orgMeta(orgId)
			);
			if (!row) throw notFound("Agente");
			return row;
		},

		async describe(ctx, orgId, nome) {
			const snapshot = await this.snapshot(ctx, orgId);
			return describeAgent(
				snapshot.agents.find(a => a.nome === nome),
				orgId,
				snapshot
			);
		},

		// Gli agenti come li legge l'organigramma (lib/organigramma).
		gerarchia(rows) {
			return rows.map(r => ({
				nome: r.nome,
				rispondeA: r.rispondeA ?? "",
				avviaDaSe: r.avviaDaSe === true,
				attivo: r.attivo !== false
			}));
		},

		// I campi che si possono scrivere; quelli assenti restano come sono. Plugin
		// e skill si controllano insieme quando ne arriva uno, e sempre alla
		// creazione: finiscono in --plugin-dir e nel prompt di sistema. Anche i
		// permessi: alla creazione partono tutti spenti, poi ogni voce che arriva
		// cambia solo sé stessa. `rows` sono gli agenti dell'organizzazione, per
		// «Risponde a»; `ai` le AI usabili dall'organizzazione (lib/fornitori).
		// L'AI dell'agente (`fornitore`) si controlla quando cambia: fra quelle
		// usabili e con il programma sul Mac. Un dipendente GPT non ha plugin né
		// skill (quelli che arrivano si ignorano), né lo sviluppo, né i permessi
		// che il recinto di Codex non applica; il suo modello è libero ma c'è.
		fieldsOf(params, row, rows, ai) {
			const prima = row.fornitore || "claude";
			const fornitore = this.fornitoreOf(params, row, ai);
			const cambiaAi = fornitore !== prima;
			const perClaude = fornitore === "claude";
			let plugins = row.plugins ?? [];
			let skill = row.skill ?? [];
			if (
				perClaude &&
				(row.id === undefined ||
					cambiaAi ||
					params.plugins !== undefined ||
					params.skill !== undefined)
			) {
				const { home, pluginsFile } = this.settings;
				const { errors, value } = checkAgentPlugins(
					{
						plugins: params.plugins === undefined ? plugins : params.plugins,
						skill: params.skill === undefined ? skill : params.skill
					},
					{ home, pluginsFile: pluginsFile ?? pluginsFileOf(home) }
				);
				if (errors.length) throw new WorkflowError(400, errors.join("\n"));
				({ plugins, skill } = value);
			}
			// Il modello è di un fornitore: cambiando AI quello di prima non vale più.
			const modelloDiPrima = cambiaAi ? "" : (row.modello ?? "");
			const scelto = params.modello === undefined ? modelloDiPrima : params.modello;
			const modello = perClaude
				? params.modello === undefined
					? modelloDiPrima
					: checkModel(params.modello)
				: this.modelloLibero(scelto);
			if (modello === null)
				throw new WorkflowError(400, `Modello non valido: ${String(params.modello)}`);
			// Solo un booleano: un'altra cosa è un errore, non uno «spento».
			if (params.sviluppo !== undefined && typeof params.sviluppo !== "boolean")
				throw new WorkflowError(400, "Sviluppo non valido");
			const sviluppo =
				params.sviluppo === undefined ? row.sviluppo === true : params.sviluppo;
			if (!perClaude && sviluppo) throw new WorkflowError(400, SVILUPPO_SOLO_CLAUDE);
			// Solo un booleano, come lo sviluppo.
			if (params.avviaDaSe !== undefined && typeof params.avviaDaSe !== "boolean")
				throw new WorkflowError(400, "Avvio senza approvazione non valido");
			let rispondeA = row.rispondeA ?? "";
			if (params.rispondeA !== undefined) {
				// Alla creazione l'agente non è ancora fra gli altri: lo si aggiunge,
				// per riconoscere chi risponde a sé stesso.
				const agents = this.gerarchia(rows);
				if (row.id === undefined) agents.push({ nome: row.nome, rispondeA: "" });
				const { errors, value } = checkRispondeA(row.nome, params.rispondeA, agents);
				if (errors.length) throw new WorkflowError(400, errors.join("\n"));
				rispondeA = value;
			}
			let permessi = row.id === undefined ? undefined : permessiOf(row.permessi);
			if (row.id === undefined || params.permessi !== undefined) {
				// Alla creazione un agente senza permessi li ha tutti spenti.
				const input = params.permessi === undefined ? {} : params.permessi;
				const { errors, value } = checkAgentPermissions(input, {
					current: permessi,
					cartelle: folderContext({
						repoRoot: this.settings.repoRoot,
						aiRoot: this.settings.aiDir,
						dataDir: this.settings.dataDir
					}),
					portaBacheca: this.settings.port,
					credenziali: credentialContext(this.settings.home)
				});
				if (errors.length) throw new WorkflowError(400, errors.join("\n"));
				permessi = value;
			}
			// I permessi che il recinto di Codex non applica non si accendono per
			// un dipendente GPT: né nel modulo, né passando da Claude a GPT.
			if (!perClaude && (row.id === undefined || cambiaAi || params.permessi !== undefined)) {
				const errors = checkNonApplicati(
					permessiOf(permessi),
					this.nonApplicati(fornitore),
					fornitori.nome(fornitore)
				);
				if (errors.length) throw new WorkflowError(400, errors.join("\n"));
			}
			return {
				ruolo:
					params.ruolo === undefined
						? (row.ruolo ?? "")
						: text(params.ruolo).replace(/\s+/g, " "),
				istruzioni:
					params.istruzioni === undefined
						? (row.istruzioni ?? "")
						: text(params.istruzioni),
				plugins,
				skill,
				fornitore,
				modello,
				sviluppo,
				rispondeA,
				avviaDaSe:
					params.avviaDaSe === undefined ? row.avviaDaSe === true : params.avviaDaSe,
				permessi,
				attivo: params.attivo === undefined ? row.attivo !== false : params.attivo === true
			};
		},

		// L'AI scelta: quella di prima se non arriva. Una nuova (anche alla
		// creazione, se detta) dev'essere usabile dall'organizzazione e avere
		// il suo programma su questo Mac.
		fornitoreOf(params, row, ai) {
			const prima = row.fornitore || "claude";
			if (params.fornitore === undefined) return prima;
			const id = params.fornitore;
			if (typeof id !== "string" || !fornitori.ELENCO.includes(id))
				throw new WorkflowError(400, `AI non valida: ${String(id)}`);
			if (id === prima && row.id !== undefined) return id;
			const nome = fornitori.nome(id);
			if (!fornitori.usabile(ai, id))
				throw new WorkflowError(
					400,
					`${nome} non è attivo per questa organizzazione: attivalo in Impostazioni → AI collegate`
				);
			const adattatore = fornitori.get(id);
			if (!adattatore.trova(this.settings.env ?? process.env))
				throw new WorkflowError(
					400,
					`${adattatore.programma} non trovato: installalo o indica il percorso del programma nelle impostazioni dell'app (${adattatore.variabile})`
				);
			return id;
		},

		// Il modello di un dipendente GPT: non vuoto, senza spazi né «-» davanti.
		modelloLibero(value) {
			const modello = typeof value === "string" ? value.trim() : value;
			if (modello === "" || modello === undefined || modello === null)
				throw new WorkflowError(400, "Scegli il modello per GPT");
			if (typeof modello !== "string" || !MODELLO_LIBERO.test(modello)) return null;
			return modello;
		},

		// I permessi che il recinto del fornitore non applica: per Codex quelli
		// dell'esito della sua verifica (o quelli di base, se non si legge).
		nonApplicati(fornitore) {
			if (fornitore !== codex.id) return [];
			return codex.recintoCodex(this.settings.dataDir, null).permessiNonApplicati;
		},

		// Al lavoro o in coda, anche in attesa di essere riattivato.
		async hasWork(ctx, orgId, nome) {
			const { running, queued } = await ctx.call("tasks.queueState");
			const mine = job =>
				job.orgId === orgId && job.agente.toLowerCase() === nome.toLowerCase();
			if (running.some(mine) || queued.some(mine)) return true;
			const tasks = await ctx.call(
				"db-tasks.find",
				{ query: { orgId, agente: nome } },
				orgMeta(orgId)
			);
			return tasks.some(task => task.inCoda && !task.errore);
		},

		// `settings.now` serve ai test, per fissare il mese.
		now() {
			return this.settings.now ? this.settings.now() : Date.now();
		},

		changed(orgId, nome) {
			this.broker.emit("ai.agent.changed", { orgId, nome });
		},

		// Una scrittura alla volta: due agenti con lo stesso nome non passano
		// entrambi il controllo.
		inTurn(fn) {
			const result = this.turn.then(fn);
			this.turn = result.catch(() => {});
			return result;
		},

		// tasks.list controlla anche che l'organizzazione esista.
		async snapshot(ctx, orgId) {
			const tasks = await ctx.call("tasks.list", { orgId });
			const agents = await this.repo.listAgents(orgId);
			const queue = await ctx.call("tasks.queueState");
			const spent = await this.repo.monthlySpend(orgId, this.now());
			const pausa = await this.repo.isPaused(orgId);
			return { agents, tasks, queue, spent, pausa };
		}
	},

	created() {
		this.turn = Promise.resolve();
		this.repo = createRepo({
			aiRoot: this.settings.aiRoot,
			call: (action, params, opts) => this.broker.call(action, params, opts),
			warn: message => this.logger.warn(message)
		});
	}
};
