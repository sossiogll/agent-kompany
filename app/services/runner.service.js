"use strict";

const fs = require("node:fs");

const fornitori = require("../lib/fornitori");
const { ORGS_DIR, REPO_ROOT } = require("../lib/paths");
const { removeStaleCopies } = require("../lib/plugin-copies");
const {
	createExecutor,
	releaseOrg,
	releaseTask,
	stopAll,
	stopOrg,
	stopTask
} = require("../lib/runner");

const NESSUNA_AI =
	"Nessuna AI trovata su questo Mac: installa Claude Code o Codex, o indica il percorso del programma nelle impostazioni dell'app (CLAUDE_BIN, CODEX_BIN). I dipendenti non partono finché non ce n'è una.";

/**
 * Lancia il programma dell'AI dell'agente (`claude -p` o `codex exec`) per un
 * task, con le regole del recinto della sua fase. I programmi: CLAUDE_BIN e
 * CODEX_BIN (li imposta l'app per Mac), poi i percorsi noti, poi il PATH. Il
 * servizio parte anche con uno solo, o nessuno: lo dice nel log, e i giri
 * degli agenti senza programma si fermano con il loro messaggio.
 * Un'esecuzione può durare decine di minuti: chi chiama deve togliere il
 * requestTimeout ({ timeout: 0 }). Mentre l'agente lavora, ogni suo passo esce
 * come evento `ai.activity` del giro `runId`. `home` serve ai test: lì si
 * cercano i plugin installati. Le copie dei plugin di ogni giro si tolgono a
 * fine giro; quelle rimaste da uno spegnimento brusco, all'avvio.
 */
module.exports = {
	name: "runner",

	settings: {
		// Le cartelle delle organizzazioni, con i task, nella cartella dati.
		aiRoot: ORGS_DIR,
		repoRoot: REPO_ROOT,
		bin: process.env.CLAUDE_BIN,
		// L'ambiente in cui si cercano i programmi; null: quello del processo.
		env: null
	},

	methods: {
		/**
		 * Le AI di cui c'è il programma su questo Mac (id dei fornitori): un
		 * percorso indicato che non è un programma non conta.
		 */
		programmi() {
			const env = this.settings.env ?? process.env;
			const eseguibile = file => {
				try {
					fs.accessSync(file, fs.constants.X_OK);
					return fs.statSync(file).isFile();
				} catch {
					return false;
				}
			};
			return fornitori.ELENCO.filter(id => {
				const bin = (id === "claude" && this.settings.bin) || fornitori.get(id).trova(env);
				return Boolean(bin) && eseguibile(bin);
			});
		}
	},

	actions: {
		execute(ctx) {
			return this.executor(ctx.params);
		},

		// Per il servizio dei task, alla pausa dell'azienda: ferma i giri di
		// quell'organizzazione e aspetta che siano chiusi. Non ha una rotta.
		async stopOrg(ctx) {
			await stopOrg(ctx.params.orgId);
			return true;
		},

		// Per il servizio dei task, alla ripresa dell'azienda: i giri di
		// quell'organizzazione tornano a partire. Non ha una rotta.
		releaseOrg(ctx) {
			releaseOrg(ctx.params.orgId);
			return true;
		},

		// Per il servizio dei task, a «Ferma» sul task: chiude il suo giro e
		// aspetta. Non ha una rotta.
		async stopTask(ctx) {
			await stopTask(ctx.params.orgId, ctx.params.taskId);
			return true;
		},

		// A giro fermato chiuso: il task torna a poter partire. Non ha una rotta.
		releaseTask(ctx) {
			releaseTask(ctx.params.orgId, ctx.params.taskId);
			return true;
		}
	},

	created() {
		const { aiRoot, repoRoot, bin, home, env } = this.settings;
		this.executor = createExecutor({
			aiRoot,
			repoRoot,
			...(bin ? { bin } : {}),
			...(home ? { home } : {}),
			...(env ? { env } : {}),
			emit: (name, payload) => this.broker.emit(name, payload)
		});
	},

	started() {
		const { aiRoot, repoRoot, home } = this.settings;
		removeStaleCopies({ aiRoot, repoRoot, ...(home ? { home } : {}) });
		const trovati = this.programmi();
		if (trovati.length === 0) this.logger.warn(NESSUNA_AI);
		else this.logger.info(`AI su questo Mac: ${trovati.map(fornitori.nome).join(", ")}`);
	},

	stopped() {
		return stopAll();
	}
};
