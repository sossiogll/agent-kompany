"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { leggi, salva, indirizzoValido } = require("../lib/impostazioni");

const PARTENZA = { modo: "locale", indirizzo: "", repository: "", avvioAlLogin: false, claude: "", codex: "" };

function cartella() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "aic-impostazioni-"));
}

test("senza file torna il valore di partenza", () => {
	assert.deepEqual(leggi(cartella()), PARTENZA);
});

test("un file con un campo non valido riporta quel campo alla partenza", () => {
	const dir = cartella();
	fs.writeFileSync(
		path.join(dir, "impostazioni.json"),
		JSON.stringify({ modo: "boh", indirizzo: "https://ai.esempio.it", avvioAlLogin: "si", claude: 5, codex: [] })
	);
	const i = leggi(dir);
	assert.equal(i.modo, "locale");
	assert.equal(i.avvioAlLogin, false);
	assert.equal(i.claude, "");
	assert.equal(i.codex, "");
	assert.equal(i.indirizzo, "https://ai.esempio.it");
});

test("un file rotto viene rinominato .rotto e si riparte dal valore di partenza", () => {
	const dir = cartella();
	fs.writeFileSync(path.join(dir, "impostazioni.json"), "{non e json");
	assert.deepEqual(leggi(dir), PARTENZA);
	assert.equal(fs.existsSync(path.join(dir, "impostazioni.json")), false);
	assert.equal(fs.readFileSync(path.join(dir, "impostazioni.json.rotto"), "utf8"), "{non e json");
});

test("un file che non è un oggetto conta come rotto", () => {
	const dir = cartella();
	fs.writeFileSync(path.join(dir, "impostazioni.json"), "[1,2]");
	assert.deepEqual(leggi(dir), PARTENZA);
	assert.equal(fs.existsSync(path.join(dir, "impostazioni.json.rotto")), true);
});

test("salva scrive i campi e leggi li rilegge", () => {
	const dir = cartella();
	const r = salva(dir, { repository: "/Users/io/progetto", avvioAlLogin: true });
	assert.deepEqual(r, { ok: true, errori: {} });
	assert.deepEqual(leggi(dir), { ...PARTENZA, repository: "/Users/io/progetto", avvioAlLogin: true });
});

test("salva scrive il percorso di codex, senza spazi intorno, e tiene quello di claude", () => {
	const dir = cartella();
	salva(dir, { claude: "/opt/claude" });
	assert.deepEqual(salva(dir, { codex: "  /opt/homebrew/bin/codex " }), { ok: true, errori: {} });
	assert.deepEqual(leggi(dir), { ...PARTENZA, claude: "/opt/claude", codex: "/opt/homebrew/bin/codex" });
});

test("un percorso di codex che non è un testo non si salva", () => {
	const dir = cartella();
	assert.deepEqual(salva(dir, { codex: 5 }), { ok: false, errori: { codex: "Deve essere un testo" } });
	assert.equal(fs.existsSync(path.join(dir, "impostazioni.json")), false);
});

test("salva tiene i campi non passati", () => {
	const dir = cartella();
	salva(dir, { claude: "/opt/claude" });
	salva(dir, { avvioAlLogin: true });
	assert.equal(leggi(dir).claude, "/opt/claude");
});

test("il file è scritto con permessi 0600 e senza temporanei rimasti", () => {
	const dir = cartella();
	salva(dir, { avvioAlLogin: true });
	const modo = fs.statSync(path.join(dir, "impostazioni.json")).mode & 0o777;
	assert.equal(modo, 0o600);
	assert.deepEqual(fs.readdirSync(dir), ["impostazioni.json"]);
});

test("salva crea la cartella se manca", () => {
	const dir = path.join(cartella(), "sotto", "cartella");
	assert.equal(salva(dir, { avvioAlLogin: true }).ok, true);
	assert.equal(leggi(dir).avvioAlLogin, true);
});

test("modo server con indirizzo valido si salva", () => {
	const dir = cartella();
	const r = salva(dir, { modo: "server", indirizzo: "https://ai.esempio.it" });
	assert.equal(r.ok, true);
	assert.equal(leggi(dir).modo, "server");
});

test("modo server con indirizzo non valido non salva e dà il messaggio sul campo", () => {
	const dir = cartella();
	for (const indirizzo of ["http://example.com", "ftp://x", "", "https://"]) {
		const r = salva(dir, { modo: "server", indirizzo });
		assert.equal(r.ok, false, indirizzo);
		assert.equal(typeof r.errori.indirizzo, "string", indirizzo);
		assert.ok(r.errori.indirizzo.length > 0);
	}
	assert.equal(fs.existsSync(path.join(dir, "impostazioni.json")), false);
});

test("modo server senza passare l'indirizzo usa quello già salvato", () => {
	const dir = cartella();
	assert.equal(salva(dir, { modo: "server" }).ok, false);
	salva(dir, { indirizzo: "https://ai.esempio.it" });
	assert.equal(salva(dir, { modo: "server" }).ok, true);
});

test("modo non valido e tipi sbagliati sono errori sul campo", () => {
	const dir = cartella();
	const r = salva(dir, { modo: "altro", avvioAlLogin: "si", repository: 3 });
	assert.equal(r.ok, false);
	assert.ok(r.errori.modo);
	assert.ok(r.errori.avvioAlLogin);
	assert.ok(r.errori.repository);
});

test("indirizzoValido: accetta https e http locale con porta", () => {
	assert.equal(indirizzoValido("https://ai.esempio.it"), null);
	assert.equal(indirizzoValido("http://127.0.0.1:4800"), null);
	assert.equal(indirizzoValido("http://localhost:4800"), null);
});

test("indirizzoValido: rifiuta il resto con un messaggio", () => {
	for (const t of ["http://example.com", "ftp://x", "", "https://", "http://127.0.0.1", "http://localhost", "ai.esempio.it", "https://a b", null, undefined, 5]) {
		assert.equal(typeof indirizzoValido(t), "string", String(t));
	}
});
