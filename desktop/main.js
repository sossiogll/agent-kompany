"use strict";

// Il processo principale dell'app per Mac.
// - «Questo Mac» (modo "locale"): avvia app/server.js in un utilityProcess, su
//   una porta di 127.0.0.1 scelta dal sistema, e apre la finestra lì.
// - «Un server» (modo "server"): apre l'indirizzo impostato, nessun server parte.
// Chiudere la finestra la nasconde: il server e gli agenti restano accesi.
// «Esci» con dei giri in corso chiede conferma, poi spegne il server in ordine
// e l'app esce dopo di lui (al più 22 s: 20 di attesa, poi 2 dopo SIGKILL).
// L'icona nella barra dei menu e le notifiche leggono GET /api/riepilogo ogni
// 20 s, con la sessione della finestra (lib/riepilogo). «Impostazioni
// dell'app…» apre una finestra sua, con un preload di quattro funzioni.
// Il log del server locale va anche in ~/Library/Logs/ai-company-app/server.log.
// Aperta dal login, l'app resta nella barra: la finestra non si mostra.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	nativeImage,
	Notification,
	session,
	shell,
	Tray
} = require("electron");

const impostazioni = require("./lib/impostazioni");
const { pathDiLogin, trovaClaude, trovaCodex, trovaNode } = require("./lib/programmi");
const serverLocale = require("./lib/server-locale");
const finestre = require("./lib/finestra");
const { gestoreUscita, giriDalServer } = require("./lib/uscita");
const { menuSenzaServer } = require("./lib/barra");
const { creaControllo, testoAvviso, indirizzoAvviso, indirizzoOrg } = require("./lib/riepilogo");
const pannello = require("./lib/pannello");
const { unoAllaVolta } = require("./lib/collegamento");

// Il server parte con almeno una delle due AI: Claude (claude) o GPT (codex).
const MESSAGGIO_PROGRAMMI =
	"ai-company non trova né claude né codex: installane almeno uno (https://docs.claude.com/claude-code, https://developers.openai.com/codex) o indica dove si trova nelle impostazioni";

// Il server: la copia dentro l'app impacchettata, ../app in sviluppo.
const SERVER_DIR = app.isPackaged
	? path.join(process.resourcesPath, "server")
	: path.join(__dirname, "..", "app");

const PAGINA_IMPOSTAZIONI = path.join(__dirname, "pagine", "impostazioni.html");
const ICONA_BARRA = path.join(__dirname, "risorse", "barraTemplate.png");

// I file di Electron (cache, impostazioni dell'app) stanno in una cartella
// loro, diversa dalla cartella dati del server. AI_COMPANY_APP_DATA la sposta,
// per le prove. Prima di ready, e prima del blocco della seconda istanza, che
// dipende da questa cartella.
app.setPath(
	"userData",
	process.env.AI_COMPANY_APP_DATA || path.join(app.getPath("appData"), "ai-company-app")
);

function cartellaApp() {
	return app.getPath("userData");
}

const stato = {
	vista: null, // la finestra (lib/finestra.crea)
	server: null, // il server locale acceso
	avvio: null, // serverLocale.avvia in corso
	base: null, // l'indirizzo del server aperto nella finestra
	node: null, // il node degli agenti passato al server (AI_COMPANY_NODE), se trovato
	codex: null, // il codex passato al server (CODEX_BIN), se trovato
	avvisi: [], // gli avvisi mostrati (node mancante), per la prova
	uscitaConfermata: false,
	uscendo: false,
	secondeIstanze: 0,
	cartelle: null, // il PATH della shell di login, letto all'ultimo collegamento
	barra: null, // l'icona nella barra dei menu (Tray)
	menu: null, // il menu mostrato: { titolo, voci } (lib/barra) e il Menu di Electron
	impostazioni: null, // la finestra «Impostazioni dell'app», se aperta
	// Primo avvio: le impostazioni non ci sono ancora. Prima di ready nessuno le scrive.
	primoAvvio: !fs.existsSync(path.join(cartellaApp(), "impostazioni.json"))
};

// Solo per test/prova-app.mjs (AI_COMPANY_PROVA=1), letto con un evaluate nel
// processo principale: lo stato, la barra (titolo e voci) e il clic su una voce.
const prova =
	process.env.AI_COMPANY_PROVA === "1"
		? (globalThis.aiCompanyProva = {
				stato: () => ({
					porta: stato.server?.porta ?? null,
					pid: stato.server?.pid ?? null,
					base: stato.base,
					secondeIstanze: stato.secondeIstanze,
					visibile: Boolean(stato.vista?.finestra.isVisible()),
					node: stato.node,
					codex: stato.codex,
					avvisi: [...stato.avvisi]
				}),
				// Le ultime righe del server locale (già senza segreti), per la
				// prova dell'app impacchettata.
				righe: () => stato.server?.righe() ?? [],
				barra: () => ({
					titolo: stato.barra?.getTitle() ?? null,
					voci: stato.menu?.voci.map(voce => voce.etichetta) ?? [],
					sospeso: controllo.sospeso()
				}),
				premi: etichetta => {
					const voce = stato.menu?.elettrone.items.find(item => item.label === etichetta);
					if (!voce) throw new Error(`Nessuna voce «${etichetta}» nella barra`);
					voce.click();
					return true;
				}
			})
		: null;

// Dove cercare codex oltre al percorso impostato e al PATH: nelle prove solo
// nel PATH della shell finta, mai il Codex vero di questo Mac.
const NOTI_CODEX = prova ? [] : undefined;

// Ogni quanto si legge il riepilogo; le prove lo accorciano.
const INTERVALLO_MS = Number(prova && process.env.AI_COMPANY_PROVA_INTERVALLO) || 20 * 1000;

// Il PATH della shell di login: un'app aperta dal Finder non ha quello del
// terminale. Asincrono: una shell lenta non ferma barra e menu.
async function cartelleDeiProgrammi() {
	try {
		return await pathDiLogin();
	} catch (errore) {
		console.warn(errore.message);
		return process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
	}
}

// Il file di log del server, creato al primo avvio del server (dopo ready).
let logDelServer = null;
function scriviLog(riga) {
	logDelServer ??= serverLocale.fileDiLog({ file: path.join(app.getPath("logs"), "server.log") });
	logDelServer(riga);
}

// Senza node lo sviluppatore e il browser degli agenti non partono, ma il
// server sì: un avviso, una volta per avvio dell'app. Un foglio sulla finestra
// se è visibile (mai un dialogo senza finestra: fermerebbe il processo
// principale), altrimenti una notifica.
function avvisaNode() {
	if (stato.avvisi.includes(pannello.MESSAGGIO_NODE)) return;
	stato.avvisi.push(pannello.MESSAGGIO_NODE);
	console.warn(pannello.MESSAGGIO_NODE);
	const finestra = stato.vista?.finestra;
	if (finestra && !finestra.isDestroyed() && finestra.isVisible()) {
		dialog
			.showMessageBox(finestra, { type: "warning", message: pannello.MESSAGGIO_NODE, buttons: ["OK"] })
			.catch(errore => console.error(errore));
	} else if (Notification.isSupported()) {
		new Notification({ title: "ai-company non trova node", body: pannello.MESSAGGIO_NODE }).show();
	}
}

async function statoAccesso(base) {
	try {
		const risposta = await fetch(`${base}/api/accesso/stato`, { signal: AbortSignal.timeout(5000) });
		return { status: risposta.status, corpo: risposta.ok ? await risposta.json() : null };
	} catch {
		return null;
	}
}

async function fermaServer() {
	const server = stato.server;
	stato.server = null;
	stato.base = null;
	if (server) await server.ferma();
}

// Un ai-company già acceso sulla stessa cartella dati (`npm start`): la
// finestra mostra lui, come nel modo "server", invece di un secondo server che
// si fermerebbe sul blocco. Vale solo se risponde.
async function giaAcceso() {
	const dataDir = serverLocale.cartellaDati({ env: process.env, home: app.getPath("home") });
	const acceso = serverLocale.serverGiaAcceso(dataDir);
	if (!acceso) return false;
	const accesso = await statoAccesso(acceso.base);
	if (!accesso) return false;
	console.log(`ai-company è già acceso (programma ${acceso.pid}): mi collego a ${acceso.base}`);
	return { base: acceso.base, stato: accesso };
}

async function avviaLocale(scelte) {
	const esistente = await giaAcceso();
	if (esistente) {
		stato.base = esistente.base;
		return stato.vista.apri(
			finestre.primaPagina({ base: esistente.base, codice: null, stato: esistente.stato }),
			esistente.base
		);
	}
	const cartelle = await cartelleDeiProgrammi();
	stato.cartelle = cartelle;
	// Basta una delle due AI: l'altra la pagina «AI collegate» la dice mancante.
	const claude = trovaClaude({ impostato: scelte.claude, path: cartelle });
	const codex = trovaCodex({ impostato: scelte.codex, path: cartelle, noti: NOTI_CODEX });
	if (!claude && !codex) return stato.vista.errore({ messaggio: MESSAGGIO_PROGRAMMI });
	// Il server gira col binario di Electron: il node vero per sviluppatore e
	// server MCP degli agenti glielo passa l'app (AI_COMPANY_NODE).
	const node = trovaNode({ path: cartelle });

	const codice = crypto.randomBytes(16).toString("hex");
	const env = serverLocale.envDelServer({
		base: process.env,
		impostazioni: scelte,
		codice,
		path: cartelle,
		claude,
		codex,
		node
	});
	// Quello che arriva davvero nell'ambiente del server.
	stato.node = env.AI_COMPANY_NODE ?? null;
	stato.codex = env.CODEX_BIN ?? null;
	let server;
	try {
		scriviLog(`--- ${new Date().toISOString()} avvio del server ---`);
		stato.avvio = serverLocale.avvia({ serverDir: SERVER_DIR, env, log: scriviLog });
		server = await stato.avvio;
	} catch (errore) {
		if (stato.uscendo) return;
		return stato.vista.errore({ messaggio: errore.message, righe: errore.righe });
	} finally {
		stato.avvio = null;
	}
	if (stato.uscendo) return server.ferma();

	stato.server = server;
	stato.base = `http://127.0.0.1:${server.porta}`;
	server.uscita.then(codiceUscita => {
		// Un server fermato dall'app (Riprova, Esci) non è un errore.
		if (stato.server !== server) return;
		stato.server = null;
		stato.base = null;
		stato.vista.errore({
			messaggio: `Il server si è fermato (codice ${codiceUscita})`,
			righe: server.righe()
		});
	});
	const base = stato.base;
	const url = finestre.primaPagina({ base, codice, stato: await statoAccesso(base) });
	await stato.vista.apri(url, base);
	if (!node) avvisaNode();
}

async function collegaOra() {
	await fermaServer();
	const scelte = impostazioni.leggi(cartellaApp());
	if (scelte.modo === "server") {
		// Solo l'origine: un percorso scritto a mano nel file non entra negli
		// indirizzi delle API né nell'Origin.
		stato.base = pannello.origine(scelte.indirizzo);
		return stato.vista.apri(finestre.primaPagina({ base: stato.base, codice: null, stato: null }), stato.base);
	}
	return avviaLocale(scelte);
}

// Un collegamento alla volta (lib/collegamento): «Riprova» premuto due volte
// non avvia due server; le impostazioni salvate durante un collegamento
// (diNuovo) fanno ricollegare quando finisce, con quelle nuove.
const collega = unoAllaVolta(() =>
	collegaOra().catch(errore => stato.vista.errore({ messaggio: errore.message }))
);

// «Riprova» nella pagina d'errore. Se il server di questo Mac è acceso e
// risponde (si è chiusa la pagina, non il server) si riapre la pagina, senza
// spegnere i giri in corso; altrimenti si ricollega da capo.
async function riprova() {
	const base = stato.base;
	if (stato.server && base && (await statoAccesso(base))) return stato.vista.apri(`${base}/`, base);
	return collega();
}

// Le richieste al server con la sessione (i cookie) della finestra.
const fetchSessione = (...argomenti) => session.defaultSession.fetch(...argomenti);

function giriInCorso() {
	return giriDalServer({ base: stato.base, fetch: fetchSessione });
}

// Una domanda, sempre come foglio di una finestra resa visibile (`finestra`,
// altrimenti quella di ai-company). Sul Mac un dialogo senza finestra
// (NSAlert runModal) ferma il JS del processo principale finché non si
// risponde: niente barra, niente notifiche, e una seconda richiesta d'uscita
// (Cmd+Q, «Esci», SIGTERM) non arriverebbe. Senza nessuna finestra non si chiede.
async function conferma(testo, { pulsante = "Esci", finestra = null } = {}) {
	const principale = stato.vista?.finestra;
	const genitore = finestra && !finestra.isDestroyed() ? finestra : principale;
	if (!genitore || genitore.isDestroyed()) return true;
	if (genitore === principale) stato.vista.mostra();
	else {
		genitore.show();
		genitore.focus();
	}
	const opzioni = { type: "warning", message: testo, buttons: [pulsante, "Annulla"], defaultId: 1, cancelId: 1 };
	const { response } = await dialog.showMessageBox(genitore, opzioni);
	return response === 0;
}

// --- La barra dei menu ---

function mostraMenu(menu) {
	const modello = [];
	menu.voci.forEach((voce, i) => {
		if (i > 0 && voce.etichetta === "Apri ai-company") modello.push({ type: "separator" });
		modello.push({
			label: voce.etichetta,
			enabled: Boolean(voce.azione),
			click: () => esegui(voce.azione)
		});
	});
	const elettrone = Menu.buildFromTemplate(modello);
	stato.menu = { ...menu, elettrone };
	if (!stato.barra || stato.barra.isDestroyed()) return;
	// Senza nulla al lavoro e nulla per te, solo l'icona.
	stato.barra.setTitle(menu.titolo);
	stato.barra.setContextMenu(elettrone);
}

function esegui(azione) {
	if (!azione) return;
	if (azione.tipo === "apri") return apriFinestra(azione.orgId);
	if (azione.tipo === "pausa") return pausa(azione.orgId, azione.pausa);
	if (azione.tipo === "impostazioni") return apriImpostazioni();
	if (azione.tipo === "esci") return app.quit();
}

function apriFinestra(orgId) {
	const base = stato.base;
	stato.vista?.mostra();
	if (orgId && base) return stato.vista.apri(indirizzoOrg(base, orgId), base);
}

// «Ferma» e «Riprendi»: POST /api/orgs/:id/pausa con l'Origin del server (che
// rifiuta le richieste senza), poi la barra si rilegge subito.
async function pausa(orgId, valore) {
	const base = stato.base;
	if (!base) return;
	let problema = null;
	try {
		const risposta = await fetchSessione(`${base}/api/orgs/${encodeURIComponent(orgId)}/pausa`, {
			method: "POST",
			headers: { Origin: pannello.origine(base), "Content-Type": "application/json" },
			body: JSON.stringify({ pausa: valore }),
			signal: AbortSignal.timeout(10 * 1000)
		});
		if (!risposta.ok) {
			const corpo = await risposta.json().catch(() => null);
			problema = corpo?.error || `Il server ha risposto ${risposta.status}`;
		}
	} catch {
		problema = `Il server non risponde: ${base}`;
	}
	// Una notifica, non un dialogo: sul Mac un dialogo senza finestra fermerebbe
	// il processo principale (e la barra) fino alla risposta.
	if (problema && Notification.isSupported()) {
		new Notification({
			title: valore ? "Non riesco a fermare l'organizzazione" : "Non riesco a riprendere l'organizzazione",
			body: problema
		}).show();
	}
	return controllo.interroga();
}

// Le notifiche aperte: senza un riferimento il clic andrebbe perso.
const notificheAperte = new Set();

function notifica(avviso) {
	if (!Notification.isSupported()) return;
	const base = stato.base;
	const avvisoMac = new Notification(testoAvviso(avviso));
	const togli = () => notificheAperte.delete(avvisoMac);
	notificheAperte.add(avvisoMac);
	if (notificheAperte.size > 50) notificheAperte.delete(notificheAperte.values().next().value);
	// Il clic apre la finestra sul task o sulla scheda dell'uscita (se il server è ancora quello).
	avvisoMac.on("click", () => {
		togli();
		stato.vista?.mostra();
		if (base && stato.base === base) stato.vista.apri(indirizzoAvviso(base, avviso), base);
	});
	avvisoMac.on("close", togli);
	avvisoMac.show();
}

const controllo = creaControllo({
	base: () => stato.base,
	fetch: fetchSessione,
	mostra: mostraMenu,
	notifica
});

function creaBarra() {
	const icona = nativeImage.createFromPath(ICONA_BARRA);
	icona.setTemplateImage(true);
	stato.barra = new Tray(icona);
	stato.barra.setToolTip("ai-company");
	mostraMenu(menuSenzaServer());
	setInterval(() => controllo.interroga(), INTERVALLO_MS).unref();
	// Una pagina nuova nella finestra: dopo un 401 si torna a interrogare (il
	// login, una ricarica); la pagina d'errore vuol dire nessun server.
	const contenuti = stato.vista.finestra.webContents;
	contenuti.on("did-finish-load", () => {
		if (contenuti.getURL().startsWith("file:")) mostraMenu(menuSenzaServer());
		else controllo.riprendi();
	});
	// Il login dell'app web cambia pagina senza ricaricarla.
	contenuti.on("did-navigate-in-page", (_evento, _url, principale) => {
		if (principale && controllo.sospeso()) controllo.riprendi();
	});
}

// --- La finestra «Impostazioni dell'app» ---

function apriImpostazioni() {
	const aperta = stato.impostazioni;
	if (aperta && !aperta.isDestroyed()) {
		aperta.show();
		aperta.focus();
		return;
	}
	const finestra = new BrowserWindow({
		width: 560,
		height: 720,
		minWidth: 420,
		minHeight: 480,
		title: "Impostazioni dell'app",
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "preload-impostazioni.js"),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true
		}
	});
	stato.impostazioni = finestra;
	const contenuti = finestra.webContents;
	contenuti.setWindowOpenHandler(() => ({ action: "deny" }));
	contenuti.on("will-navigate", evento => evento.preventDefault());
	finestra.once("ready-to-show", () => finestra.show());
	finestra.on("closed", () => {
		if (stato.impostazioni === finestra) stato.impostazioni = null;
	});
	return finestra.loadFile(PAGINA_IMPOSTAZIONI).catch(errore => console.error(errore.message));
}

// Le richieste arrivano solo dalla finestra delle impostazioni, dalla sua pagina.
function dalleImpostazioni(evento) {
	const finestra = stato.impostazioni;
	if (!finestra || finestra.isDestroyed() || evento.sender !== finestra.webContents) return false;
	try {
		const url = new URL(evento.senderFrame?.url ?? "");
		return url.protocol === "file:" && url.pathname === pathToFileURL(PAGINA_IMPOSTAZIONI).pathname;
	} catch {
		return false;
	}
}

// «Avvia al login» come lo vede il sistema: si spegne anche da Impostazioni di
// Sistema, e la casella non deve mentire.
async function letturaImpostazioni() {
	const valori = pannello.conAvvioDelSistema(impostazioni.leggi(cartellaApp()), app.getLoginItemSettings());
	stato.cartelle ??= await cartelleDeiProgrammi();
	return {
		valori,
		claudeTrovato: trovaClaude({ impostato: valori.claude, path: stato.cartelle }),
		codexTrovato: trovaCodex({ impostato: valori.codex, path: stato.cartelle, noti: NOTI_CODEX }),
		testoNode: pannello.testoNode(trovaNode({ path: stato.cartelle })),
		suggerimento: pannello.suggerimento({ primoAvvio: stato.primoAvvio, valori })
	};
}

async function salvaImpostazioni(parziali) {
	const scritti = pannello.soloCampi(parziali);
	const errori = pannello.controllaIndirizzo(scritti, impostazioni.indirizzoValido);
	if (Object.keys(errori).length > 0) return { ok: false, errori };
	const campi = pannello.normalizzaIndirizzo(scritti);
	const dir = cartellaApp();
	const prima = impostazioni.leggi(dir);
	const esito = impostazioni.salva(dir, campi);
	if (!esito.ok) return { ok: false, errori: esito.errori };
	const dopo = impostazioni.leggi(dir);
	stato.primoAvvio = false;
	// Confrontato con il sistema, non con il file: se è stato spento da
	// Impostazioni di Sistema, riaccenderlo dall'app deve funzionare.
	if ("avvioAlLogin" in campi && pannello.avvioDaCambiare(dopo, app.getLoginItemSettings())) {
		app.setLoginItemSettings({ openAtLogin: dopo.avvioAlLogin });
	}
	return { ok: true, errori: {}, riavvio: pannello.daRiavviare(prima, dopo), ...(await letturaImpostazioni()) };
}

// Il collegamento di nuovo, con le impostazioni salvate (anche se un
// collegamento è già in corso: a fine collegamento si ricollega). Con il
// server di questo Mac e dei giri in corso, prima si chiede.
async function riavvia() {
	if (stato.server) {
		const giri = await giriInCorso();
		const testo = `Ci sono ${giri} giri in corso: riavviando il server si interrompono e potrai riprovarli. Riavvio lo stesso?`;
		// Il foglio sulla finestra delle impostazioni; se è chiusa, su quella di ai-company.
		const finestra = stato.impostazioni?.isDestroyed() ? null : stato.impostazioni;
		if (giri > 0 && !(await conferma(testo, { pulsante: "Riavvia", finestra }))) return { riavviato: false };
	}
	await collega({ diNuovo: true });
	return { riavviato: true };
}

async function scegliCartella() {
	const { canceled, filePaths } = await dialog.showOpenDialog(stato.impostazioni, {
		title: "La cartella del repository",
		buttonLabel: "Scegli",
		properties: ["openDirectory"]
	});
	return canceled || !filePaths?.length ? null : filePaths[0];
}

function rispondiAlleImpostazioni() {
	const gestori = {
		leggi: letturaImpostazioni,
		salva: salvaImpostazioni,
		scegliCartella,
		riavvia
	};
	for (const [nome, gestore] of Object.entries(gestori)) {
		ipcMain.handle(`impostazioni:${nome}`, (evento, ...argomenti) => {
			if (!dalleImpostazioni(evento)) throw new Error("Richiesta non ammessa");
			return gestore(...argomenti);
		});
	}
}

// L'uscita (lib/uscita.gestoreUscita): conferma se ci sono giri (solo con il
// server di questo Mac: un server remoto continua senza l'app), poi lo
// spegnimento ordinato del server, poi l'app.
const esci = gestoreUscita({
	serverAcceso: () => Boolean(stato.server),
	giriInCorso,
	conferma,
	spegni: async () => {
		stato.uscendo = true;
		// Un server ancora in partenza: si aspetta la fine (al più 30 s) e lo si spegne.
		if (stato.avvio) await stato.avvio.then(server => server.ferma()).catch(() => {});
		await fermaServer();
	},
	termina: () => {
		stato.uscitaConfermata = true;
		app.quit();
		// Un dialogo ancora aperto può trattenere app.quit(): dopo 5 s si esce comunque.
		setTimeout(() => app.exit(0), 5000).unref();
	}
});

function principale() {
	// I log dell'app: ~/Library/Logs/ai-company-app (AI_COMPANY_LOGS per le
	// prove). Qui, dopo il blocco della seconda istanza: setAppLogsPath crea la
	// cartella, e una seconda istanza esce senza toccare nulla.
	app.setAppLogsPath(process.env.AI_COMPANY_LOGS || path.join(app.getPath("home"), "Library", "Logs", "ai-company-app"));
	app.on("second-instance", () => {
		stato.secondeIstanze += 1;
		stato.vista?.mostra();
	});
	// Clic sull'icona del Dock con la finestra nascosta.
	app.on("activate", () => stato.vista?.mostra());
	// Senza finestre l'app resta accesa, nella barra dei menu.
	app.on("window-all-closed", () => {});
	// Cmd+Q, «Esci», ma anche SIGTERM, SIGINT (Ctrl+C nel terminale) e lo
	// spegnimento del Mac: Electron li trasforma tutti in before-quit (i
	// process.on("SIGTERM") di Node qui non arrivano). Una seconda richiesta con
	// la domanda aperta esce senza aspettarla (lib/uscita.gestoreUscita).
	app.on("before-quit", evento => {
		if (stato.uscitaConfermata) return;
		evento.preventDefault();
		esci({ chiedi: true });
	});

	app.whenReady().then(() => {
		rispondiAlleImpostazioni();
		stato.vista = finestre.crea({
			BrowserWindow,
			shell,
			azioni: { riprova, impostazioni: apriImpostazioni },
			puoChiudere: () => stato.uscitaConfermata,
			// Aperta dal login: resta nella barra finché non la si chiede.
			nascosta: pannello.apertaAlLogin(app.getLoginItemSettings())
		});
		creaBarra();
		const collegato = collega();
		// Primo avvio con «Questo Mac» e senza repository: le impostazioni, una
		// volta (il file scritto qui non le fa riaprire), sopra la finestra.
		if (stato.primoAvvio) {
			const dir = cartellaApp();
			const valori = impostazioni.leggi(dir);
			impostazioni.salva(dir, {});
			if (valori.modo === "locale" && valori.repository === "") collegato.finally(apriImpostazioni);
		}
	});
}

// Una sola istanza: la seconda esce subito (senza server) e la prima mostra la finestra.
if (app.requestSingleInstanceLock()) principale();
else app.quit();
