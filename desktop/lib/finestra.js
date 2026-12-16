"use strict";

// La finestra di ai-company: apre il server (locale o remoto) oppure la pagina
// d'errore locale. Nessun preload: la pagina del server non vede niente del Mac.

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { righeSicure, senzaSegreti } = require("./server-locale");

const PAGINA_ERRORE = path.join(__dirname, "..", "pagine", "errore.html");
const AZIONI = ["riprova", "impostazioni"];
const ATTESA_MS = 30 * 1000;
// Una navigazione interrotta da un'altra (un redirect del client): non è un errore.
const ERR_ABORTED = -3;

function opzioniFinestra() {
	return {
		width: 1280,
		height: 860,
		minWidth: 720,
		minHeight: 480,
		title: "ai-company",
		// Si mostra quando ha qualcosa da far vedere: il server o l'errore.
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true
		}
	};
}

const senzaBarra = base => String(base).replace(/\/+$/, "");

/**
 * La prima pagina da aprire. `stato` è la risposta di GET /api/accesso/stato
 * ({ status, corpo }) o null. Senza proprietario, e con il codice di avvio
 * (solo il server locale ce l'ha), «Crea il proprietario»; altrimenti /.
 */
function primaPagina({ base, codice, stato }) {
	const radice = senzaBarra(base);
	if (codice && stato?.status === 200 && stato.corpo?.proprietario === false) {
		return `${radice}/crea-proprietario?codice=${encodeURIComponent(codice)}`;
	}
	return `${radice}/`;
}

function origine(url) {
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

function stessaOrigine(url, base) {
	if (!base) return false;
	const una = origine(url);
	return una !== null && una !== "null" && una === origine(base);
}

function esterno(url) {
	try {
		return ["http:", "https:"].includes(new URL(url).protocol);
	} catch {
		return false;
	}
}

/**
 * Una navigazione (o un redirect del server) nella finestra:
 * - "consenti": la stessa origine del server aperto; in un sotto-frame anche
 *   about:blank e about:srcdoc;
 * - "esterno": un altro sito http o https, che si apre nel browser (solo per
 *   il frame principale: un iframe non apre il browser da solo);
 * - "blocca": tutto il resto (file:, javascript:, data:…).
 */
function decidiNavigazione({ url, base, sottoFrame = false }) {
	if (stessaOrigine(url, base)) return "consenti";
	if (sottoFrame) return ["about:blank", "about:srcdoc"].includes(url) ? "consenti" : "blocca";
	return esterno(url) ? "esterno" : "blocca";
}

// La query della pagina d'errore: il messaggio e le ultime righe del log, senza segreti.
function queryErrore({ messaggio, righe = [] }) {
	return { messaggio: senzaSegreti(messaggio), log: righeSicure(righe).join("\n") };
}

// Il pulsante premuto nella pagina d'errore: i link portano a errore.html?azione=….
function azioneErrore(url) {
	let indirizzo;
	try {
		indirizzo = new URL(url);
	} catch {
		return null;
	}
	if (indirizzo.protocol !== "file:") return null;
	if (indirizzo.pathname !== pathToFileURL(PAGINA_ERRORE).pathname) return null;
	const azione = indirizzo.searchParams.get("azione");
	return AZIONI.includes(azione) ? azione : null;
}

/**
 * Crea la finestra. `azioni` riceve i pulsanti della pagina d'errore
 * ({ riprova(), impostazioni() }); `puoChiudere()` dice se la chiusura è vera
 * (l'uscita dall'app) o se la finestra va solo nascosta. `nascosta`: l'app è
 * partita al login, e il server aperto non mostra la finestra finché non la
 * si chiede con mostra() (barra, Dock, seconda istanza); un errore sì.
 * → { finestra, apri(url, base), errore({ messaggio, righe }), mostra() }
 */
function crea({ BrowserWindow, shell, azioni, puoChiudere, nascosta = false }) {
	const finestra = new BrowserWindow(opzioniFinestra());
	const contenuti = finestra.webContents;
	let base = null;
	// Durante apri() gli errori di caricamento li gestisce apri.
	let caricando = false;
	let trattenuta = nascosta;

	// Chiudere la finestra la nasconde: il server e gli agenti restano accesi.
	finestra.on("close", evento => {
		if (puoChiudere()) return;
		evento.preventDefault();
		finestra.hide();
	});

	contenuti.setWindowOpenHandler(({ url }) => {
		if (esterno(url)) shell.openExternal(url);
		return { action: "deny" };
	});

	// Lo stesso controllo per navigazioni, redirect del server (una pagina della
	// stessa origine che rimanda altrove non fa scattare will-navigate) e
	// sotto-frame.
	const controlla = (evento, { sottoFrame = false } = {}) => {
		const decisione = decidiNavigazione({ url: evento.url, base, sottoFrame });
		if (decisione === "consenti") return;
		evento.preventDefault();
		if (decisione === "esterno") shell.openExternal(evento.url);
	};

	contenuti.on("will-navigate", evento => {
		const azione = azioneErrore(evento.url);
		if (azione) {
			evento.preventDefault();
			// Solo dalla pagina d'errore stessa, non da una pagina del server.
			if (contenuti.getURL().startsWith("file:")) azioni[azione]();
			return;
		}
		controlla(evento);
	});
	contenuti.on("will-redirect", evento => controlla(evento, { sottoFrame: !evento.isMainFrame }));
	// will-navigate è solo per il frame principale: gli iframe passano da qui.
	contenuti.on("will-frame-navigate", evento => {
		if (!evento.isMainFrame) controlla(evento, { sottoFrame: true });
	});

	contenuti.session.setPermissionRequestHandler((_contenuti, permesso, risposta) =>
		risposta(["clipboard-sanitized-write", "fullscreen"].includes(permesso))
	);

	// Il server che smette di rispondere dopo l'apertura (un ricarica, un link).
	contenuti.on("did-fail-load", (_evento, codice, _descrizione, url, principale) => {
		if (caricando || !principale || codice === ERR_ABORTED || !stessaOrigine(url, base)) return;
		errore({ messaggio: `Il server non risponde: ${base}` });
	});

	// Il processo della pagina che muore (memoria, un crash): la finestra
	// resterebbe bianca. clean-exit è la finestra che si chiude.
	contenuti.on("render-process-gone", (_evento, dettagli) => {
		const motivo = dettagli?.reason;
		if (motivo === "clean-exit" || finestra.isDestroyed()) return;
		errore({ messaggio: `La pagina di ai-company si è chiusa all'improvviso (${motivo || "motivo sconosciuto"})` });
	});

	const mostra = () => {
		trattenuta = false;
		if (finestra.isDestroyed()) return;
		if (finestra.isMinimized()) finestra.restore();
		finestra.show();
		finestra.focus();
	};

	function errore({ messaggio, righe }) {
		base = null;
		if (finestra.isDestroyed()) return Promise.resolve();
		return finestra
			.loadFile(PAGINA_ERRORE, { query: queryErrore({ messaggio, righe }) })
			.catch(() => {})
			.then(mostra);
	}

	// Apre una pagina del server; se non si carica entro 30 s, la pagina d'errore.
	async function apri(url, radice) {
		base = senzaBarra(radice);
		let timer;
		const scaduto = new Promise((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error("tempo scaduto")), ATTESA_MS);
		});
		caricando = true;
		try {
			await Promise.race([finestra.loadURL(url), scaduto]);
		} catch (motivo) {
			if (motivo?.errno !== ERR_ABORTED && motivo?.code !== "ERR_ABORTED") {
				contenuti.stop();
				return errore({ messaggio: `Il server non risponde: ${radice}` });
			}
		} finally {
			caricando = false;
			clearTimeout(timer);
		}
		if (!trattenuta) mostra();
	}

	return { finestra, apri, errore, mostra };
}

module.exports = {
	PAGINA_ERRORE,
	opzioniFinestra,
	primaPagina,
	stessaOrigine,
	esterno,
	decidiNavigazione,
	queryErrore,
	azioneErrore,
	crea
};
