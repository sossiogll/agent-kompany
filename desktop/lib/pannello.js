"use strict";

// Le regole della finestra «Impostazioni dell'app»: quali campi passano, quando
// un indirizzo non si salva, quando il collegamento va riavviato.

const CAMPI = ["modo", "indirizzo", "repository", "avvioAlLogin", "claude", "codex"];

const SUGGERIMENTO = "Scegli la cartella del repository del sito (bg_qr-codes); puoi farlo anche dopo";

// Solo i campi delle impostazioni, e solo quelli dell'oggetto stesso.
function soloCampi(parziali) {
	const campi = {};
	if (!parziali || typeof parziali !== "object") return campi;
	for (const campo of CAMPI) {
		if (Object.hasOwn(parziali, campo)) campi[campo] = parziali[campo];
	}
	return campi;
}

// Un indirizzo scritto non si salva se non va bene, anche con «Questo Mac»:
// il messaggio va accanto al campo. Vuoto va bene (con «Un server» lo rifiuta
// impostazioni.salva).
function controllaIndirizzo(campi, indirizzoValido) {
	const { indirizzo } = campi;
	if (typeof indirizzo !== "string" || indirizzo.trim() === "") return {};
	const messaggio = indirizzoValido(indirizzo);
	return messaggio === null ? {} : { indirizzo: messaggio };
}

// L'origine di un indirizzo (schema, host, porta), o null se non è un URL.
// Il server vuole quella nell'Origin, e le API stanno sotto /api della radice.
function origine(indirizzo) {
	try {
		const { origin } = new URL(String(indirizzo).trim());
		return origin && origin !== "null" ? origin : null;
	} catch {
		return null;
	}
}

// Un indirizzo valido si salva come origine: un percorso, una query o un
// frammento (https://ai.esempio.it/x?a) renderebbero sbagliati l'Origin della
// pausa e ${indirizzo}/api/riepilogo. Gli altri valori restano com'erano.
function normalizzaIndirizzo(campi) {
	if (typeof campi.indirizzo !== "string" || campi.indirizzo.trim() === "") return campi;
	const radice = origine(campi.indirizzo);
	return radice ? { ...campi, indirizzo: radice } : campi;
}

// Il collegamento (e il server locale) va riavviato se cambia ciò che decide
// dove collegarsi o come parte il server.
function daRiavviare(prima, dopo) {
	if (prima.modo !== dopo.modo) return true;
	if (prima.repository !== dopo.repository || prima.claude !== dopo.claude) return true;
	if (prima.codex !== dopo.codex) return true;
	return dopo.modo === "server" && prima.indirizzo !== dopo.indirizzo;
}

function suggerimento({ primoAvvio, valori }) {
	return primoAvvio && valori.modo === "locale" && valori.repository === "" ? SUGGERIMENTO : "";
}

// «Avvia al login» come lo vede il sistema (app.getLoginItemSettings()): si
// spegne anche da Impostazioni di Sistema, e allora il file mentirebbe.
function conAvvioDelSistema(valori, sistema) {
	return { ...valori, avvioAlLogin: Boolean(sistema?.openAtLogin) };
}

// L'elemento di login va cambiato se la scelta salvata è diversa dal sistema.
function avvioDaCambiare(dopo, sistema) {
	return Boolean(dopo.avvioAlLogin) !== Boolean(sistema?.openAtLogin);
}

// L'app aperta dal login (macOS): la finestra resta nascosta, c'è la barra.
function apertaAlLogin(sistema) {
	return Boolean(sistema?.wasOpenedAtLogin || sistema?.wasOpenedAsHidden);
}

const MESSAGGIO_NODE =
	"Non trovo node nel PATH di login: lo sviluppatore e il browser degli agenti non funzioneranno. Installa Node (https://nodejs.org) e riavvia l'app";

// La riga sotto «node», e l'avviso nella finestra all'avvio.
function testoNode(node) {
	return node ? `Trovato: ${node}` : MESSAGGIO_NODE;
}

module.exports = {
	CAMPI,
	SUGGERIMENTO,
	soloCampi,
	controllaIndirizzo,
	origine,
	normalizzaIndirizzo,
	daRiavviare,
	suggerimento,
	conAvvioDelSistema,
	avvioDaCambiare,
	apertaAlLogin,
	MESSAGGIO_NODE,
	testoNode
};
