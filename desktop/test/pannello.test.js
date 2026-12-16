"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
	soloCampi,
	controllaIndirizzo,
	normalizzaIndirizzo,
	origine,
	daRiavviare,
	suggerimento,
	SUGGERIMENTO,
	conAvvioDelSistema,
	avvioDaCambiare,
	apertaAlLogin,
	testoNode
} = require("../lib/pannello");
const { indirizzoValido } = require("../lib/impostazioni");

const partenza = { modo: "locale", indirizzo: "", repository: "", avvioAlLogin: false, claude: "", codex: "" };

test("soloCampi tiene i sei campi e scarta il resto", () => {
	assert.deepEqual(soloCampi({ modo: "server", altro: 1, __proto__: { x: 1 }, claude: "/c", codex: "/x" }), {
		modo: "server",
		claude: "/c",
		codex: "/x"
	});
	assert.deepEqual(soloCampi(null), {});
	assert.deepEqual(soloCampi("testo"), {});
});

test("un indirizzo scritto male non passa, anche con «Questo Mac»", () => {
	assert.deepEqual(controllaIndirizzo({ modo: "locale", indirizzo: "http://example.com" }, indirizzoValido), {
		indirizzo: "L'indirizzo deve cominciare con https://"
	});
	assert.match(controllaIndirizzo({ indirizzo: "ftp://x.it" }, indirizzoValido).indirizzo, /https:\/\//);
	assert.deepEqual(controllaIndirizzo({ indirizzo: "https://ai.esempio.it" }, indirizzoValido), {});
	// vuoto con «Questo Mac» va bene; con «Un server» lo rifiuta impostazioni.salva
	assert.deepEqual(controllaIndirizzo({ modo: "locale", indirizzo: "  " }, indirizzoValido), {});
	assert.deepEqual(controllaIndirizzo({}, indirizzoValido), {});
});

test("daRiavviare: modo, repository, claude e codex; l'indirizzo solo con «Un server»", () => {
	assert.equal(daRiavviare(partenza, { ...partenza }), false);
	assert.equal(daRiavviare(partenza, { ...partenza, avvioAlLogin: true }), false);
	assert.equal(daRiavviare(partenza, { ...partenza, repository: "/r" }), true);
	assert.equal(daRiavviare(partenza, { ...partenza, claude: "/c" }), true);
	assert.equal(daRiavviare(partenza, { ...partenza, codex: "/x" }), true);
	assert.equal(daRiavviare(partenza, { ...partenza, indirizzo: "https://a.it" }), false);
	const server = { ...partenza, modo: "server", indirizzo: "https://a.it" };
	assert.equal(daRiavviare(partenza, server), true);
	assert.equal(daRiavviare(server, { ...server, indirizzo: "https://b.it" }), true);
	assert.equal(daRiavviare(server, { ...server }), false);
});

test("il suggerimento del primo avvio: solo con «Questo Mac» e senza repository", () => {
	assert.equal(SUGGERIMENTO, "Scegli la cartella del repository del sito (bg_qr-codes); puoi farlo anche dopo");
	assert.equal(suggerimento({ primoAvvio: true, valori: partenza }), SUGGERIMENTO);
	assert.equal(suggerimento({ primoAvvio: false, valori: partenza }), "");
	assert.equal(suggerimento({ primoAvvio: true, valori: { ...partenza, repository: "/r" } }), "");
	assert.equal(suggerimento({ primoAvvio: true, valori: { ...partenza, modo: "server" } }), "");
});

test("normalizzaIndirizzo tiene solo l'origine: niente percorso, query o frammento", () => {
	assert.deepEqual(normalizzaIndirizzo({ modo: "server", indirizzo: " https://ai.esempio.it/x/y?a=1#b " }), {
		modo: "server",
		indirizzo: "https://ai.esempio.it"
	});
	assert.equal(normalizzaIndirizzo({ indirizzo: "https://ai.esempio.it/?a" }).indirizzo, "https://ai.esempio.it");
	assert.equal(normalizzaIndirizzo({ indirizzo: "http://127.0.0.1:4801/" }).indirizzo, "http://127.0.0.1:4801");
	assert.equal(normalizzaIndirizzo({ indirizzo: "HTTPS://AI.Esempio.IT:443/" }).indirizzo, "https://ai.esempio.it");
	// vuoto, non valido o assente: com'è (lo controllano controllaIndirizzo e impostazioni.salva)
	assert.deepEqual(normalizzaIndirizzo({ indirizzo: "" }), { indirizzo: "" });
	assert.deepEqual(normalizzaIndirizzo({ indirizzo: "non un indirizzo" }), { indirizzo: "non un indirizzo" });
	assert.deepEqual(normalizzaIndirizzo({ modo: "locale" }), { modo: "locale" });
});

test("origine di un indirizzo già salvato (anche scritto a mano con un percorso)", () => {
	assert.equal(origine("https://ai.esempio.it/x?a#b"), "https://ai.esempio.it");
	assert.equal(origine("http://127.0.0.1:4801"), "http://127.0.0.1:4801");
	assert.equal(origine("rotto"), null);
	assert.equal(origine(""), null);
});

// «Avvia al login» lo decide il sistema: si può spegnere da Impostazioni di
// Sistema senza passare dall'app, e la casella non deve mentire.
test("conAvvioDelSistema: la casella dice quello che dice il sistema", () => {
	assert.deepEqual(conAvvioDelSistema({ ...partenza, avvioAlLogin: true }, { openAtLogin: false }), partenza);
	assert.equal(conAvvioDelSistema(partenza, { openAtLogin: true }).avvioAlLogin, true);
});

test("avvioDaCambiare confronta con il sistema, non con il file", () => {
	// Nel file era acceso, il sistema l'ha spento, l'utente lo riaccende.
	assert.equal(avvioDaCambiare({ avvioAlLogin: true }, { openAtLogin: false }), true);
	assert.equal(avvioDaCambiare({ avvioAlLogin: false }, { openAtLogin: true }), true);
	assert.equal(avvioDaCambiare({ avvioAlLogin: true }, { openAtLogin: true }), false);
	assert.equal(avvioDaCambiare({ avvioAlLogin: false }, {}), false);
});

test("apertaAlLogin: aperta dal login o come nascosta", () => {
	assert.equal(apertaAlLogin({ wasOpenedAtLogin: true }), true);
	assert.equal(apertaAlLogin({ wasOpenedAsHidden: true }), true);
	assert.equal(apertaAlLogin({ wasOpenedAtLogin: false, openAtLogin: true }), false);
	assert.equal(apertaAlLogin({}), false);
	assert.equal(apertaAlLogin(undefined), false);
});

test("testoNode: trovato, oppure cosa non funzionerà", () => {
	assert.equal(testoNode("/u/.nvm/versions/node/v24/bin/node"), "Trovato: /u/.nvm/versions/node/v24/bin/node");
	assert.equal(
		testoNode(null),
		"Non trovo node nel PATH di login: lo sviluppatore e il browser degli agenti non funzioneranno. Installa Node (https://nodejs.org) e riavvia l'app"
	);
});
