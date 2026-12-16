"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const fornitori = require("../lib/fornitori");
const codex = require("../lib/fornitori/codex");
const { modelliVerifica } = require("../lib/fornitori/codex-verifica");
const { agentNode } = require("../lib/runner");
const { PERMESSI } = require("../lib/accesso");
const { DATA_DIR, ORGS_DIR } = require("../lib/paths");
const { createRepo } = require("../lib/repo");
const { WorkflowError } = require("../lib/workflow");

// Lo script della verifica dal vivo del recinto di Codex (Task 1).
const SCRIPT = path.join(__dirname, "..", "scripts", "verifica-recinto-codex.mjs");
const VERIFICA_IN_CORSO = "C'è già una verifica del recinto in corso: aspetta che finisca";
// Una verifica completa dura minuti (giri veri): oltre questo si ferma.
const VERIFICA_MAX = 60 * 60 * 1000;
// Le sole variabili che lo script riceve, più CODEX_BIN: mai CODEX_HOME, così
// usa la casa Codex di ai-company nella cartella dati.
const ENV_VERIFICA = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG"];
// Le ultime righe dell'uscita dello script, per il messaggio di una verifica
// che non si è conclusa.
const CODA_MAX = 2000;
// Lo script gira con node: nell'app per Mac process.execPath è il binario di
// Electron, che senza ELECTRON_RUN_AS_NODE non fa da node (come per gli agenti,
// runner.agentNode).
const SENZA_NODE =
	"La verifica del recinto ha bisogno di node, e il programma non gira con node: indica il percorso di node con AI_COMPANY_NODE (l'app per Mac lo cerca nel PATH di login)";

// Il file dell'esito, com'è: esito e data non passano da recintoCodex.
function leggiEsito(dataDir) {
	try {
		const dati = JSON.parse(
			fs.readFileSync(path.join(dataDir, "fornitori", "codex-recinto.json"), "utf8")
		);
		return dati && typeof dati === "object" && !Array.isArray(dati) ? dati : null;
	} catch {
		return null;
	}
}

const testo = value => (typeof value === "string" ? value : null);

/**
 * Le AI collegate (Impostazioni → AI collegate): per ogni fornitore il suo
 * programma (dove sta, versione, accesso, modelli) e se i dipendenti
 * dell'organizzazione lo possono usare. I programmi li indica l'app per Mac
 * (CLAUDE_BIN, CODEX_BIN): qui si mostrano soltanto. Per Codex anche l'esito
 * della verifica del suo recinto, che il proprietario può rifare da qui:
 * consuma la quota ChatGPT, la bacheca chiede prima conferma.
 */
module.exports = {
	name: "fornitori",

	dependencies: ["istanze", "db-organizzazioni", "db-orgs"],

	settings: {
		aiRoot: ORGS_DIR,
		// La cartella dati: la casa Codex e l'esito della verifica.
		dataDir: DATA_DIR,
		// L'ambiente da cui si cercano i programmi; null: quello del processo.
		env: null,
		script: SCRIPT
	},

	actions: {
		/**
		 * [{ id, nome, programma, variabile, installato, versione, accesso,
		 * dettaglio, modelli, usabile, recinto? }]: `programma` è il percorso
		 * trovato (null se non c'è), `recinto` solo per Codex.
		 */
		async list(ctx) {
			const impostazioni = await this.repo.getFornitori(ctx.params.orgId);
			return Promise.all(fornitori.ELENCO.map(id => this.descrivi(id, impostazioni)));
		},

		/** Un fornitore usabile o no dai dipendenti dell'organizzazione. */
		update(ctx) {
			return this.inTurn(async () => {
				const { orgId, id, usabile } = ctx.params;
				if (!fornitori.ELENCO.includes(id)) throw new WorkflowError(404, "AI non trovata");
				if (typeof usabile !== "boolean")
					throw new WorkflowError(400, "Scegli se l'AI è usabile: sì o no");
				const impostazioni = await this.repo.setFornitore(orgId, id, usabile);
				this.broker.emit("ai.fornitori.changed", { orgId });
				return { id, nome: fornitori.nome(id), usabile: impostazioni[id].usabile };
			});
		},

		/**
		 * La verifica del recinto di Codex, per intero e con i giri veri (mai il
		 * riuso dei giri registrati): solo il proprietario, una alla volta. La
		 * risposta arriva subito (202); a verifica finita l'evento
		 * `ai.fornitori.changed` con il suo esito.
		 */
		verificaRecinto(ctx) {
			if (ctx.meta.utente?.proprietario !== true) throw new WorkflowError(403, PERMESSI);
			if (this.inCorso) throw new WorkflowError(409, VERIFICA_IN_CORSO);
			const env = this.env();
			const bin = codex.trova(env);
			if (!bin)
				throw new WorkflowError(
					400,
					`${codex.programma} non trovato: installalo o indica il percorso del programma nelle impostazioni dell'app (${codex.variabile})`
				);
			let node;
			try {
				node = agentNode(env.AI_COMPANY_NODE || process.execPath, SENZA_NODE);
			} catch (error) {
				throw new WorkflowError(400, error.message);
			}
			const { dataDir, script } = this.settings;
			const args = [
				script,
				"--giri-veri",
				"--scrivi-esito",
				dataDir,
				// Il registro dei giri nella cartella dati: la cartella del
				// programma può essere in sola lettura (l'app per Mac).
				"--registro",
				path.join(dataDir, "fornitori", "codex-giri-veri.json")
			];
			const ambiente = Object.fromEntries(
				ENV_VERIFICA.filter(key => env[key] !== undefined).map(key => [key, env[key]])
			);
			ambiente.CODEX_BIN = bin;
			const prima = leggiEsito(dataDir);
			this.inCorso = Promise.resolve()
				.then(async () => {
					// I modelli dei giri veri dall'elenco dell'account: quelli fissati
					// dalla verifica se ci sono, altrimenti il predefinito di Codex. Un
					// modello sparito lascerebbe la verifica incompleta.
					const elenco = await codex.modelli(bin, { dataDir, predefinito: true });
					// Spento mentre leggeva l'elenco: lo script non parte più.
					if (this.fermato) return { codice: null, uscita: "Il programma si è fermato" };
					const { modello, modelloRipresa } = modelliVerifica(elenco);
					args.push("--modello", modello, "--modello-ripresa", modelloRipresa);
					return this.eseguiVerifica({ node, args, env: ambiente });
				})
				.then(
					fine => this.verificaFinita(prima, fine),
					error =>
						this.verificaFinita(prima, {
							codice: null,
							uscita: String(error.message ?? error)
						})
				)
				.catch(error =>
					this.logger.error(`Verifica del recinto: ${error.message ?? error}`)
				)
				.finally(() => {
					this.inCorso = null;
				});
			ctx.meta.$statusCode = 202;
			return { avviata: true };
		}
	},

	methods: {
		env() {
			return this.settings.env ?? process.env;
		},

		async descrivi(id, impostazioni) {
			const adattatore = fornitori.get(id);
			const { dataDir } = this.settings;
			const bin = adattatore.trova(this.env());
			const stato = await adattatore.controlla(bin, { dataDir });
			const modelli = stato.installato ? await adattatore.modelli(bin, { dataDir }) : [];
			return {
				id,
				nome: adattatore.nome,
				programma: bin,
				variabile: adattatore.variabile,
				installato: stato.installato,
				versione: stato.versione,
				accesso: stato.accesso,
				dettaglio: stato.dettaglio,
				modelli,
				usabile: impostazioni[id].usabile,
				...(id === codex.id && { recinto: this.recinto(stato.versione) })
			};
		},

		/**
		 * L'esito della verifica del recinto di Codex: `esito` («passata», «non
		 * passata», null se non c'è), versione e data della verifica; `ok` se
		 * vale per il Codex installato (un giro GPT parte solo allora), `motivo`
		 * se no; i permessi che il recinto non applica; se una verifica è in
		 * corso e com'è finita l'ultima lanciata da qui.
		 */
		recinto(versioneInstallata) {
			const { dataDir } = this.settings;
			const dati = leggiEsito(dataDir);
			const stato = codex.recintoCodex(dataDir, versioneInstallata);
			return {
				esito: testo(dati?.esito),
				versione: testo(dati?.versione),
				data: testo(dati?.data),
				ok: stato.ok,
				motivo: stato.motivo,
				permessiNonApplicati: stato.permessiNonApplicati,
				inCorso: Boolean(this.inCorso),
				ultima: this.ultima
			};
		},

		/**
		 * Lancia lo script e risolve con { codice, uscita } (le ultime righe di
		 * stdout e stderr) a processo chiuso. Le prove lo sostituiscono: lo
		 * script vero fa giri veri con la quota ChatGPT.
		 */
		eseguiVerifica({ node, args, env }) {
			return new Promise(resolve => {
				let uscita = "";
				const aggiungi = pezzo => {
					uscita = (uscita + pezzo).slice(-CODA_MAX);
				};
				// In un gruppo suo: fermandolo si fermano anche i Codex che lancia.
				const figlio = spawn(node, args, {
					env,
					detached: true,
					stdio: ["ignore", "pipe", "pipe"]
				});
				this.figlio = figlio;
				const timer = setTimeout(() => this.ferma("SIGKILL"), VERIFICA_MAX);
				figlio.stdout.setEncoding("utf8");
				figlio.stderr.setEncoding("utf8");
				figlio.stdout.on("data", aggiungi);
				figlio.stderr.on("data", aggiungi);
				figlio.on("error", error => aggiungi(`\n${error.message}`));
				figlio.on("close", codice => {
					clearTimeout(timer);
					this.figlio = null;
					resolve({ codice, uscita });
				});
			});
		},

		// Com'è andata: l'esito scritto dallo script, se l'ha scritto in questo
		// giro; altrimenti la verifica non si è conclusa (accesso mancante, una
		// prova saltata, un errore) e l'esito di prima resta.
		verificaFinita(prima, { codice, uscita }) {
			const dopo = leggiEsito(this.settings.dataDir);
			const scritto = dopo && JSON.stringify(dopo) !== JSON.stringify(prima);
			const righe = String(uscita ?? "")
				.trim()
				.split("\n")
				.slice(-3)
				.join(" ")
				.trim();
			this.ultima = scritto
				? {
						esito: testo(dopo.esito),
						versione: testo(dopo.versione),
						data: testo(dopo.data),
						messaggio: ""
					}
				: {
						esito: "non conclusa",
						versione: null,
						data: new Date().toISOString(),
						messaggio: `La verifica non si è conclusa${codice === null ? "" : ` (uscita ${codice})`}${righe ? `: ${righe}` : ""}`
					};
			this.logger.info(
				`Verifica del recinto di Codex: ${this.ultima.esito}${this.ultima.messaggio ? ` — ${this.ultima.messaggio}` : ""}`
			);
			this.broker.emit("ai.fornitori.changed", { verifica: this.ultima });
		},

		// La verifica in corso e i programmi che ha lanciato.
		ferma(segnale) {
			const pid = this.figlio?.pid;
			if (!pid) return;
			try {
				process.kill(-pid, segnale);
			} catch {
				// Già chiuso.
			}
		},

		// Una scrittura alla volta: due cambi insieme non si perdono a vicenda.
		inTurn(fn) {
			const result = this.turn.then(fn);
			this.turn = result.catch(() => {});
			return result;
		}
	},

	created() {
		this.turn = Promise.resolve();
		this.inCorso = null;
		this.figlio = null;
		this.fermato = false;
		this.ultima = null;
		this.repo = createRepo({
			aiRoot: this.settings.aiRoot,
			call: (action, params, opts) => this.broker.call(action, params, opts),
			warn: message => this.logger.warn(message)
		});
	},

	async stopped() {
		// Allo spegnimento la verifica si ferma: niente esito scritto a metà
		// (lo script lo scrive solo alla fine).
		this.fermato = true;
		this.ferma("SIGTERM");
		await this.inCorso?.catch(() => {});
	}
};
