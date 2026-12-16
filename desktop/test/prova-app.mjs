// Prova dell'app vera, con Electron e playwright-core (_electron) di ../app.
// Tutto in cartelle temporanee: cartella dati del server, userData dell'app,
// chiave dell'API, un repository per app con un database di prima esca (vedi
// repoFinto), copie dei plugin, un `claude` finto e una shell di login finta.
// Mai la 4700, mai la cartella dati vera, mai il database di prima vero.
//
//   1. la finestra apre la pagina del server locale (200, titolo dell'app);
//   2. chiusa la finestra il processo resta vivo; una seconda istanza esce
//      senza un secondo server e la prima rimostra la finestra;
//   5. «Esci» con dei giri finti in corso chiede conferma; con «Annulla»
//      resta tutto acceso, con «Esci» il server si spegne in ordine e l'app esce;
//   3. con la cartella dati di un server.js già acceso la finestra mostra lui;
//      bloccata da un programma senza porta, la pagina d'errore mostra il
//      motivo (senza segreti) e i pulsanti;
//   4. con modo "server" verso quel server.js la finestra mostra lui e
//      nessun server locale parte;
//   e «Riprova» nella pagina d'errore, spento il server che bloccava, apre il
//   server locale; poi «Il server non risponde», claude e codex assenti, il solo codex,
//   SIGTERM con la domanda di «Esci» aperta, redirect e iframe verso un altro sito.
// Barra dei menu e impostazioni (Task 3): «Accedi» senza sessione, il login
// (dall'API, nella finestra) e le organizzazioni con «Ferma»/«Riprendi» sul
// server vero; con un server finto il titolo, le notifiche e il clic, la pausa
// con l'Origin, il 401 senza richieste a ripetizione, il server giù; la
// finestra delle impostazioni (http://example.com rifiutato, un indirizzo
// valido salvato); il primo avvio. I giri in corso per «Esci» arrivano da
// GET /api/riepilogo: la prova sostituisce la risposta nel processo principale.
//
// Con AI_COMPANY_APP (l'eseguibile dell'app impacchettata, per esempio
// dist/mac-arm64/ai-company.app/Contents/MacOS/ai-company) gira solo la prova
// del pacchetto (provaPacchetto): primo avvio, server delle risorse dell'app,
// «Crea il proprietario», nessun errore di moduli nativi.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const DESKTOP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(DESKTOP, "..", "app");
const SERVER = path.join(APP, "server.js");
const ELECTRON = require("electron");
const { _electron } = require(path.join(APP, "node_modules", "playwright-core"));
// L'app impacchettata da provare al posto di `electron .`, se c'è.
const PACCHETTO = process.env.AI_COMPANY_APP ? path.resolve(process.env.AI_COMPANY_APP) : null;
// Contents/Resources dell'app impacchettata: server/ e web/dist.
const RISORSE = PACCHETTO && path.join(path.dirname(PACCHETTO), "..", "Resources");

const ATTESA = 20 * 1000;
const TITOLO = /<title>([^<]*)<\/title>/.exec(
	fs.readFileSync(path.join(RISORSE ?? path.join(APP, ".."), "web", "dist", "index.html"), "utf8")
)[1];
const IN_ASCOLTO = /in ascolto su http:\/\/127\.0\.0\.1:(\d+)/;
const MESSAGGIO_GIRI = "Ci sono 2 giri in corso: uscendo si interrompono e potrai riprovarli. Esci lo stesso?";

const radice = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-prova-app-"));
const copie = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-prova-copie-"));
const processi = new Set();
const app = new Set();
let fallite = 0;
let numero = 0;

const pausa = ms => new Promise(resolve => setTimeout(resolve, ms));
const senzaSegreti = testo => String(testo).replace(/(chiave|codice)=[^\s&"'<>]+/gi, "$1=…");

function cartella(...parti) {
	const dir = path.join(radice, ...parti);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

// Il `claude` finto: un eseguibile che non fa nulla. Il server non lo lancia.
const bin = cartella("bin");
const claude = path.join(bin, "claude");
fs.writeFileSync(claude, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
// Accanto, `node`: un collegamento al node che fa girare la prova, come
// /opt/homebrew/bin/node. L'app lo passa al server col percorso vero.
fs.symlinkSync(process.execPath, path.join(bin, "node"));
const NODE_VERO = fs.realpathSync(process.execPath);
// Una cartella con il solo claude, per la shell di login senza node.
const binSenzaNode = cartella("bin-senza-node");
fs.symlinkSync(claude, path.join(binSenzaNode, "claude"));
// Una cartella con codex (finto anche lui, il server non lo lancia) e node,
// senza claude: l'app parte anche con la sola AI GPT.
const binSoloCodex = cartella("bin-solo-codex");
const codex = path.join(binSoloCodex, "codex");
fs.writeFileSync(codex, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
fs.symlinkSync(process.execPath, path.join(binSoloCodex, "node"));
const MESSAGGIO_PROGRAMMI =
	"ai-company non trova né claude né codex: installane almeno uno (https://docs.claude.com/claude-code, https://developers.openai.com/codex) o indica dove si trova nelle impostazioni";
const MESSAGGIO_NODE =
	"Non trovo node nel PATH di login: lo sviluppatore e il browser degli agenti non funzioneranno. Installa Node (https://nodejs.org) e riavvia l'app";

// Le shell di login finte (SHELL): scrivono un PATH fisso, con o senza la
// cartella del claude finto. Così la prova non legge la shell vera dell'utente.
function shellFinta(nome, cartelle) {
	const file = path.join(cartella("shell"), nome);
	fs.writeFileSync(file, `#!/bin/sh\nprintf %s '${cartelle}'\n`, { mode: 0o755 });
	return file;
}
const SHELL_CON_CLAUDE = shellFinta("con-claude", `${bin}:/usr/bin:/bin`);
const SHELL_SENZA_CLAUDE = shellFinta("senza-claude", "/usr/bin:/bin");
// Con claude e senza node; una riga vuota in fondo, come certi .zshrc.
const SHELL_SENZA_NODE = shellFinta("senza-node", `${binSenzaNode}:/usr/bin:/bin\n`);
// Con codex e node, senza claude.
const SHELL_SOLO_CODEX = shellFinta("solo-codex", `${binSoloCodex}:/usr/bin:/bin`);

// L'ambiente usa e getta, come test/helpers/setup.js del server.
const envBase = (() => {
	const env = { ...process.env };
	// Ereditato se la prova parte da un terminale dentro un'app Electron: con
	// lui Electron farebbe da node e l'app non partirebbe.
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.AI_COMPANY_PORT;
	delete env.AI_COMPANY_REPO;
	delete env.CLAUDE_BIN;
	delete env.CODEX_BIN;
	const finta = cartella("ai-company");
	cartella("ai-company", "data");
	return {
		...env,
		AI_COMPANY_PROVA: "1",
		// La barra interroga il riepilogo ogni 300 ms invece che ogni 20 s.
		AI_COMPANY_PROVA_INTERVALLO: "300",
		SHELL: SHELL_CON_CLAUDE,
		AI_COMPANY_KEY_FILE: path.join(cartella("chiave"), "chiave"),
		AI_COMPANY_ROOT: finta,
		AI_COMPANY_DB: path.join(finta, "data", "ai-company.sqlite"),
		AI_COMPANY_SITO_AGENTE: "finto",
		AI_COMPANY_PLUGIN_COPIES: path.join(copie, "copie-plugin")
	};
})();

// L'app non passa mai al server AI_COMPANY_DB e AI_COMPANY_ROOT, né ereditati
// né dal repository: il server di sviluppo usa il suo database di prima
// predefinito, data/ai-company.sqlite di questa copia di ai-company. Se ci
// fosse, con una cartella dati vuota il passaggio lo prenderebbe e lo
// rinominerebbe .migrato: per questo la prova di sviluppo non parte se c'è
// (richiediSenzaDbVero). I dati veri sono già passati alla cartella dati.
const DB_VERO = path.join(APP, "..", "data", "ai-company.sqlite");
const dbVeroPrima = fs.existsSync(DB_VERO);
// I log veri dell'app (~/Library/Logs/ai-company-app): la prova non li tocca,
// non crea nemmeno la cartella. Solo esistenza e data di modifica, mai letti.
const LOG_VERI = path.join(os.homedir(), "Library", "Logs", "ai-company-app");
const LOG_VERO = path.join(LOG_VERI, "server.log");
const modificaLog = () =>
	[LOG_VERI, LOG_VERO].map(file => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null).join(" ");
const logVeroPrima = modificaLog();
let repository = 0;

function richiediSenzaDbVero() {
	if (fs.existsSync(DB_VERO))
		throw new Error(`C'è ${DB_VERO}: un server della prova lo migrerebbe. Spostalo prima di lanciare la prova.`);
}

// Dove il desktop di prima cercava il database di prima: <repository>/ai-company/data.
const dbEscaDi = repo => path.join(repo, "ai-company", "data", "ai-company.sqlite");

// Un repository temporaneo per app, con un database di prima «esca» dove lo
// cercava il desktop di prima: la prova 1 controlla che nessuno lo tocchi.
function repoFinto() {
	repository += 1;
	const repo = cartella(`repo-${repository}`);
	cartella(`repo-${repository}`, "ai-company", "data");
	fs.writeFileSync(dbEscaDi(repo), "");
	return repo;
}

// → il repository impostato
function scriviImpostazioni(appData, campi) {
	fs.mkdirSync(appData, { recursive: true });
	const impostazioni = {
		modo: "locale",
		indirizzo: "",
		repository: repoFinto(),
		avvioAlLogin: false,
		claude,
		...campi
	};
	fs.writeFileSync(path.join(appData, "impostazioni.json"), JSON.stringify(impostazioni));
	return impostazioni.repository;
}

async function aspetta(condizione, descrizione, ms = ATTESA) {
	const fine = Date.now() + ms;
	for (;;) {
		let valore;
		try {
			valore = await condizione();
		} catch {
			valore = false;
		}
		if (valore) return valore;
		if (Date.now() > fine) throw new Error(`Tempo scaduto (${ms / 1000} s): ${descrizione}`);
		await pausa(100);
	}
}

async function controllo(descrizione, corpo) {
	numero += 1;
	try {
		await corpo();
		console.log(`ok ${numero} - ${descrizione}`);
	} catch (errore) {
		fallite += 1;
		console.log(`not ok ${numero} - ${descrizione}`);
		console.log(senzaSegreti(errore.stack || errore));
		throw errore;
	}
}

function uscitaDi(figlio) {
	if (figlio.exitCode !== null || figlio.signalCode !== null) return Promise.resolve(figlio.exitCode);
	return new Promise(resolve => figlio.once("exit", codice => resolve(codice)));
}

async function conTempo(promessa, ms, descrizione) {
	let timer;
	try {
		return await Promise.race([
			promessa,
			new Promise((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`Tempo scaduto (${ms / 1000} s): ${descrizione}`)), ms);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

// Un server.js a sé, come `npm start` ma su una porta scelta dal sistema.
async function serverEsterno(dati) {
	const figlio = spawn(process.execPath, [SERVER], {
		env: {
			...envBase,
			AI_COMPANY_PORT: "0",
			AI_COMPANY_DATA: dati,
			AI_COMPANY_REPO: "",
			AI_COMPANY_CODICE_AVVIO: crypto.randomBytes(16).toString("hex")
		},
		stdio: ["ignore", "pipe", "pipe"]
	});
	processi.add(figlio);
	figlio.on("exit", () => processi.delete(figlio));
	let log = "";
	figlio.stdout.on("data", pezzo => (log += pezzo));
	figlio.stderr.on("data", pezzo => (log += pezzo));
	const porta = await aspetta(() => IN_ASCOLTO.exec(log)?.[1], "il server.js esterno ascolta");
	return { figlio, base: `http://127.0.0.1:${porta}` };
}

async function lancia({ dati, appData, env = {} }) {
	const elettrone = await _electron.launch({
		executablePath: PACCHETTO ?? ELECTRON,
		args: PACCHETTO ? [] : [DESKTOP],
		// I log dell'app (server.log) nella sua cartella temporanea, mai in ~/Library/Logs.
		env: { ...envBase, AI_COMPANY_DATA: dati, AI_COMPANY_APP_DATA: appData, AI_COMPANY_LOGS: path.join(appData, "logs"), ...env },
		timeout: ATTESA
	});
	app.add(elettrone);
	const figlio = elettrone.process();
	processi.add(figlio);
	figlio.on("exit", () => processi.delete(figlio));
	elettrone.log = "";
	figlio.stdout?.on("data", pezzo => (elettrone.log += pezzo));
	figlio.stderr?.on("data", pezzo => (elettrone.log += pezzo));
	return elettrone;
}

const statoDi = elettrone => elettrone.evaluate(() => globalThis.aiCompanyProva.stato());

// Le risposte del dialogo di conferma, al posto di quello vero. `giri`: il
// riepilogo che il server «dice» (GET /api/riepilogo, letto dal processo
// principale con session.defaultSession.fetch) ha tanti giri in corso.
async function finto(elettrone, { giri, risposta }) {
	if (giri !== undefined) await riepilogoFinto(elettrone, { orgs: [{ ...ORG_FINTA, alLavoro: giri }] });
	await elettrone.evaluate(
		({ BrowserWindow, dialog, shell }, { risposta }) => {
			const prova = globalThis.aiCompanyProva;
			prova.risposta = risposta;
			prova.domande ??= [];
			prova.genitori ??= [];
			prova.aperti ??= [];
			prova.esterni ??= [];
			dialog.showMessageBox = (...argomenti) => {
				prova.domande.push(argomenti.at(-1).message);
				// La finestra del foglio: sul Mac un dialogo senza finestra ferma il processo principale.
				const genitore = argomenti.length > 1 && argomenti[0] instanceof BrowserWindow ? argomenti[0] : null;
				prova.genitori.push(
					genitore && { visibile: genitore.isVisible(), titolo: genitore.getTitle(), url: genitore.webContents.getURL() }
				);
				// "mai": un dialogo lasciato aperto
				if (prova.risposta === "mai") return new Promise(() => {});
				return Promise.resolve({ response: prova.risposta });
			};
			shell.openExternal = async url => {
				prova.esterni.push(url);
			};
			shell.openPath = async file => {
				prova.aperti.push(file);
				return "";
			};
		},
		{ risposta }
	);
}

const ORG_FINTA = { id: "finta", nome: "Finta", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [] };

// La risposta di GET /api/riepilogo, al posto di quella del server: solo per
// quella rotta, il resto passa.
async function riepilogoFinto(elettrone, corpo) {
	await elettrone.evaluate(({ session }, corpo) => {
		const sessione = session.defaultSession;
		const prova = globalThis.aiCompanyProva;
		prova.fetchVero ??= sessione.fetch.bind(sessione);
		sessione.fetch = (url, opzioni) =>
			String(url).endsWith("/api/riepilogo")
				? Promise.resolve(new Response(JSON.stringify(corpo), { status: 200, headers: { "Content-Type": "application/json" } }))
				: prova.fetchVero(url, opzioni);
	}, corpo);
}

const barraDi = elettrone => elettrone.evaluate(() => globalThis.aiCompanyProva.barra());

// Il clic su una voce del menu della barra (il Menu vero di Electron).
const voce = (elettrone, etichetta) =>
	elettrone.evaluate((_electron, etichetta) => globalThis.aiCompanyProva.premi(etichetta), etichetta);

async function aspettaVoci(elettrone, voci, descrizione) {
	try {
		return await aspetta(async () => {
			const barra = await barraDi(elettrone);
			return JSON.stringify(barra.voci) === JSON.stringify(voci) && barra;
		}, descrizione);
	} catch (errore) {
		errore.message += ` (voci: ${JSON.stringify((await barraDi(elettrone)).voci)})`;
		throw errore;
	}
}

// Le notifiche del Mac, registrate invece che mostrate.
async function registraNotifiche(elettrone) {
	await elettrone.evaluate(({ Notification }) => {
		const prova = globalThis.aiCompanyProva;
		prova.notifiche = [];
		Notification.prototype.show = function () {
			prova.notifiche.push(this);
		};
	});
}

const notificheDi = elettrone =>
	elettrone.evaluate(() =>
		globalThis.aiCompanyProva.notifiche.map(n => ({ title: n.title, subtitle: n.subtitle }))
	);

async function finestraImpostazioni(elettrone) {
	return aspetta(
		() => elettrone.windows().find(pagina => pagina.url().includes("impostazioni.html")),
		"la finestra delle impostazioni"
	);
}

const leggiImpostazioni = appData => JSON.parse(fs.readFileSync(path.join(appData, "impostazioni.json"), "utf8"));

const domandeDi = elettrone => elettrone.evaluate(() => globalThis.aiCompanyProva.domande ?? []);

async function esci(elettrone) {
	await elettrone.evaluate(({ app }) => {
		setTimeout(() => app.quit(), 0);
	});
}

async function risponde(base) {
	try {
		const risposta = await fetch(base, { signal: AbortSignal.timeout(3000) });
		return risposta.status;
	} catch {
		return null;
	}
}

// Il clic su un pulsante della pagina d'errore. La navigazione che parte la
// ferma il processo principale (will-navigate): Playwright la crede ancora in
// corso, e page.click o waitForSelector aspetterebbero per sempre la sua fine.
// Il clic si fa dalla pagina, già controllata e caricata.
async function premi(pagina, selettore) {
	try {
		await pagina.evaluate(selettore => document.querySelector(selettore).click(), selettore);
	} catch (errore) {
		// «Riprova» può cambiare pagina prima che evaluate risponda.
		if (!/context was destroyed|navigat/i.test(errore.message)) throw errore;
	}
}

async function navigazione(pagina) {
	return pagina.evaluate(() => performance.getEntriesByType("navigation")[0]?.responseStatus);
}

const pidDi = dati => {
	try {
		return Number.parseInt(fs.readFileSync(path.join(dati, "in-uso.pid"), "utf8"), 10);
	} catch {
		return null;
	}
};

// Il node che il server ha ricevuto (AI_COMPANY_NODE): il node vero, eseguibile.
async function controllaNode(elettrone) {
	const stato = await statoDi(elettrone);
	assert.equal(stato.node, NODE_VERO);
	fs.accessSync(stato.node, fs.constants.X_OK);
	assert.match(execFileSync(stato.node, ["--version"], { encoding: "utf8" }), /^v\d+\./);
	assert.deepEqual(stato.avvisi, []);
}

// Il log del server su disco: c'è, ha «in ascolto», e nessun segreto.
function controllaLog(appData) {
	const testo = fs.readFileSync(path.join(appData, "logs", "server.log"), "utf8");
	assert.match(testo, IN_ASCOLTO);
	assert.match(testo, /avvio del server/);
	assert.doesNotMatch(testo, /(chiave|codice)=[0-9a-f]/i);
	assert.doesNotMatch(testo, /\u001b\[/);
}

async function prove() {
	// 1, 2, 5: il server di questo Mac
	const dati1 = path.join(radice, "dati-1");
	const appData1 = path.join(radice, "app-1");
	// claude non impostato: lo si trova nel PATH della shell di login (finta)
	const repo1 = scriviImpostazioni(appData1, { claude: "" });
	const a = await lancia({ dati: dati1, appData: appData1 });
	const paginaA = await a.firstWindow({ timeout: ATTESA });
	let baseA;

	await controllo("la finestra apre la pagina del server locale", async () => {
		await aspetta(() => paginaA.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		await paginaA.waitForLoadState("load", { timeout: ATTESA });
		baseA = new URL(paginaA.url()).origin;
		// «/», oppure «Crea il proprietario» col codice quando il server avrà
		// GET /api/accesso/stato (lavoro in corso sul server)
		const { pathname, search } = new URL(paginaA.url());
		assert.ok(
			pathname === "/" || (pathname === "/crea-proprietario" && /^\?codice=[0-9a-f]{32}$/.test(search)),
			paginaA.url().replace(/codice=.*/, "codice=…")
		);
		// Il database di prima non arriva dal repository: l'esca è intatta.
		assert.equal(fs.existsSync(dbEscaDi(repo1)), true);
		assert.equal(fs.existsSync(`${dbEscaDi(repo1)}.migrato`), false);
		const stato = await statoDi(a);
		assert.equal(baseA, `http://127.0.0.1:${stato.porta}`);
		assert.notEqual(stato.porta, 4700);
		assert.equal(await navigazione(paginaA), 200);
		assert.equal(await paginaA.title(), TITOLO);
		assert.equal(stato.visibile, true);
		assert.equal(pidDi(dati1), stato.pid);
	});

	await controllo("il server riceve AI_COMPANY_NODE, il node del PATH di login, e il suo log va su disco", async () => {
		await controllaNode(a);
		await aspetta(() => IN_ASCOLTO.test(fs.readFileSync(path.join(appData1, "logs", "server.log"), "utf8")), "il log su disco");
		controllaLog(appData1);
	});

	await controllo("senza sessione la barra mostra «Accedi», «Apri ai-company» ed «Esci»", async () => {
		const barra = await aspettaVoci(a, ["Accedi", "Apri ai-company", "Esci"], "le voci senza sessione");
		assert.equal(barra.titolo, "");
		assert.equal(barra.sospeso, true);
	});

	await controllo("dopo il login la barra ha il titolo atteso e le organizzazioni", async () => {
		const { pathname, searchParams } = new URL(paginaA.url());
		assert.equal(pathname, "/crea-proprietario", "il server locale chiede il proprietario");
		// Il login dall'API, dentro la finestra: il cookie resta nella sua sessione.
		const esiti = await paginaA.evaluate(async codice => {
			const invia = async (url, corpo) => {
				const risposta = await fetch(url, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(corpo)
				});
				return risposta.status;
			};
			return [
				await invia("/api/accesso/proprietario", {
					codice,
					nome: "Prova",
					email: "prova@esempio.it",
					password: "una-password-lunga-123"
				}),
				await invia("/api/orgs", { name: "Bottega" })
			];
		}, searchParams.get("codice"));
		assert.deepEqual(esiti, [201, 201]);
		// Una pagina nuova nella finestra: la barra torna a interrogare.
		await paginaA.reload();
		const barra = await aspettaVoci(
			a,
			["Bottega: 0 al lavoro, 0 per te", "Ferma Bottega", "Apri ai-company", "Impostazioni dell'app…", "Esci"],
			"le voci dopo il login"
		);
		// zero e zero: solo l'icona
		assert.equal(barra.titolo, "");
		assert.equal(barra.sospeso, false);
	});

	await controllo("«Ferma» e «Riprendi» dalla barra mettono e tolgono la pausa sul server", async () => {
		await voce(a, "Ferma Bottega");
		await aspettaVoci(
			a,
			["Bottega: 0 al lavoro, 0 per te", "Riprendi Bottega", "Apri ai-company", "Impostazioni dell'app…", "Esci"],
			"la pausa"
		);
		const pausa = await paginaA.evaluate(async () => (await (await fetch("/api/riepilogo")).json()).orgs[0].pausa);
		assert.equal(pausa, true);
		await voce(a, "Riprendi Bottega");
		await aspettaVoci(
			a,
			["Bottega: 0 al lavoro, 0 per te", "Ferma Bottega", "Apri ai-company", "Impostazioni dell'app…", "Esci"],
			"la ripresa"
		);
	});

	await controllo("la pagina che muore: la pagina d'errore con «Riprova», che la riapre senza spegnere il server", async () => {
		const prima = await statoDi(a);
		// Dal processo principale: la Page di Playwright della pagina morta non risponde più.
		const nellaFinestra = codice =>
			a.evaluate(async ({ BrowserWindow }, codice) => {
				const contenuti = BrowserWindow.getAllWindows()[0].webContents;
				try {
					return { url: contenuti.getURL(), valore: await contenuti.executeJavaScript(codice) };
				} catch (errore) {
					return { url: contenuti.getURL(), errore: errore.message };
				}
			}, codice);
		await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
		let visto = null;
		const letto = await aspetta(async () => {
			visto = await nellaFinestra('document.getElementById("messaggio")?.textContent ?? ""');
			const { url = "", valore } = visto;
			return url.includes("errore.html") && /^La pagina di ai-company si è chiusa all'improvviso \(/.test(valore ?? "") && valore;
		}, "la pagina d'errore col messaggio").catch(errore => {
			errore.message += ` (visto: ${senzaSegreti(JSON.stringify(visto))})\nlog: ${senzaSegreti(a.log.slice(-3000))}`;
			throw errore;
		});
		assert.ok(letto);
		const { valore: pulsante } = await nellaFinestra('document.getElementById("riprova")?.textContent ?? ""');
		assert.equal(pulsante, "Riprova");
		await nellaFinestra('document.getElementById("riprova").click(), true');
		await aspetta(async () => (await nellaFinestra("location.origin")).url.startsWith(baseA), "di nuovo la pagina del server");
		const dopo = await statoDi(a);
		// Lo stesso server: i giri in corso non si interrompono.
		assert.equal(dopo.pid, prima.pid);
		assert.equal(dopo.porta, prima.porta);
		assert.equal(dopo.visibile, true);
	});

	await controllo("chiusa la finestra l'app e il server restano accesi", async () => {
		await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
		await aspetta(async () => !(await statoDi(a)).visibile, "la finestra si nasconde");
		assert.equal(await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
		assert.equal(a.process().exitCode, null);
		assert.equal(await risponde(baseA), 200);
	});

	await controllo("una seconda istanza esce senza un secondo server e mostra la prima", async () => {
		const prima = await statoDi(a);
		const seconda = spawn(ELECTRON, [DESKTOP], {
			env: { ...envBase, AI_COMPANY_DATA: dati1, AI_COMPANY_APP_DATA: appData1, AI_COMPANY_LOGS: path.join(appData1, "logs") },
			stdio: ["ignore", "pipe", "pipe"]
		});
		processi.add(seconda);
		let log = "";
		seconda.stdout.on("data", pezzo => (log += pezzo));
		seconda.stderr.on("data", pezzo => (log += pezzo));
		const codice = await conTempo(uscitaDi(seconda), ATTESA, "la seconda istanza esce");
		processi.delete(seconda);
		assert.equal(codice, 0, senzaSegreti(log));
		assert.doesNotMatch(log, /in ascolto|non parte/);
		const dopo = await aspetta(async () => {
			const stato = await statoDi(a);
			return stato.secondeIstanze === 1 && stato.visibile && stato;
		}, "la prima istanza mostra la finestra");
		assert.equal(dopo.pid, prima.pid);
		assert.equal(dopo.porta, prima.porta);
		assert.equal(pidDi(dati1), prima.pid);
	});

	await controllo("«Esci» con giri in corso chiede conferma; «Annulla» lascia tutto acceso", async () => {
		await finto(a, { giri: 2, risposta: 1 });
		await esci(a);
		await aspetta(async () => (await domandeDi(a)).length === 1, "la domanda di conferma");
		assert.deepEqual(await domandeDi(a), [MESSAGGIO_GIRI]);
		// un foglio della finestra di ai-company, resa visibile
		const [genitore] = await a.evaluate(() => globalThis.aiCompanyProva.genitori);
		assert.equal(genitore?.visibile, true);
		assert.ok(genitore.url.startsWith(baseA), genitore.url);
		await pausa(1000);
		assert.equal(a.process().exitCode, null);
		assert.equal(await risponde(baseA), 200);
		assert.notEqual((await statoDi(a)).porta, null);
	});

	await controllo("«Esci» confermato: il server si spegne in ordine e poi esce l'app", async () => {
		await finto(a, { giri: 2, risposta: 0 });
		const finita = uscitaDi(a.process());
		await esci(a);
		const codice = await conTempo(finita, ATTESA, "l'app esce");
		app.delete(a);
		assert.equal(codice, 0, senzaSegreti(a.log));
		// in-uso.pid lo toglie solo lo spegnimento ordinato del server
		assert.equal(fs.existsSync(path.join(dati1, "in-uso.pid")), false);
		assert.equal(await risponde(baseA), null);
	});

	// 3, 4: un server.js già acceso su un'altra cartella dati
	const datiX = path.join(radice, "dati-x");
	const esterno = await serverEsterno(datiX);

	const appData5 = path.join(radice, "app-5");
	scriviImpostazioni(appData5, {});
	const g = await lancia({ dati: datiX, appData: appData5 });
	const paginaG = await g.firstWindow({ timeout: ATTESA });

	await controllo("cartella dati di un server.js acceso: la finestra mostra lui e nessun server parte", async () => {
		await aspetta(() => paginaG.url().startsWith(`${esterno.base}/`), "la finestra apre il server già acceso");
		await paginaG.waitForLoadState("load", { timeout: ATTESA });
		assert.equal(await paginaG.title(), TITOLO);
		const stato = await statoDi(g);
		assert.equal(stato.porta, null);
		assert.equal(stato.base, esterno.base);
		assert.equal(pidDi(datiX), esterno.figlio.pid);
		await finto(g, { risposta: 1 });
		const finita = uscitaDi(g.process());
		await esci(g);
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
		app.delete(g);
		// il server già acceso non si spegne con l'app
		assert.equal(await risponde(esterno.base), 200);
		assert.equal(pidDi(datiX), esterno.figlio.pid);
	});

	// Un blocco senza porta (un programma vivo che non è un server raggiungibile):
	// la pagina d'errore.
	const datiY = path.join(radice, "dati-y");
	fs.mkdirSync(datiY, { recursive: true });
	const bloccante = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { stdio: "ignore" });
	processi.add(bloccante);
	bloccante.on("exit", () => processi.delete(bloccante));
	fs.writeFileSync(path.join(datiY, "in-uso.pid"), String(bloccante.pid));

	const appData3 = path.join(radice, "app-3");
	scriviImpostazioni(appData3, {});
	const b = await lancia({ dati: datiY, appData: appData3 });
	const paginaB = await b.firstWindow({ timeout: ATTESA });

	await controllo("cartella dati bloccata: la pagina d'errore mostra il motivo", async () => {
		await aspetta(() => paginaB.url().startsWith("file:") && paginaB.url().includes("errore.html"), "la pagina d'errore");
		await paginaB.waitForLoadState("load", { timeout: ATTESA });
		await aspetta(async () => /già usata/.test(await paginaB.textContent("#messaggio")), "il messaggio del blocco");
		const messaggio = await paginaB.textContent("#messaggio");
		assert.match(messaggio, /in-uso\.pid/);
		assert.match(messaggio, new RegExp(`già usata dal programma ${bloccante.pid}`));
		const log = await paginaB.textContent("#log");
		assert.match(log, /ai-company non parte/);
		assert.equal(await paginaB.isVisible("#sezione-log"), true);
		const testo = await paginaB.textContent("body");
		assert.doesNotMatch(testo, /(chiave|codice)=(?!…)/);
		assert.equal(await paginaB.textContent("#riprova"), "Riprova");
		assert.equal(await paginaB.textContent("#impostazioni"), "Impostazioni dell'app…");
		assert.equal(
			await paginaB.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content"),
			"default-src 'self'"
		);
		const stato = await statoDi(b);
		assert.equal(stato.porta, null);
		assert.equal(stato.visibile, true);
		assert.equal(pidDi(datiY), bloccante.pid);
	});

	await controllo("«Impostazioni dell'app…» apre la finestra delle impostazioni", async () => {
		await finto(b, { risposta: 1 });
		await premi(paginaB, "#impostazioni");
		const impostazioni = await finestraImpostazioni(b);
		await impostazioni.waitForLoadState("load", { timeout: ATTESA });
		await aspetta(async () => (await impostazioni.inputValue("#claude")) === claude, "i valori letti");
		assert.equal(await b.evaluate(() => globalThis.aiCompanyProva.aperti.length), 0);
		assert.ok(paginaB.url().includes("errore.html"));
		// niente suggerimento: il repository c'è
		assert.equal(await impostazioni.isVisible("#suggerimento"), false);
		await impostazioni.close();
		// e la barra, senza server, ha le voci fisse
		await aspettaVoci(b, ["Apri ai-company", "Impostazioni dell'app…", "Esci"], "le voci senza server");
	});

	const appData4 = path.join(radice, "app-4");
	const dati4 = path.join(radice, "dati-4");
	scriviImpostazioni(appData4, { modo: "server", indirizzo: esterno.base });
	const c = await lancia({ dati: dati4, appData: appData4 });
	const paginaC = await c.firstWindow({ timeout: ATTESA });

	await controllo("modo \"server\": la finestra mostra quel server e nessun server parte", async () => {
		await aspetta(() => paginaC.url().startsWith(`${esterno.base}/`), "la finestra apre il server esterno");
		await paginaC.waitForLoadState("load", { timeout: ATTESA });
		assert.equal(await navigazione(paginaC), 200);
		assert.equal(await paginaC.title(), TITOLO);
		const stato = await statoDi(c);
		assert.equal(stato.porta, null);
		assert.equal(stato.base, esterno.base);
		assert.equal(fs.existsSync(dati4), false);
		await finto(c, { risposta: 1 });
		const finita = uscitaDi(c.process());
		await esci(c);
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
		app.delete(c);
		// un server remoto non si spegne e non si chiede nulla
		assert.equal(await risponde(esterno.base), 200);
	});

	await controllo("«Riprova» dopo lo spegnimento del server che bloccava apre il server locale", async () => {
		esterno.figlio.kill("SIGTERM");
		assert.equal(await conTempo(uscitaDi(esterno.figlio), ATTESA, "il server esterno si spegne"), 0);
		bloccante.kill("SIGTERM");
		await conTempo(uscitaDi(bloccante), ATTESA, "il programma che bloccava si ferma");
		await premi(paginaB, "#riprova");
		await aspetta(() => paginaB.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		await paginaB.waitForLoadState("load", { timeout: ATTESA });
		assert.equal(await paginaB.title(), TITOLO);
		const stato = await statoDi(b);
		assert.equal(new URL(paginaB.url()).origin, `http://127.0.0.1:${stato.porta}`);
		assert.equal(pidDi(datiY), stato.pid);
		// Senza sessione GET /api/riepilogo dà 401 e i giri valgono 0: si esce
		// senza domande. Il dialogo finto risponde «Annulla»: se avesse chiesto,
		// l'app non uscirebbe.
		const finita = uscitaDi(b.process());
		await esci(b);
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
		app.delete(b);
		assert.equal(fs.existsSync(path.join(datiY, "in-uso.pid")), false);
	});

	// Gli altri motivi della pagina d'errore (Review Focus 1)
	async function paginaErrore({ dati, appData, env }) {
		const elettrone = await lancia({ dati, appData, env });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url().includes("errore.html"), "la pagina d'errore");
		await pagina.waitForLoadState("load", { timeout: ATTESA });
		await aspetta(async () => (await pagina.textContent("#messaggio")) !== "Qualcosa non va.", "il messaggio");
		return { elettrone, pagina };
	}

	async function chiudi(elettrone) {
		const finita = uscitaDi(elettrone.process());
		await esci(elettrone);
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
		app.delete(elettrone);
	}

	await controllo("modo \"server\" con il server spento: «Il server non risponde»", async () => {
		const appData = path.join(radice, "app-5");
		scriviImpostazioni(appData, { modo: "server", indirizzo: esterno.base });
		const { elettrone, pagina } = await paginaErrore({ dati: path.join(radice, "dati-5"), appData });
		assert.equal(await pagina.textContent("#messaggio"), `Il server non risponde: ${esterno.base}`);
		assert.equal(await pagina.isVisible("#sezione-log"), false);
		assert.equal((await statoDi(elettrone)).visibile, true);
		await chiudi(elettrone);
	});

	await controllo("senza claude né codex: la pagina dice come installarli e il server non parte", async () => {
		const appData = path.join(radice, "app-6");
		const dati = path.join(radice, "dati-6");
		scriviImpostazioni(appData, { claude: "" });
		const { elettrone, pagina } = await paginaErrore({ dati, appData, env: { SHELL: SHELL_SENZA_CLAUDE } });
		assert.equal(await pagina.textContent("#messaggio"), MESSAGGIO_PROGRAMMI);
		assert.equal((await statoDi(elettrone)).porta, null);
		assert.equal(fs.existsSync(dati), false);
		await chiudi(elettrone);
	});

	await controllo("con il solo codex (senza claude) il server parte, con CODEX_BIN", async () => {
		const appData = path.join(radice, "app-13");
		const dati = path.join(radice, "dati-13");
		scriviImpostazioni(appData, { claude: "" });
		const elettrone = await lancia({ dati, appData, env: { SHELL: SHELL_SOLO_CODEX } });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		const stato = await statoDi(elettrone);
		assert.equal(stato.codex, codex);
		assert.deepEqual(stato.avvisi, []);
		assert.equal(pidDi(dati), stato.pid);
		await chiudi(elettrone);
	});

	await controllo("senza node nel PATH di login il server parte lo stesso, con l'avviso", async () => {
		const appData = path.join(radice, "app-12");
		const dati = path.join(radice, "dati-12");
		scriviImpostazioni(appData, { claude: "" });
		const elettrone = await lancia({ dati, appData, env: { SHELL: SHELL_SENZA_NODE } });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		const stato = await aspetta(async () => {
			const letto = await statoDi(elettrone);
			return letto.avvisi.length > 0 && letto;
		}, "l'avviso di node");
		assert.deepEqual(stato.avvisi, [MESSAGGIO_NODE]);
		assert.equal(stato.node, null);
		assert.equal(pidDi(dati), stato.pid);
		await chiudi(elettrone);
	});

	await controllo("SIGTERM con la domanda di «Esci» aperta: il server si spegne in ordine e l'app esce", async () => {
		const appData = path.join(radice, "app-7");
		const dati = path.join(radice, "dati-7");
		scriviImpostazioni(appData, {});
		const elettrone = await lancia({ dati, appData });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		const { porta, pid } = await statoDi(elettrone);
		assert.equal(pidDi(dati), pid);
		await finto(elettrone, { giri: 2, risposta: "mai" });
		await esci(elettrone);
		await aspetta(async () => (await domandeDi(elettrone)).length === 1, "la domanda di conferma");
		const finita = uscitaDi(elettrone.process());
		elettrone.process().kill("SIGTERM");
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0, senzaSegreti(elettrone.log));
		app.delete(elettrone);
		assert.equal(fs.existsSync(path.join(dati, "in-uso.pid")), false);
		assert.equal(await risponde(`http://127.0.0.1:${porta}/`), null);
	});

	await controllo("«Esci» dalla barra con la finestra nascosta e un giro in corso: un foglio vero, il processo principale risponde, un secondo «Esci» esce in ordine", async () => {
		const appData = path.join(radice, "app-11");
		const dati = path.join(radice, "dati-11");
		scriviImpostazioni(appData, {});
		const elettrone = await lancia({ dati, appData });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url().startsWith("http://127.0.0.1:"), "la finestra apre il server locale");
		const { porta, pid } = await statoDi(elettrone);
		assert.equal(pidDi(dati), pid);
		await elettrone.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
		await aspetta(async () => !(await statoDi(elettrone)).visibile, "la finestra si nasconde");
		await riepilogoFinto(elettrone, { orgs: [{ ...ORG_FINTA, alLavoro: 2 }] });
		// Il dialogo vero (un foglio sul Mac), solo osservato.
		await elettrone.evaluate(({ BrowserWindow, dialog }) => {
			const prova = globalThis.aiCompanyProva;
			prova.domande = [];
			prova.genitori = [];
			const vero = dialog.showMessageBox.bind(dialog);
			dialog.showMessageBox = (...argomenti) => {
				prova.domande.push(argomenti.at(-1).message);
				const genitore = argomenti.length > 1 && argomenti[0] instanceof BrowserWindow ? argomenti[0] : null;
				prova.genitori.push(genitore && { visibile: genitore.isVisible() });
				return vero(...argomenti);
			};
		});
		await voce(elettrone, "Esci");
		await aspetta(async () => (await domandeDi(elettrone)).length === 1, "la domanda di conferma");
		assert.deepEqual(await domandeDi(elettrone), [MESSAGGIO_GIRI]);
		assert.deepEqual(await elettrone.evaluate(() => globalThis.aiCompanyProva.genitori), [{ visibile: true }]);
		// Con il foglio aperto il processo principale risponde ancora.
		const barra = await conTempo(barraDi(elettrone), 3000, "la barra con la domanda aperta");
		assert.equal(barra.titolo, "2 al lavoro · 0 per te");
		assert.equal((await statoDi(elettrone)).visibile, true);
		// Un secondo «Esci» con la domanda aperta: spegnimento ordinato e uscita.
		const finita = uscitaDi(elettrone.process());
		await voce(elettrone, "Esci");
		assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0, senzaSegreti(elettrone.log));
		app.delete(elettrone);
		assert.equal(fs.existsSync(path.join(dati, "in-uso.pid")), false);
		assert.equal(await risponde(`http://127.0.0.1:${porta}/`), null);
	});

	await controllo("un redirect del server o un iframe verso un altro sito non si apre nella finestra", async () => {
		// Due server minimi: «altrove» conta le visite; «sito» ha /rimanda, un
		// redirect 302 verso altrove (stessa origine all'inizio, poi un'altra).
		let visiteAltrove = 0;
		const altrove = http.createServer((_richiesta, risposta) => {
			visiteAltrove += 1;
			risposta.end("altrove");
		});
		const sito = http.createServer((richiesta, risposta) => {
			if (richiesta.url === "/rimanda") {
				risposta.writeHead(302, { Location: `${baseDi(altrove)}/preso` });
				return risposta.end();
			}
			risposta.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			risposta.end("<!doctype html><title>sito finto</title><p>ciao</p>");
		});
		const baseDi = server => `http://127.0.0.1:${server.address().port}`;
		await Promise.all([altrove, sito].map(server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve))));
		try {
			const appData = path.join(radice, "app-8");
			scriviImpostazioni(appData, { modo: "server", indirizzo: baseDi(sito) });
			const elettrone = await lancia({ dati: path.join(radice, "dati-8"), appData });
			const pagina = await elettrone.firstWindow({ timeout: ATTESA });
			await aspetta(() => pagina.url() === `${baseDi(sito)}/`, "la finestra apre il sito finto");
			await pagina.waitForLoadState("load", { timeout: ATTESA });
			await finto(elettrone, { risposta: 1 });

			await pagina.evaluate(() => {
				location.href = "/rimanda";
			});
			const esterni = await aspetta(async () => {
				const elenco = await elettrone.evaluate(() => globalThis.aiCompanyProva.esterni);
				return elenco.length > 0 && elenco;
			}, "il redirect aperto nel browser");
			assert.deepEqual(esterni, [`${baseDi(altrove)}/preso`]);

			await pagina.evaluate(altro => {
				const cornice = document.createElement("iframe");
				cornice.src = altro;
				document.body.append(cornice);
			}, `${baseDi(altrove)}/cornice`);
			await pausa(1000);
			assert.equal(visiteAltrove, 0);
			assert.ok(pagina.url().startsWith(baseDi(sito)));
			// l'iframe non apre il browser
			assert.deepEqual(await elettrone.evaluate(() => globalThis.aiCompanyProva.esterni), esterni);
			await chiudi(elettrone);
		} finally {
			altrove.close();
			sito.close();
		}
	});

	await provaRemota();
	await provaPrimoAvvio();
}

// La barra, le notifiche e le impostazioni con un server finto (modo "server"):
// il riepilogo lo decide la prova.
async function provaRemota() {
	const remoto = { modo: "ok", richieste: 0, pause: [], riepilogo: null };
	const pagina200 = (risposta, titolo) => {
		risposta.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		risposta.end(`<!doctype html><title>${titolo}</title><p>ciao</p>`);
	};
	const server = http.createServer((richiesta, risposta) => {
		if (richiesta.url === "/api/riepilogo") {
			remoto.richieste += 1;
			if (remoto.modo === "giu") return richiesta.socket.destroy();
			const status = remoto.modo === "401" ? 401 : 200;
			risposta.writeHead(status, { "Content-Type": "application/json" });
			return risposta.end(JSON.stringify(status === 401 ? { error: "Accedi per continuare" } : remoto.riepilogo));
		}
		const pausa = /^\/api\/orgs\/([^/]+)\/pausa$/.exec(richiesta.url);
		if (richiesta.method === "POST" && pausa) {
			let corpo = "";
			richiesta.on("data", pezzo => (corpo += pezzo));
			richiesta.on("end", () => {
				remoto.pause.push({
					org: pausa[1],
					origin: richiesta.headers.origin,
					tipo: richiesta.headers["content-type"],
					corpo
				});
				risposta.writeHead(200, { "Content-Type": "application/json" });
				risposta.end("{}");
			});
			return;
		}
		pagina200(risposta, "remoto finto");
	});
	const secondo = http.createServer((_richiesta, risposta) => pagina200(risposta, "secondo finto"));
	await Promise.all([server, secondo].map(s => new Promise(resolve => s.listen(0, "127.0.0.1", resolve))));
	const base = `http://127.0.0.1:${server.address().port}`;
	const baseSecondo = `http://127.0.0.1:${secondo.address().port}`;
	const uno = (extra = {}) => ({
		id: "uno",
		nome: "Uno",
		ruolo: "amministratore",
		pausa: false,
		alLavoro: 1,
		daDecidere: [
			{ id: "t1", titolo: "Primo" },
			{ id: "t2", titolo: "Secondo" }
		],
		inErrore: [],
		...extra
	});
	const due = (extra = {}) => ({ id: "due", nome: "Due", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [], ...extra });
	remoto.riepilogo = { orgs: [uno(), due()] };
	const VOCI = ["Uno: 1 al lavoro, 2 per te", "Ferma Uno", "Due: 0 al lavoro, 0 per te", "Apri ai-company", "Impostazioni dell'app…", "Esci"];

	try {
		const appData = path.join(radice, "app-9");
		// Scritto a mano con percorso, query e frammento: conta solo l'origine.
		const repo = scriviImpostazioni(appData, { modo: "server", indirizzo: `${base}/sotto/percorso?x=1#y` });
		const elettrone = await lancia({ dati: path.join(radice, "dati-9"), appData });
		const pagina = await elettrone.firstWindow({ timeout: ATTESA });
		await aspetta(() => pagina.url() === `${base}/`, "la finestra apre il server finto");
		await registraNotifiche(elettrone);

		await controllo("la barra mostra il titolo e le voci del riepilogo", async () => {
			const barra = await aspettaVoci(elettrone, VOCI, "le voci del riepilogo");
			assert.equal(barra.titolo, "1 al lavoro · 2 per te");
			// al primo giro niente avvisi per i task già lì
			assert.deepEqual(await notificheDi(elettrone), []);
		});

		await controllo("un task nuovo da decidere o in errore manda un avviso, una volta; il clic apre il task", async () => {
			remoto.riepilogo = {
				orgs: [uno(), due({ daDecidere: [{ id: "t3", titolo: "Terzo" }], inErrore: [{ id: "t4", titolo: "Rotto" }] })]
			};
			await aspetta(async () => (await notificheDi(elettrone)).length === 2, "due avvisi");
			const richieste = remoto.richieste;
			await aspetta(() => remoto.richieste >= richieste + 3, "altri giri");
			assert.deepEqual(await notificheDi(elettrone), [
				{ title: "Terzo", subtitle: "Aspetta una tua decisione" },
				{ title: "Rotto", subtitle: "Si è fermato con un errore" }
			]);
			assert.equal((await barraDi(elettrone)).titolo, "1 al lavoro · 3 per te");
			await elettrone.evaluate(() => globalThis.aiCompanyProva.notifiche[0].emit("click"));
			await aspetta(() => pagina.url() === `${base}/o/due/tasks/t3`, "la finestra sul task");
			assert.equal((await statoDi(elettrone)).visibile, true);
		});

		await controllo("«Ferma Uno» manda la pausa con l'Origin del server", async () => {
			await voce(elettrone, "Ferma Uno");
			await aspetta(() => remoto.pause.length === 1, "la richiesta di pausa");
			assert.deepEqual(remoto.pause, [{ org: "uno", origin: base, tipo: "application/json", corpo: '{"pausa":true}' }]);
		});

		await controllo("sessione scaduta: «Accedi», nessun avviso e nessuna richiesta a ripetizione; una pagina nuova riprende", async () => {
			remoto.modo = "401";
			remoto.riepilogo = { orgs: [uno({ daDecidere: [{ id: "t5", titolo: "Quinto" }] }), due()] };
			const barra = await aspettaVoci(elettrone, ["Accedi", "Apri ai-company", "Esci"], "le voci senza sessione");
			assert.equal(barra.titolo, "");
			const richieste = remoto.richieste;
			await pausa(1500);
			assert.equal(remoto.richieste, richieste, "nessuna richiesta dopo il 401");
			remoto.modo = "ok";
			await pagina.reload();
			await aspetta(async () => (await barraDi(elettrone)).voci[0] === "Uno: 1 al lavoro, 1 per te", "la barra riprende");
			assert.equal((await notificheDi(elettrone)).length, 2, "dopo il 401 il primo giro memorizza e basta");
		});

		await controllo("server giù: «Il server non risponde», poi la barra si riprende da sola", async () => {
			remoto.modo = "giu";
			await aspetta(
				async () => (await barraDi(elettrone)).voci[0] === `Il server non risponde: ${base}`,
				"il server non risponde"
			);
			const barra = await barraDi(elettrone);
			assert.deepEqual(barra.voci.slice(1), ["Apri ai-company", "Impostazioni dell'app…", "Esci"]);
			assert.equal(barra.titolo, "");
			remoto.modo = "ok";
			await aspetta(async () => (await barraDi(elettrone)).voci[0] === "Uno: 1 al lavoro, 1 per te", "la barra si riprende");
		});

		await controllo("impostazioni: http://example.com non si salva, con il messaggio; un indirizzo valido sì e la finestra si ricollega", async () => {
			await finto(elettrone, { risposta: 1 });
			await voce(elettrone, "Impostazioni dell'app…");
			const impostazioni = await finestraImpostazioni(elettrone);
			await impostazioni.waitForLoadState("load", { timeout: ATTESA });
			// il file scritto a mano si mostra com'è; al salvataggio resta l'origine
			await aspetta(
				async () => (await impostazioni.inputValue("#indirizzo")) === `${base}/sotto/percorso?x=1#y`,
				"i valori letti"
			);
			// Solo le quattro funzioni, niente Node, la CSP
			assert.deepEqual(
				await impostazioni.evaluate(() => [Object.keys(window.impostazioni).sort(), typeof require, typeof process]),
				[["leggi", "riavvia", "salva", "scegliCartella"], "undefined", "undefined"]
			);
			assert.equal(
				await impostazioni.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content"),
				"default-src 'self'"
			);
			assert.equal(await impostazioni.isChecked('input[name="modo"][value="server"]'), true);
			assert.equal(await impostazioni.textContent("#repository"), repo);
			assert.equal(await impostazioni.textContent("#claude-trovato"), `Trovato: ${claude}`);
			// La shell finta non ha codex, e la prova non guarda i posti noti.
			assert.equal(
				await impostazioni.textContent("#codex-trovato"),
				"Non lo trovo: indica dove si trova, se usi i dipendenti GPT"
			);

			const primaDelSalva = fs.readFileSync(path.join(appData, "impostazioni.json"), "utf8");
			await impostazioni.fill("#indirizzo", "http://example.com");
			await impostazioni.click("#salva");
			await aspetta(
				async () => (await impostazioni.textContent("#errore-indirizzo")) === "L'indirizzo deve cominciare con https://",
				"il messaggio accanto al campo"
			);
			assert.equal(await impostazioni.getAttribute("#indirizzo", "aria-invalid"), "true");
			assert.equal(fs.readFileSync(path.join(appData, "impostazioni.json"), "utf8"), primaDelSalva);

			// La cartella dal dialogo del Mac (finto), poi un indirizzo valido.
			const nuovaCartella = cartella("repo-scelto");
			await elettrone.evaluate(({ dialog }, scelta) => {
				dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [scelta] });
			}, nuovaCartella);
			await impostazioni.click("#scegli");
			await aspetta(async () => (await impostazioni.textContent("#repository")) === nuovaCartella, "la cartella scelta");
			// con un percorso: si salva l'origine
			await impostazioni.fill("#indirizzo", `${baseSecondo}/sotto?x=1#y`);
			await impostazioni.click("#salva");
			await aspetta(
				async () => /Collegamento riavviato/.test(await impostazioni.textContent("#stato")),
				"salvate e ricollegato"
			);
			assert.equal(await impostazioni.textContent("#errore-indirizzo"), "");
			const salvate = leggiImpostazioni(appData);
			assert.equal(salvate.indirizzo, baseSecondo);
			assert.equal(salvate.repository, nuovaCartella);
			assert.equal(salvate.modo, "server");
			assert.equal(salvate.avvioAlLogin, false);
			await aspetta(() => pagina.url() === `${baseSecondo}/`, "la finestra apre il nuovo indirizzo");
			assert.equal((await statoDi(elettrone)).base, baseSecondo);
			await impostazioni.close();
		});

		await controllo("«Esci» dalla barra chiude l'app (server remoto: nessuna domanda)", async () => {
			const finita = uscitaDi(elettrone.process());
			await voce(elettrone, "Esci");
			assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
			app.delete(elettrone);
		});
	} finally {
		server.close();
		secondo.close();
	}
}

// Primo avvio con «Questo Mac» e senza repository: le impostazioni si aprono
// una volta, con il suggerimento. Senza claude, così nessun server parte: qui
// basta la finestra delle impostazioni.
async function provaPrimoAvvio() {
	await controllo("primo avvio: le impostazioni si aprono con il suggerimento, una volta", async () => {
		const appData = path.join(radice, "app-10");
		const dati = path.join(radice, "dati-10");
		const elettrone = await lancia({ dati, appData, env: { SHELL: SHELL_SENZA_CLAUDE } });
		const impostazioni = await finestraImpostazioni(elettrone);
		await impostazioni.waitForLoadState("load", { timeout: ATTESA });
		await aspetta(
			async () =>
				(await impostazioni.textContent("#suggerimento")) ===
				"Scegli la cartella del repository del sito (bg_qr-codes); puoi farlo anche dopo",
			"il suggerimento"
		);
		assert.equal(await impostazioni.isVisible("#suggerimento"), true);
		assert.equal(await impostazioni.textContent("#claude-trovato"), "Non lo trovo: indica dove si trova");
		assert.equal(
			await impostazioni.textContent("#codex-trovato"),
			"Non lo trovo: indica dove si trova, se usi i dipendenti GPT"
		);
		assert.equal(fs.existsSync(dati), false, "nessun server partito");
		// il file c'è: la volta dopo non si riapre
		assert.deepEqual(leggiImpostazioni(appData), {
			modo: "locale",
			indirizzo: "",
			repository: "",
			avvioAlLogin: false,
			claude: "",
			codex: ""
		});
		await chiudiApp(elettrone);
		const ancora = await lancia({ dati, appData, env: { SHELL: SHELL_SENZA_CLAUDE } });
		const principale = await ancora.firstWindow({ timeout: ATTESA });
		await aspetta(() => principale.url().includes("errore.html"), "la pagina d'errore");
		await pausa(1000);
		assert.equal(ancora.windows().filter(p => p.url().includes("impostazioni.html")).length, 0);
		await chiudiApp(ancora);
	});
}

// Gli errori di un modulo nativo che non si carica (sqlite3 compilato per un
// altro Node o un'altra architettura, file mancanti nella copia del server).
const MODULI_NATIVI =
	/NODE_MODULE_VERSION|ERR_DLOPEN_FAILED|dlopen|was compiled against|Cannot find module|node_sqlite3|incompatible architecture|wrong ELF|mach-o/i;

// L'app impacchettata (AI_COMPANY_APP): primo avvio senza impostazioni, quindi
// «Questo Mac» senza repository, come chi la installa dal .dmg. Il server è
// quello di Contents/Resources/server, con sqlite3 caricato nel utilityProcess.
// Senza repository e con AI_COMPANY_DB e AI_COMPANY_ROOT tolti dall'app, il
// database di prima sarebbe Contents/data/ai-company.sqlite, che non c'è.
async function provaPacchetto() {
	assert.equal(fs.existsSync(PACCHETTO), true, `${PACCHETTO} non c'è: prima npm run prepara && npm run dist`);
	assert.equal(fs.existsSync(path.join(RISORSE, "server", "server.js")), true, "il server fra le risorse");
	assert.equal(fs.existsSync(path.join(RISORSE, "data")), false, "nessun database di prima nel pacchetto");
	const dati = path.join(radice, "dati-pacchetto");
	const appData = path.join(radice, "app-pacchetto");
	const elettrone = await lancia({ dati, appData });
	let pagina;

	await controllo("l'app impacchettata apre «Crea il proprietario» dal server delle sue risorse", async () => {
		pagina = await aspetta(
			() => elettrone.windows().find(p => p.url().startsWith("http://127.0.0.1:")),
			"la finestra apre il server locale"
		).catch(async errore => {
			// Perché no: le finestre aperte, la pagina d'errore e il log dell'app.
			const finestre = elettrone.windows();
			const testi = await Promise.all(finestre.map(p => p.textContent("body").catch(() => "")));
			errore.message += `\nfinestre: ${finestre.map(p => p.url()).join(", ")}\n${testi.join("\n")}\nlog: ${elettrone.log}`;
			throw errore;
		});
		await pagina.waitForLoadState("load", { timeout: ATTESA });
		const { pathname, search } = new URL(pagina.url());
		assert.equal(pathname, "/crea-proprietario");
		assert.match(search, /^\?codice=[0-9a-f]{32}$/);
		await pagina.getByText("Crea il proprietario").first().waitFor({ state: "visible", timeout: ATTESA });
		assert.equal(await navigazione(pagina), 200);
		assert.equal(await pagina.title(), TITOLO);
		const confezione = await elettrone.evaluate(({ app }) => ({
			impacchettata: app.isPackaged,
			risorse: process.resourcesPath
		}));
		assert.equal(confezione.impacchettata, true);
		assert.equal(fs.realpathSync(confezione.risorse), fs.realpathSync(RISORSE));
		const stato = await statoDi(elettrone);
		assert.notEqual(stato.porta, 4700);
		assert.equal(pidDi(dati), stato.pid);
		// Il database del server funziona: lo stato dell'accesso viene da sistema.sqlite.
		const risposta = await fetch(`${stato.base}/api/accesso/stato`, { signal: AbortSignal.timeout(3000) });
		assert.equal(risposta.status, 200);
		assert.equal((await risposta.json()).proprietario, false);
		assert.equal(fs.existsSync(path.join(dati, "sistema.sqlite")), true);
		// Il node per sviluppatore e browser degli agenti arriva al server.
		await controllaNode(elettrone);
	});

	await controllo("primo avvio: le impostazioni dell'app si aprono con il suggerimento", async () => {
		const impostazioni = await finestraImpostazioni(elettrone);
		await impostazioni.waitForLoadState("load", { timeout: ATTESA });
		await aspetta(
			async () =>
				(await impostazioni.textContent("#suggerimento")) ===
				"Scegli la cartella del repository del sito (bg_qr-codes); puoi farlo anche dopo",
			"il suggerimento"
		);
		assert.equal(leggiImpostazioni(appData).repository, "");
	});

	await controllo("nessun errore di moduli nativi nel log dell'app e del server", async () => {
		const righe = await elettrone.evaluate(() => globalThis.aiCompanyProva.righe());
		const log = `${elettrone.log}\n${righe.join("\n")}`;
		assert.match(log, IN_ASCOLTO, "il log del server c'è");
		assert.doesNotMatch(log, MODULI_NATIVI, senzaSegreti(log));
		controllaLog(appData);
	});

	await controllo("«Esci»: il server si spegne in ordine e l'app esce", async () => {
		await chiudiApp(elettrone);
		assert.equal(fs.existsSync(path.join(dati, "in-uso.pid")), false);
	});
}

async function chiudiApp(elettrone) {
	const finita = uscitaDi(elettrone.process());
	await esci(elettrone);
	assert.equal(await conTempo(finita, ATTESA, "l'app esce"), 0);
	app.delete(elettrone);
}

async function pulisci() {
	for (const elettrone of app) {
		try {
			await conTempo(elettrone.close(), 5000, "chiusura");
		} catch {
			// la si uccide sotto
		}
	}
	for (const figlio of processi) {
		if (figlio.exitCode === null && figlio.signalCode === null) figlio.kill("SIGKILL");
	}
	await pausa(500);
	fs.rmSync(radice, { recursive: true, force: true });
	fs.rmSync(copie, { recursive: true, force: true });
}

try {
	if (!PACCHETTO) richiediSenzaDbVero();
	await (PACCHETTO ? provaPacchetto() : prove());
} catch (errore) {
	// Dentro un controllo è già scritto; fuori (un lancio fallito) no.
	if (fallite === 0) {
		fallite = 1;
		console.log(`not ok - ${senzaSegreti(errore.stack || errore)}`);
	}
} finally {
	await pulisci();
}
// Rete di sicurezza: il database di prima vero c'è ancora (solo esistenza, mai letto).
if (dbVeroPrima && !fs.existsSync(DB_VERO)) {
	fallite += 1;
	console.log(`not ok - ${DB_VERO} non c'è più: un server della prova l'ha migrato`);
}
if (modificaLog() !== logVeroPrima) {
	fallite += 1;
	console.log(`not ok - ${LOG_VERI} è cambiata: un'app della prova ha toccato i log veri`);
}
console.log(fallite === 0 ? `# tutte le ${numero} prove passate` : `# ${fallite} prova fallita`);
process.exit(fallite === 0 ? 0 : 1);
