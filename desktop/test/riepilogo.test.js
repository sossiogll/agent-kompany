"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { creaControllo, testoAvviso, indirizzoTask, indirizzoUscita, indirizzoAvviso, indirizzoOrg } = require("../lib/riepilogo");

const BASE = "http://127.0.0.1:4801";
const org = extra => ({ id: "o1", nome: "Acme", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [], ...extra });
const etichette = menu => menu.voci.map(v => v.etichetta);

const risposta = (status, corpo) => ({ status, ok: status >= 200 && status < 300, json: async () => corpo });

// Un fetch finto: risponde con la coda `risposte` (una funzione, un oggetto o un errore).
function prepara(risposte, { base = BASE } = {}) {
	const chiamate = [];
	const menu = [];
	const avvisi = [];
	let radice = base;
	const controllo = creaControllo({
		base: () => radice,
		fetch: async (url, opzioni) => {
			chiamate.push({ url, opzioni });
			const prossima = risposte.shift();
			if (prossima instanceof Error) throw prossima;
			return prossima;
		},
		mostra: m => menu.push(m),
		notifica: a => avvisi.push(a)
	});
	return { controllo, chiamate, menu, avvisi, cambiaBase: b => (radice = b) };
}

test("riepilogo letto: la barra e, dal secondo giro, gli avvisi nuovi", async () => {
	const primo = { orgs: [org({ alLavoro: 1, daDecidere: [{ id: "t1", titolo: "Uno" }] })] };
	const secondo = {
		orgs: [org({ alLavoro: 1, daDecidere: [{ id: "t1", titolo: "Uno" }, { id: "t2", titolo: "Due" }], inErrore: [{ id: "t3", titolo: "Tre" }] })]
	};
	const p = prepara([risposta(200, primo), risposta(200, secondo), risposta(200, secondo)]);
	assert.equal(await p.controllo.interroga(), "ok");
	assert.equal(p.chiamate[0].url, `${BASE}/api/riepilogo`);
	assert.ok(p.chiamate[0].opzioni.signal, "con un limite di tempo");
	assert.equal(p.menu.at(-1).titolo, "1 al lavoro · 1 per te");
	assert.deepEqual(p.avvisi, [], "al primo giro niente avvisi vecchi");
	await p.controllo.interroga();
	assert.deepEqual(
		p.avvisi.map(a => [a.taskId, a.tipo]),
		[["t2", "decidere"], ["t3", "errore"]]
	);
	await p.controllo.interroga();
	assert.equal(p.avvisi.length, 2, "lo stesso stato non si notifica due volte");
});

test("un'uscita in ritardo che compare dopo il primo giro arriva come avviso e conta in barra", async () => {
	const uscita = { id: "u1", campagna: "QR", canale: "youtube", account: "Canale", data: "2020-01-01", ora: null };
	const primo = { orgs: [org()] };
	const secondo = { orgs: [org({ daPubblicare: [uscita] })] };
	const p = prepara([risposta(200, primo), risposta(200, secondo), risposta(200, secondo)]);
	await p.controllo.interroga();
	await p.controllo.interroga();
	assert.deepEqual(p.avvisi, [{ orgId: "o1", uscitaId: "u1", titolo: "YouTube · Canale", tipo: "pubblicare" }]);
	assert.equal(p.menu.at(-1).titolo, "0 al lavoro · 1 per te");
	await p.controllo.interroga();
	assert.equal(p.avvisi.length, 1);
});

test("401: «Accedi», nessun avviso e niente più richieste fino a riprendi()", async () => {
	const pieno = { orgs: [org({ daDecidere: [{ id: "t1", titolo: "Uno" }] })] };
	const p = prepara([risposta(200, { orgs: [] }), risposta(401, { error: "Accedi per continuare" }), risposta(200, pieno)]);
	await p.controllo.interroga();
	assert.equal(await p.controllo.interroga(), "accedi");
	assert.deepEqual(etichette(p.menu.at(-1)), ["Accedi", "Apri ai-company", "Esci"]);
	assert.equal(p.controllo.sospeso(), true);
	assert.equal(await p.controllo.interroga(), "sospeso");
	assert.equal(await p.controllo.interroga(), "sospeso");
	assert.equal(p.chiamate.length, 2, "nessuna richiesta a ripetizione");
	// Una nuova pagina nella finestra (il login): si riprende. Dopo il 401 il
	// primo giro memorizza e basta: niente avvisi di task già lì.
	assert.equal(await p.controllo.riprendi(), "ok");
	assert.equal(p.controllo.sospeso(), false);
	assert.equal(p.chiamate.length, 3);
	assert.deepEqual(p.avvisi, []);
});

test("errore di rete: «Il server non risponde», e al giro dopo si riprova", async () => {
	const p = prepara([new TypeError("fetch failed"), risposta(200, { orgs: [org({ alLavoro: 2 })] })]);
	assert.equal(await p.controllo.interroga(), "non-risponde");
	assert.deepEqual(etichette(p.menu.at(-1)), [
		`Il server non risponde: ${BASE}`,
		"Apri ai-company",
		"Impostazioni dell'app…",
		"Esci"
	]);
	assert.equal(await p.controllo.interroga(), "ok");
	assert.equal(p.menu.at(-1).titolo, "2 al lavoro · 0 per te");
});

test("una risposta d'errore del server o un corpo rotto valgono come «non risponde»", async () => {
	const rotto = { status: 200, ok: true, json: async () => JSON.parse("<html>") };
	const p = prepara([risposta(502, null), rotto]);
	assert.equal(await p.controllo.interroga(), "non-risponde");
	assert.equal(await p.controllo.interroga(), "non-risponde");
	assert.equal(p.controllo.sospeso(), false);
});

test("senza server (pagina d'errore, avvio): nessuna richiesta, le voci fisse", async () => {
	const p = prepara([], { base: null });
	assert.equal(await p.controllo.interroga(), "senza-server");
	assert.equal(p.chiamate.length, 0);
	assert.deepEqual(etichette(p.menu.at(-1)), ["Apri ai-company", "Impostazioni dell'app…", "Esci"]);
});

test("un giro alla volta; un server cambiato a metà giro non tocca la barra", async () => {
	let lascia;
	const attesa = new Promise(resolve => (lascia = resolve));
	const p = prepara([attesa]);
	const uno = p.controllo.interroga();
	const due = p.controllo.interroga();
	assert.equal(uno, due);
	p.cambiaBase("http://127.0.0.1:4802");
	lascia(risposta(200, { orgs: [org({ alLavoro: 5 })] }));
	assert.equal(await uno, "cambiato");
	assert.equal(p.menu.length, 0);
	assert.equal(p.chiamate.length, 1);
});

test("un server nuovo azzera gli avvisi già visti", async () => {
	const pieno = { orgs: [org({ daDecidere: [{ id: "t1", titolo: "Uno" }] })] };
	const p = prepara([risposta(200, { orgs: [] }), risposta(200, pieno)]);
	await p.controllo.interroga();
	p.cambiaBase("http://127.0.0.1:4802");
	await p.controllo.interroga();
	assert.deepEqual(p.avvisi, [], "il primo giro su un server nuovo memorizza e basta");
});

test("indirizzoAvviso sceglie la scheda o il task secondo il tipo", () => {
	assert.equal(indirizzoAvviso(BASE, { tipo: "pubblicare", orgId: "o1", uscitaId: "u1" }), `${BASE}/o/o1/pubblicazioni/u1`);
	assert.equal(indirizzoAvviso(BASE, { tipo: "decidere", orgId: "o1", taskId: "t1" }), `${BASE}/o/o1/tasks/t1`);
	assert.equal(indirizzoAvviso(BASE, { tipo: "errore", orgId: "o1", taskId: "t1" }), `${BASE}/o/o1/tasks/t1`);
});

test("testo e indirizzi degli avvisi", () => {
	assert.deepEqual(testoAvviso({ titolo: "Uno", tipo: "decidere" }), {
		title: "Uno",
		subtitle: "Aspetta una tua decisione"
	});
	assert.deepEqual(testoAvviso({ titolo: "Due", tipo: "errore" }), {
		title: "Due",
		subtitle: "Si è fermato con un errore"
	});
	assert.equal(indirizzoTask(BASE, { orgId: "a b", taskId: "t/1" }), `${BASE}/o/a%20b/tasks/t%2F1`);
	assert.deepEqual(testoAvviso({ titolo: "LinkedIn · Bullet Group", tipo: "pubblicare" }), {
		title: "LinkedIn · Bullet Group",
		subtitle: "Da pubblicare adesso"
	});
	assert.equal(indirizzoUscita(BASE, { orgId: "a b", uscitaId: "u/1" }), `${BASE}/o/a%20b/pubblicazioni/u%2F1`);
	assert.equal(indirizzoOrg(BASE, "acme"), `${BASE}/o/acme/dashboard`);
});

// I giri partono da un timer e da eventi della finestra: un errore (la barra
// che non si costruisce) non deve diventare una promessa rifiutata senza catch.
test("interroga e riprendi non rifiutano mai: un errore si scrive nel log", async () => {
	const errori = [];
	const errorePrima = console.error;
	console.error = (...argomenti) => errori.push(argomenti);
	try {
		const controllo = creaControllo({
			base: () => BASE,
			fetch: async () => risposta(200, { orgs: [org()] }),
			mostra: () => {
				throw new Error("menu rotto");
			},
			notifica: () => {}
		});
		assert.equal(await controllo.interroga(), "errore");
		assert.equal(await controllo.riprendi(), "errore");
	} finally {
		console.error = errorePrima;
	}
	assert.equal(errori.length, 2);
	assert.match(String(errori[0].join(" ")), /menu rotto/);
});
