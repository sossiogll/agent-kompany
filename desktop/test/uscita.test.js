"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { messaggioGiri, contaGiri, giriDalServer, chiediUscita, gestoreUscita } = require("../lib/uscita");

test("messaggioGiri è il messaggio fisso", () => {
	assert.equal(
		messaggioGiri(3),
		"Ci sono 3 giri in corso: uscendo si interrompono e potrai riprovarli. Esci lo stesso?"
	);
});

test("contaGiri somma i giri al lavoro di tutte le organizzazioni", () => {
	assert.equal(contaGiri({ orgs: [{ alLavoro: 2 }, { alLavoro: 1 }] }), 3);
	assert.equal(contaGiri({ orgs: [{ alLavoro: [{ id: "a" }, { id: "b" }] }, { alLavoro: 0 }] }), 2);
	assert.equal(contaGiri({ orgs: [] }), 0);
	assert.equal(contaGiri(null), 0);
	assert.equal(contaGiri({ orgs: "no" }), 0);
	assert.equal(contaGiri({ orgs: [{ alLavoro: -1 }, { alLavoro: "x" }, null] }), 0);
});

test("giriDalServer legge /api/riepilogo", async () => {
	let chiesto;
	const fetch = async url => {
		chiesto = url;
		return { ok: true, status: 200, json: async () => ({ orgs: [{ alLavoro: 2 }] }) };
	};
	assert.equal(await giriDalServer({ base: "http://127.0.0.1:5123", fetch }), 2);
	assert.equal(chiesto, "http://127.0.0.1:5123/api/riepilogo");
});

test("giriDalServer: senza riepilogo (404, 401, rete giù) i giri sono 0", async () => {
	const risposta = status => async () => ({ ok: false, status, json: async () => ({}) });
	assert.equal(await giriDalServer({ base: "http://x:1", fetch: risposta(404) }), 0);
	assert.equal(await giriDalServer({ base: "http://x:1", fetch: risposta(401) }), 0);
	const giu = async () => {
		throw new Error("ECONNREFUSED");
	};
	assert.equal(await giriDalServer({ base: "http://x:1", fetch: giu }), 0);
	const rotto = async () => ({ ok: true, status: 200, json: async () => JSON.parse("{") });
	assert.equal(await giriDalServer({ base: "http://x:1", fetch: rotto }), 0);
});

test("chiediUscita: senza giri esce senza chiedere", async () => {
	let chiesto = false;
	const esci = await chiediUscita({ giriInCorso: async () => 0, conferma: async () => (chiesto = true) });
	assert.equal(esci, true);
	assert.equal(chiesto, false);
});

test("chiediUscita: con giri chiede conferma con il messaggio", async () => {
	const domande = [];
	const no = await chiediUscita({
		giriInCorso: async () => 2,
		conferma: async testo => {
			domande.push(testo);
			return false;
		}
	});
	assert.equal(no, false);
	const si = await chiediUscita({ giriInCorso: async () => 2, conferma: async () => true });
	assert.equal(si, true);
	assert.deepEqual(domande, [messaggioGiri(2)]);
});

const maiFinita = () => new Promise(() => {});

test("giriDalServer: un server che non risponde vale 0 dopo il tempo massimo", async () => {
	let segnale;
	const fetch = (_url, opzioni) => {
		segnale = opzioni.signal;
		return maiFinita();
	};
	const inizio = Date.now();
	assert.equal(await giriDalServer({ base: "http://x:1", fetch, timeoutMs: 30 }), 0);
	assert.ok(Date.now() - inizio < 1000);
	assert.equal(segnale.aborted, true);
});

test("giriDalServer: anche un corpo che non arriva vale 0", async () => {
	const fetch = async () => ({ ok: true, status: 200, json: maiFinita });
	assert.equal(await giriDalServer({ base: "http://x:1", fetch, timeoutMs: 30 }), 0);
});

test("chiediUscita: un conteggio che non finisce non blocca l'uscita", async () => {
	let chiesto = false;
	const esci = await chiediUscita({
		giriInCorso: maiFinita,
		conferma: async () => (chiesto = true),
		timeoutMs: 30
	});
	assert.equal(esci, true);
	assert.equal(chiesto, false);
});

// Il gestore dell'uscita con dipendenze finte che registrano.
function gestoreFinto({ serverAcceso = true, giri = 2, conferma, spegni } = {}) {
	const registro = { domande: 0, spegnimenti: 0, terminazioni: 0 };
	const esci = gestoreUscita({
		serverAcceso: () => serverAcceso,
		giriInCorso: async () => giri,
		conferma: async testo => {
			registro.domande += 1;
			registro.testo = testo;
			return conferma ? conferma() : true;
		},
		spegni: async () => {
			registro.spegnimenti += 1;
			if (spegni) await spegni();
		},
		termina: () => (registro.terminazioni += 1)
	});
	return { esci, registro };
}

test("gestoreUscita: senza server locale esce senza chiedere", async () => {
	const { esci, registro } = gestoreFinto({ serverAcceso: false });
	await esci({ chiedi: true });
	assert.deepEqual(registro, { domande: 0, spegnimenti: 1, terminazioni: 1 });
});

test("gestoreUscita: con giri chiede; «Annulla» non spegne, e la volta dopo richiede", async () => {
	let risposta = false;
	const { esci, registro } = gestoreFinto({ conferma: () => risposta });
	await esci({ chiedi: true });
	assert.equal(registro.domande, 1);
	assert.equal(registro.testo, messaggioGiri(2));
	assert.equal(registro.spegnimenti, 0);
	assert.equal(registro.terminazioni, 0);
	risposta = true;
	await esci({ chiedi: true });
	assert.equal(registro.domande, 2);
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
});

// Electron trasforma SIGTERM e SIGINT (e lo spegnimento del Mac) in un
// before-quit: con la domanda aperta, che blocca menu e tastiera, una seconda
// richiesta d'uscita viene da lì, e non deve aspettare la risposta.
test("gestoreUscita: una seconda richiesta con la domanda aperta esce senza aspettarla", async () => {
	let rispondi;
	const { esci, registro } = gestoreFinto({ conferma: () => new Promise(resolve => (rispondi = resolve)) });
	const domanda = esci({ chiedi: true });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(registro.domande, 1);
	await esci({ chiedi: true });
	assert.equal(registro.domande, 1);
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
	rispondi(false);
	await domanda;
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
});

test("gestoreUscita: anche durante il conteggio dei giri una seconda richiesta esce", async () => {
	let finisciConteggio;
	const registro = { domande: 0, spegnimenti: 0, terminazioni: 0 };
	const esci = gestoreUscita({
		serverAcceso: () => true,
		giriInCorso: () => new Promise(resolve => (finisciConteggio = resolve)),
		conferma: async () => {
			registro.domande += 1;
			return false;
		},
		spegni: async () => (registro.spegnimenti += 1),
		termina: () => (registro.terminazioni += 1)
	});
	const prima = esci({ chiedi: true });
	await esci({ chiedi: true });
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
	finisciConteggio(2);
	await prima;
	// la domanda non arriva più: lo spegnimento è già partito
	assert.equal(registro.domande, 0);
	assert.equal(registro.spegnimenti, 1);
});

test("gestoreUscita: SIGTERM con la domanda aperta esce senza aspettarla", async () => {
	let rispondi;
	const { esci, registro } = gestoreFinto({ conferma: () => new Promise(resolve => (rispondi = resolve)) });
	const domanda = esci({ chiedi: true });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(registro.domande, 1);
	await esci({ chiedi: false });
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
	// la risposta che arriva dopo non spegne una seconda volta
	rispondi(true);
	await domanda;
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
});

test("gestoreUscita: dopo l'inizio dello spegnimento, un nuovo «Esci» non chiede", async () => {
	let finisci;
	const { esci, registro } = gestoreFinto({ spegni: () => new Promise(resolve => (finisci = resolve)) });
	const prima = esci({ chiedi: true });
	await new Promise(resolve => setImmediate(resolve));
	const seconda = esci({ chiedi: true });
	finisci();
	await Promise.all([prima, seconda]);
	assert.equal(registro.domande, 1);
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
});

test("gestoreUscita: se lo spegnimento fallisce l'app esce comunque", async () => {
	const { esci, registro } = gestoreFinto({
		serverAcceso: false,
		spegni: async () => {
			throw new Error("rotto");
		}
	});
	await esci({ chiedi: true });
	assert.equal(registro.terminazioni, 1);
});

test("chiediUscita: se il conteggio fallisce esce senza chiedere", async () => {
	const esci = await chiediUscita({
		giriInCorso: async () => {
			throw new Error("rotto");
		},
		conferma: async () => false
	});
	assert.equal(esci, true);
});

// Un dialogo che non si apre (la finestra distrutta a metà): niente promessa
// rifiutata senza nessuno che la gestisca; si esce come senza domanda.
test("gestoreUscita: se la domanda fallisce si esce comunque, come senza domanda", async () => {
	const { esci, registro } = gestoreFinto({
		conferma: () => {
			throw new Error("dialogo rotto");
		}
	});
	const errori = [];
	const errorePrima = console.error;
	console.error = (...argomenti) => errori.push(argomenti);
	try {
		await esci({ chiedi: true });
	} finally {
		console.error = errorePrima;
	}
	assert.equal(registro.domande, 1);
	assert.equal(registro.spegnimenti, 1);
	assert.equal(registro.terminazioni, 1);
	assert.equal(errori.length, 1);
});
