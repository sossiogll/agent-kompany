"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { menuDa } = require("../lib/barra");

const org = (extra) => ({ id: "o1", nome: "Acme", ruolo: "amministratore", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [], ...extra });
const etichette = (m) => m.voci.map((v) => v.etichetta);

test("titolo vuoto con zero e zero", () => {
	assert.equal(menuDa({ orgs: [org()] }, { accesso: true }).titolo, "");
	assert.equal(menuDa({ orgs: [] }, { accesso: true }).titolo, "");
});

test("titolo con i numeri sommati sulle organizzazioni", () => {
	const r = { orgs: [org({ alLavoro: 2, daDecidere: [{ id: "a", titolo: "A" }] }), org({ id: "o2", nome: "Beta", alLavoro: 1, daDecidere: [{ id: "b", titolo: "B" }, { id: "c", titolo: "C" }] })] };
	assert.equal(menuDa(r, { accesso: true }).titolo, "3 al lavoro · 3 per te");
});

test("le uscite da pubblicare contano fra «per te»", () => {
	const uscite = [{ id: "u1", campagna: "QR", canale: "linkedin", account: "BG", data: "2026-11-24", ora: "10:30" }, { id: "u2", campagna: "QR", canale: "facebook", account: "BG", data: "2026-11-24", ora: null }];
	const r = { orgs: [org({ daDecidere: [{ id: "a", titolo: "A" }], daPubblicare: uscite })] };
	const m = menuDa(r, { accesso: true });
	assert.equal(m.titolo, "0 al lavoro · 3 per te");
	assert.equal(m.voci[0].etichetta, "Acme: 0 al lavoro, 3 per te");
});

test("titolo con un solo numero diverso da zero", () => {
	assert.equal(menuDa({ orgs: [org({ alLavoro: 1 })] }, { accesso: true }).titolo, "1 al lavoro · 0 per te");
});

test("voci in ordine per un amministratore", () => {
	const m = menuDa({ orgs: [org({ alLavoro: 2, daDecidere: [{ id: "a", titolo: "A" }] })] }, { accesso: true });
	assert.deepEqual(etichette(m), ["Acme: 2 al lavoro, 1 per te", "Ferma Acme", "Apri ai-company", "Impostazioni dell'app…", "Esci"]);
	assert.deepEqual(m.voci[0].azione, { tipo: "apri", orgId: "o1" });
	assert.deepEqual(m.voci[1].azione, { tipo: "pausa", orgId: "o1", pausa: true });
	assert.deepEqual(m.voci[2].azione, { tipo: "apri" });
	assert.deepEqual(m.voci[3].azione, { tipo: "impostazioni" });
	assert.deepEqual(m.voci[4].azione, { tipo: "esci" });
});

test("Riprendi se l'organizzazione è in pausa", () => {
	const m = menuDa({ orgs: [org({ pausa: true })] }, { accesso: true });
	assert.equal(m.voci[1].etichetta, "Riprendi Acme");
	assert.deepEqual(m.voci[1].azione, { tipo: "pausa", orgId: "o1", pausa: false });
});

test("Ferma e Riprendi solo per gli amministratori", () => {
	const m = menuDa({ orgs: [org({ ruolo: "membro" })] }, { accesso: true });
	assert.deepEqual(etichette(m), ["Acme: 0 al lavoro, 0 per te", "Apri ai-company", "Impostazioni dell'app…", "Esci"]);
});

test("più organizzazioni: righe raggruppate per organizzazione", () => {
	const m = menuDa({ orgs: [org(), org({ id: "o2", nome: "Beta", ruolo: "membro" })] }, { accesso: true });
	assert.deepEqual(etichette(m).slice(0, 3), ["Acme: 0 al lavoro, 0 per te", "Ferma Acme", "Beta: 0 al lavoro, 0 per te"]);
	assert.deepEqual(m.voci[2].azione, { tipo: "apri", orgId: "o2" });
});

test("riepilogo null → voci di Accedi e titolo vuoto", () => {
	const m = menuDa(null, { accesso: true });
	assert.equal(m.titolo, "");
	assert.deepEqual(etichette(m), ["Accedi", "Apri ai-company", "Esci"]);
	assert.deepEqual(m.voci[0].azione, { tipo: "apri" });
	assert.deepEqual(m.voci[2].azione, { tipo: "esci" });
});

test("senza accesso → voci di Accedi anche con un riepilogo", () => {
	const m = menuDa({ orgs: [org({ alLavoro: 4 })] }, { accesso: false });
	assert.equal(m.titolo, "");
	assert.deepEqual(etichette(m), ["Accedi", "Apri ai-company", "Esci"]);
});

const { menuSenzaServer } = require("../lib/barra");

test("senza server: le voci fisse, con il motivo in testa se c'è", () => {
	const senza = menuSenzaServer();
	assert.equal(senza.titolo, "");
	assert.deepEqual(etichette(senza), ["Apri ai-company", "Impostazioni dell'app…", "Esci"]);
	const giu = menuSenzaServer("Il server non risponde: https://ai.esempio.it");
	assert.deepEqual(etichette(giu), [
		"Il server non risponde: https://ai.esempio.it",
		"Apri ai-company",
		"Impostazioni dell'app…",
		"Esci"
	]);
	// il motivo è solo testo: nessuna azione
	assert.equal(giu.voci[0].azione, null);
});
