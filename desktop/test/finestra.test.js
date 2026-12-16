"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");
const {
	PAGINA_ERRORE,
	opzioniFinestra,
	primaPagina,
	stessaOrigine,
	queryErrore,
	azioneErrore,
	esterno,
	decidiNavigazione,
	crea
} = require("../lib/finestra");

test("la finestra del server: isolata, senza node, in sandbox, senza preload", () => {
	const opzioni = opzioniFinestra();
	assert.equal(opzioni.webPreferences.contextIsolation, true);
	assert.equal(opzioni.webPreferences.nodeIntegration, false);
	assert.equal(opzioni.webPreferences.sandbox, true);
	assert.equal("preload" in opzioni.webPreferences, false);
	assert.equal(opzioni.show, false);
});

test("primaPagina: senza proprietario apre «Crea il proprietario» con il codice", () => {
	const url = primaPagina({
		base: "http://127.0.0.1:5123",
		codice: "ab".repeat(16),
		stato: { status: 200, corpo: { proprietario: false } }
	});
	assert.equal(url, `http://127.0.0.1:5123/crea-proprietario?codice=${"ab".repeat(16)}`);
});

test("primaPagina: con un proprietario, o senza la rotta, apre /", () => {
	const base = "http://127.0.0.1:5123";
	assert.equal(primaPagina({ base, codice: "c", stato: { status: 200, corpo: { proprietario: true } } }), `${base}/`);
	assert.equal(primaPagina({ base, codice: "c", stato: { status: 404, corpo: null } }), `${base}/`);
	assert.equal(primaPagina({ base, codice: "c", stato: { status: 401, corpo: null } }), `${base}/`);
	assert.equal(primaPagina({ base, codice: "c", stato: null }), `${base}/`);
	// un server remoto: il codice non c'è
	assert.equal(primaPagina({ base: "https://ai.esempio.it", codice: null, stato: { status: 200, corpo: { proprietario: false } } }), "https://ai.esempio.it/");
});

test("primaPagina: un indirizzo con la barra finale non la raddoppia", () => {
	assert.equal(primaPagina({ base: "https://ai.esempio.it/", codice: null, stato: null }), "https://ai.esempio.it/");
});

test("stessaOrigine confronta schema, host e porta", () => {
	assert.equal(stessaOrigine("http://127.0.0.1:5123/org/x", "http://127.0.0.1:5123"), true);
	assert.equal(stessaOrigine("http://127.0.0.1:5124/", "http://127.0.0.1:5123"), false);
	assert.equal(stessaOrigine("https://evil.example/", "http://127.0.0.1:5123"), false);
	assert.equal(stessaOrigine("non un url", "http://127.0.0.1:5123"), false);
	assert.equal(stessaOrigine("http://127.0.0.1:5123/", null), false);
});

test("queryErrore: messaggio e log senza segreti", () => {
	const query = queryErrore({
		messaggio: "Il server non risponde: https://ai.esempio.it/?chiave=segreta",
		righe: ["uno", "Bacheca: http://127.0.0.1:1/api/session?chiave=segreta", "\u001b[31mdue\u001b[39m"]
	});
	assert.equal(query.messaggio, "Il server non risponde: https://ai.esempio.it/?chiave=…");
	assert.equal(query.log, "uno\ndue");
});

test("queryErrore senza righe", () => {
	assert.deepEqual(queryErrore({ messaggio: "x" }), { messaggio: "x", log: "" });
});

test("azioneErrore riconosce i pulsanti della pagina d'errore", () => {
	const pagina = pathToFileURL(PAGINA_ERRORE).href;
	assert.equal(azioneErrore(`${pagina}?azione=riprova`), "riprova");
	assert.equal(azioneErrore(`${pagina}?azione=impostazioni`), "impostazioni");
	assert.equal(azioneErrore(`${pagina}?azione=altro`), null);
	assert.equal(azioneErrore(`${pagina}?messaggio=x`), null);
	assert.equal(azioneErrore("http://127.0.0.1:5123/?azione=riprova"), null);
	assert.equal(azioneErrore(`${pathToFileURL(path.join("/tmp", "errore.html")).href}?azione=riprova`), null);
	assert.equal(azioneErrore("non un url"), null);
});

test("decidiNavigazione: la stessa origine si apre, le altre no", () => {
	const base = "http://127.0.0.1:5123";
	assert.equal(decidiNavigazione({ url: `${base}/org/x`, base }), "consenti");
	// una navigazione o un redirect verso un altro sito: nel browser
	assert.equal(decidiNavigazione({ url: "https://evil.example/", base }), "esterno");
	assert.equal(decidiNavigazione({ url: "http://127.0.0.1:5124/", base }), "esterno");
	assert.equal(decidiNavigazione({ url: "file:///etc/passwd", base }), "blocca");
	assert.equal(decidiNavigazione({ url: "javascript:alert(1)", base }), "blocca");
	// senza un server aperto (la pagina d'errore) niente si apre nella finestra
	assert.equal(decidiNavigazione({ url: `${base}/`, base: null }), "esterno");
});

test("decidiNavigazione nei sotto-frame: stessa origine o pagine vuote, gli altri bloccati", () => {
	const base = "http://127.0.0.1:5123";
	assert.equal(decidiNavigazione({ url: `${base}/x`, base, sottoFrame: true }), "consenti");
	assert.equal(decidiNavigazione({ url: "about:blank", base, sottoFrame: true }), "consenti");
	assert.equal(decidiNavigazione({ url: "about:srcdoc", base, sottoFrame: true }), "consenti");
	// un iframe non apre il browser da solo
	assert.equal(decidiNavigazione({ url: "https://evil.example/", base, sottoFrame: true }), "blocca");
	assert.equal(decidiNavigazione({ url: "data:text/html,x", base, sottoFrame: true }), "blocca");
	assert.equal(decidiNavigazione({ url: "about:blank", base }), "blocca");
});

test("esterno: solo http e https si aprono nel browser", () => {
	assert.equal(esterno("https://docs.claude.com/claude-code"), true);
	assert.equal(esterno("http://example.com/"), true);
	assert.equal(esterno("file:///etc/passwd"), false);
	assert.equal(esterno("javascript:alert(1)"), false);
	assert.equal(esterno("non un url"), false);
});

// Una BrowserWindow finta: registra i caricamenti e se è visibile.
function finestraFinta() {
	const contenuti = new EventEmitter();
	contenuti.setWindowOpenHandler = () => {};
	contenuti.session = { setPermissionRequestHandler: () => {} };
	contenuti.stop = () => {};
	contenuti.url = "";
	contenuti.getURL = () => contenuti.url;
	class Finestra extends EventEmitter {
		constructor() {
			super();
			this.webContents = contenuti;
			this.caricati = [];
			this.visibile = false;
		}
		loadFile(file, opzioni) {
			this.caricati.push({ file, query: opzioni?.query });
			contenuti.url = pathToFileURL(file).href;
			return Promise.resolve();
		}
		loadURL(url) {
			this.caricati.push({ url });
			contenuti.url = url;
			return Promise.resolve();
		}
		isDestroyed() {
			return false;
		}
		isMinimized() {
			return false;
		}
		isVisible() {
			return this.visibile;
		}
		show() {
			this.visibile = true;
		}
		hide() {
			this.visibile = false;
		}
		focus() {}
		restore() {}
	}
	return Finestra;
}

function creaFinta(opzioni = {}) {
	const BrowserWindow = finestraFinta();
	return crea({
		BrowserWindow,
		shell: { openExternal: () => {} },
		azioni: { riprova: () => {}, impostazioni: () => {} },
		puoChiudere: () => false,
		...opzioni
	});
}

const pausa = () => new Promise(resolve => setImmediate(resolve));

test("il processo della pagina che muore: la pagina d'errore con «Riprova», mai una finestra bianca", async () => {
	const vista = creaFinta();
	await vista.apri("http://127.0.0.1:5123/", "http://127.0.0.1:5123");
	vista.finestra.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 11 });
	await pausa();
	const ultimo = vista.finestra.caricati.at(-1);
	assert.equal(ultimo.file, PAGINA_ERRORE);
	assert.match(ultimo.query.messaggio, /La pagina di ai-company si è chiusa all'improvviso \(crashed\)/);
	assert.equal(vista.finestra.visibile, true);
	// «Riprova» funziona dalla pagina d'errore.
	let riprova = 0;
	const altra = creaFinta({ azioni: { riprova: () => (riprova += 1), impostazioni: () => {} } });
	altra.finestra.webContents.emit("render-process-gone", {}, { reason: "oom" });
	await pausa();
	altra.finestra.webContents.emit("will-navigate", {
		url: `${pathToFileURL(PAGINA_ERRORE).href}?azione=riprova`,
		preventDefault: () => {}
	});
	assert.equal(riprova, 1);
});

test("render-process-gone con clean-exit (la finestra che si chiude) non è un errore", async () => {
	const vista = creaFinta();
	await vista.apri("http://127.0.0.1:5123/", "http://127.0.0.1:5123");
	vista.finestra.webContents.emit("render-process-gone", {}, { reason: "clean-exit", exitCode: 0 });
	await pausa();
	assert.equal(vista.finestra.caricati.length, 1);
});

test("aperta al login: la finestra resta nascosta finché non la si chiede", async () => {
	const vista = creaFinta({ nascosta: true });
	await vista.apri("http://127.0.0.1:5123/", "http://127.0.0.1:5123");
	assert.equal(vista.finestra.visibile, false);
	assert.equal(vista.finestra.caricati.at(-1).url, "http://127.0.0.1:5123/");
	// La barra, il Dock o una seconda istanza la mostrano; da lì si comporta come sempre.
	vista.mostra();
	assert.equal(vista.finestra.visibile, true);
	vista.finestra.hide();
	await vista.apri("http://127.0.0.1:5123/o/x/dashboard", "http://127.0.0.1:5123");
	assert.equal(vista.finestra.visibile, true);
});

test("aperta al login: un errore la mostra comunque", async () => {
	const vista = creaFinta({ nascosta: true });
	await vista.errore({ messaggio: "Il server si è fermato (codice 1)" });
	assert.equal(vista.finestra.visibile, true);
});

test("senza login la finestra si mostra appena apre il server", async () => {
	const vista = creaFinta();
	await vista.apri("http://127.0.0.1:5123/", "http://127.0.0.1:5123");
	assert.equal(vista.finestra.visibile, true);
});
