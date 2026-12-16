"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { nuove } = require("../lib/notifiche");

function riepilogo({ daDecidere = [], inErrore = [] } = {}) {
	return { orgs: [{ id: "o1", nome: "Acme", ruolo: "amministratore", pausa: false, alLavoro: 0, daDecidere, inErrore }] };
}

test("primo giro: nessun avviso, ma lo stato viene memorizzato", () => {
	const r = nuove(null, riepilogo({ daDecidere: [{ id: "t1", titolo: "Vecchio" }] }));
	assert.deepEqual(r.avvisi, []);
	// al giro dopo, lo stesso task non è una novità
	assert.deepEqual(nuove(r.stato, riepilogo({ daDecidere: [{ id: "t1", titolo: "Vecchio" }] })).avvisi, []);
});

test("task nuovo da decidere → un avviso", () => {
	const { stato } = nuove(null, riepilogo());
	const r = nuove(stato, riepilogo({ daDecidere: [{ id: "t1", titolo: "Scegli il titolo" }] }));
	assert.deepEqual(r.avvisi, [{ orgId: "o1", taskId: "t1", titolo: "Scegli il titolo", tipo: "decidere" }]);
});

test("lo stesso task al giro dopo → nessun avviso", () => {
	const { stato } = nuove(null, riepilogo());
	const dopo = riepilogo({ daDecidere: [{ id: "t1", titolo: "T" }] });
	const r1 = nuove(stato, dopo);
	const r2 = nuove(r1.stato, dopo);
	assert.equal(r1.avvisi.length, 1);
	assert.deepEqual(r2.avvisi, []);
});

test("esce dallo stato e rientra → si notifica di nuovo", () => {
	const { stato } = nuove(null, riepilogo());
	const dentro = riepilogo({ daDecidere: [{ id: "t1", titolo: "T" }] });
	const r1 = nuove(stato, dentro);
	const r2 = nuove(r1.stato, riepilogo());
	const r3 = nuove(r2.stato, dentro);
	assert.equal(r1.avvisi.length, 1);
	assert.equal(r2.avvisi.length, 0);
	assert.equal(r3.avvisi.length, 1);
});

test("task in errore → avviso di tipo errore", () => {
	const { stato } = nuove(null, riepilogo());
	const r = nuove(stato, riepilogo({ inErrore: [{ id: "t2", titolo: "Si è rotto" }] }));
	assert.deepEqual(r.avvisi, [{ orgId: "o1", taskId: "t2", titolo: "Si è rotto", tipo: "errore" }]);
});

test("lo stesso task passa da decidere a errore → è uno stato diverso, si notifica", () => {
	const { stato } = nuove(null, riepilogo({ daDecidere: [{ id: "t1", titolo: "T" }] }));
	const r = nuove(stato, riepilogo({ inErrore: [{ id: "t1", titolo: "T" }] }));
	assert.equal(r.avvisi.length, 1);
	assert.equal(r.avvisi[0].tipo, "errore");
});

test("più organizzazioni: lo stesso id task in organizzazioni diverse è distinto", () => {
	const base = { orgs: [{ id: "o1", nome: "A", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [] }, { id: "o2", nome: "B", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [] }] };
	const { stato } = nuove(null, base);
	const dopo = {
		orgs: [
			{ ...base.orgs[0], daDecidere: [{ id: "t1", titolo: "X" }] },
			{ ...base.orgs[1], daDecidere: [{ id: "t1", titolo: "X" }] }
		]
	};
	assert.deepEqual(nuove(stato, dopo).avvisi.map((a) => a.orgId), ["o1", "o2"]);
});

test("riepilogo nullo (sessione scaduta) non genera avvisi e conserva lo stato", () => {
	const { stato } = nuove(null, riepilogo({ daDecidere: [{ id: "t1", titolo: "T" }] }));
	const r = nuove(stato, null);
	assert.deepEqual(r.avvisi, []);
	assert.deepEqual(r.stato, stato);
});

test("lo stato è serializzabile in JSON", () => {
	const { stato } = nuove(null, riepilogo({ daDecidere: [{ id: "t1", titolo: "T" }] }));
	assert.deepEqual(JSON.parse(JSON.stringify(stato)), stato);
});

// Le uscite da pubblicare. L'ora è sempre di Roma: a novembre è UTC+1.
const alle = (giorno, hhmm) => Date.parse(`${giorno}T${hhmm}:00+01:00`);
const OGGI = "2026-11-24";
const uscita = extra => ({ id: "u1", campagna: "QR volantini", canale: "linkedin", account: "Bullet Group", data: OGGI, ora: "10:30", ...extra });
const conUscite = daPubblicare => ({ orgs: [{ id: "o1", nome: "Acme", ruolo: "membro", pausa: false, alLavoro: 0, daDecidere: [], inErrore: [], daPubblicare }] });

test("un'uscita delle 10:30: alle 10:29 niente, alle 10:30 un avviso, al giro dopo no", () => {
	const r = conUscite([uscita()]);
	const primo = nuove(null, conUscite([]), alle(OGGI, "10:00"));
	const alle1029 = nuove(primo.stato, r, alle(OGGI, "10:29"));
	assert.deepEqual(alle1029.avvisi, []);
	const alle1030 = nuove(alle1029.stato, r, alle(OGGI, "10:30"));
	assert.deepEqual(alle1030.avvisi, [{ orgId: "o1", uscitaId: "u1", titolo: "LinkedIn · Bullet Group", tipo: "pubblicare" }]);
	assert.deepEqual(nuove(alle1030.stato, r, alle(OGGI, "10:31")).avvisi, []);
});

test("un'uscita senza ora avvisa dalle 9:00, non prima", () => {
	const r = conUscite([uscita({ ora: null, canale: "instagram", account: "qrevely" })]);
	const { stato } = nuove(null, conUscite([]), alle(OGGI, "08:00"));
	const presto = nuove(stato, r, alle(OGGI, "08:59"));
	assert.deepEqual(presto.avvisi, []);
	const nove = nuove(presto.stato, r, alle(OGGI, "09:00"));
	assert.deepEqual(nove.avvisi.map(a => [a.uscitaId, a.titolo, a.tipo]), [["u1", "Instagram · qrevely", "pubblicare"]]);
});

test("un'uscita in ritardo (giorno prima, anche senza ora) avvisa subito", () => {
	const { stato } = nuove(null, conUscite([]), alle(OGGI, "07:00"));
	const r = nuove(stato, conUscite([uscita({ data: "2026-11-23", ora: null })]), alle(OGGI, "07:00"));
	assert.equal(r.avvisi.length, 1);
	assert.equal(r.avvisi[0].tipo, "pubblicare");
});

test("l'ora è quella di Roma, non quella di chi legge: a mezzanotte e mezza di Roma l'uscita di ieri è in ritardo", () => {
	const { stato } = nuove(null, conUscite([]), Date.parse("2026-11-23T22:00:00Z"));
	// 2026-11-23T23:30Z = 00:30 del 24 a Roma
	const r = nuove(stato, conUscite([uscita({ data: "2026-11-23", ora: "23:45" })]), Date.parse("2026-11-23T23:30:00Z"));
	assert.equal(r.avvisi.length, 1);
	// 2026-11-23T22:30Z = 23:30 a Roma: l'ora 23:45 non è ancora arrivata
	assert.deepEqual(nuove(stato, conUscite([uscita({ data: "2026-11-23", ora: "23:45" })]), Date.parse("2026-11-23T22:30:00Z")).avvisi, []);
});

test("primo giro con un'uscita già da pubblicare: nessun avviso, come per i task", () => {
	const r = nuove(null, conUscite([uscita()]), alle(OGGI, "11:00"));
	assert.deepEqual(r.avvisi, []);
	assert.deepEqual(nuove(r.stato, conUscite([uscita()]), alle(OGGI, "11:05")).avvisi, []);
});

test("le etichette dei canali, con «Altro» per quelli che non si conoscono", () => {
	const { stato } = nuove(null, conUscite([]), alle(OGGI, "12:00"));
	const canali = ["linkedin", "facebook", "instagram", "youtube", "tiktok", "altro", "mastodon"];
	const r = nuove(stato, conUscite(canali.map((canale, i) => uscita({ id: `u${i}`, canale, account: "x" }))), alle(OGGI, "12:00"));
	assert.deepEqual(r.avvisi.map(a => a.titolo), ["LinkedIn · x", "Facebook · x", "Instagram · x", "YouTube · x", "TikTok · x", "Altro · x", "Altro · x"]);
});

test("una chiave per uscita: la stessa uscita esce e rientra, si avvisa di nuovo; i task restano com'erano", () => {
	const { stato } = nuove(null, conUscite([]), alle(OGGI, "12:00"));
	const dentro = conUscite([uscita()]);
	const r1 = nuove(stato, dentro, alle(OGGI, "12:00"));
	const r2 = nuove(r1.stato, conUscite([]), alle(OGGI, "12:01"));
	const r3 = nuove(r2.stato, dentro, alle(OGGI, "12:02"));
	assert.deepEqual([r1.avvisi.length, r2.avvisi.length, r3.avvisi.length], [1, 0, 1]);
	assert.deepEqual(r1.stato.chiavi, ["o1|uscita-u1|pubblicare"]);
});

test("un riepilogo senza daPubblicare (server vecchio) non rompe nulla", () => {
	const r = nuove(null, riepilogo(), alle(OGGI, "12:00"));
	assert.deepEqual(r.stato.chiavi, []);
});
