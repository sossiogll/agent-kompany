"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const sqlite3 = require("sqlite3");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-cervello-");
const services = dbServices();
const { orgMeta } = require("../../lib/db");
const { orgDbPath } = require("../../lib/paths");
const cervelloLib = require("../../lib/cervello");
const lettura = require("../../lib/cervello-lettura");

const { createCervello, sembraSegreto, collegamenti } = cervelloLib;

const ORG = "qrevely";

let broker;
let cervello;
let events;

const call = (action, params, opts) => broker.call(action, params, opts);

function rejects(status, message) {
	return error => error.status === status && error.message === message;
}

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	await seedOrg(call, { id: ORG });
	events = [];
	cervello = createCervello({
		call,
		emit: (name, payload) => events.push([name, payload])
	});
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

const rows = () => call("db-note.find", { query: { orgId: ORG } }, orgMeta(ORG));
const fts = (match, orgId = ORG) =>
	call(
		"db-note.leggiSql",
		{ sql: "SELECT rowid FROM note_fts WHERE note_fts MATCH ?", params: [match] },
		orgMeta(orgId)
	);

const PERSONA = { nome: "Alessandro" };
const SOFIA = { tipo: "dipendente", nome: "Sofia", taskId: "t-1", taskTitolo: "Analisi" };

function nuova(extra = {}) {
	return {
		titolo: "Parola chiave dell'articolo 8",
		argomento: "Blog",
		testo: "La parola chiave è «qr code dinamico gratis».",
		tipo: "decisione",
		stato: "confermata",
		...extra
	};
}

describe("errori e limiti", () => {
	test("titolo mancante, lungo; argomento, testo e tipo", async () => {
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "  " }), PERSONA),
			rejects(400, "Titolo mancante")
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "x".repeat(121) }), PERSONA),
			rejects(400, "Titolo troppo lungo: al più 120 caratteri")
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ argomento: "x".repeat(61) }), PERSONA),
			rejects(400, "Argomento troppo lungo: al più 60 caratteri")
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ testo: "x".repeat(4001) }), PERSONA),
			rejects(400, "Testo troppo lungo: al più 4.000 caratteri")
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ tipo: "boh" }), PERSONA),
			rejects(400, "Tipo non valido")
		);
		// Al limite esatto passa.
		await cervello.crea(
			ORG,
			nuova({ titolo: "x".repeat(120), argomento: "y".repeat(60), testo: "z".repeat(4000) }),
			PERSONA
		);
		expect(await rows()).toHaveLength(1);
	});

	test("un segreto nel titolo, nell'argomento o nel testo: 400 e niente scritto, in crea e in modifica", async () => {
		const chiave = "sk-" + "a1B2c3D4e5".repeat(3);
		const segreto = rejects(
			400,
			"Il testo sembra contenere un segreto (una chiave o una password): toglilo"
		);
		for (const campo of [
			{ titolo: `Chiave ${chiave}` },
			{ argomento: `Blog ${chiave}` },
			{ testo: `Usa ${chiave} per le chiamate.` },
			{ testo: "Riga:\n>token: " + "t".repeat(24) }
		])
			await assert.rejects(cervello.crea(ORG, nuova(campo), PERSONA), segreto);
		expect(await rows()).toHaveLength(0);

		const a = await cervello.crea(ORG, nuova(), PERSONA);
		for (const campo of [
			{ titolo: `Chiave ${chiave}` },
			{ argomento: `Blog ${chiave}` },
			{ testo: `Usa ${chiave} per le chiamate.` }
		])
			await assert.rejects(cervello.modifica(ORG, a.id, campo, PERSONA), segreto);
		expect(await rows()).toHaveLength(1);
		expect(JSON.stringify(await rows())).not.toContain(chiave);
		expect(await cervello.leggi(ORG, a.id)).toMatchObject({
			titolo: a.titolo,
			argomento: a.argomento,
			testo: a.testo
		});
		// Un testo come quelli di sempre passa.
		await cervello.modifica(ORG, a.id, { testo: "La password scade ogni 90 giorni." }, PERSONA);
	});

	test("una nota che non c'è è 404, per ogni azione", async () => {
		const nonTrovata = rejects(404, "Nota non trovata");
		await assert.rejects(cervello.leggi(ORG, 99), nonTrovata);
		await assert.rejects(cervello.leggi(ORG, "abc"), nonTrovata);
		await assert.rejects(cervello.modifica(ORG, 99, { testo: "x" }, PERSONA), nonTrovata);
		await assert.rejects(cervello.applica(ORG, 99, PERSONA), nonTrovata);
		await assert.rejects(cervello.elimina(ORG, 99), nonTrovata);
		await assert.rejects(cervello.crea(ORG, nuova({ sostituisce: 99 }), PERSONA), nonTrovata);
	});

	test("valori, fonte e chi: stringa o { nome }", async () => {
		const a = await cervello.crea(ORG, nuova({ fonte: SOFIA, stato: undefined }), "Sofia");
		expect(a).toMatchObject({
			orgId: ORG,
			stato: "da-rivedere",
			fissata: false,
			fonte: SOFIA,
			contrasto: null,
			sostituisce: null,
			modificatoDa: "Sofia"
		});
		expect(a.creato).toBe(a.modificato);
		const b = await cervello.crea(ORG, nuova({ titolo: "Altra" }), PERSONA);
		expect(b).toMatchObject({
			fonte: { tipo: "persona", nome: "Alessandro" },
			modificatoDa: "Alessandro"
		});
	});

	test("ogni scrittura avvisa", async () => {
		const a = await cervello.crea(ORG, nuova(), PERSONA);
		await cervello.modifica(ORG, a.id, { testo: "Nuovo" }, PERSONA);
		await cervello.elimina(ORG, a.id);
		expect(events).toEqual(Array(3).fill(["ai.cervello.changed", { orgId: ORG }]));
	});
});

describe("titolo unico per argomento", () => {
	const doppione = rejects(409, "Esiste già una nota con questo titolo in questo argomento");

	test("senza badare a maiuscole e accenti, confermata e da rivedere", async () => {
		await cervello.crea(ORG, nuova({ titolo: "Città del Blog" }), PERSONA);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "  CITTA  del   blog " }), PERSONA),
			doppione
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "citta del blog", stato: "da-rivedere" }), "Sofia"),
			doppione
		);
		// Un altro argomento non conta.
		await cervello.crea(ORG, nuova({ titolo: "Città del Blog", argomento: "SEO" }), PERSONA);
		// «blog» e «BLOG» sono lo stesso argomento.
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "Città del Blog", argomento: "BLOG" }), PERSONA),
			doppione
		);
	});

	test("una da rivedere conta, una scartata e una proposta no", async () => {
		const rivedere = await cervello.crea(ORG, nuova({ stato: "da-rivedere" }), "Sofia");
		await assert.rejects(cervello.crea(ORG, nuova(), PERSONA), doppione);

		// Una proposta di aggiornamento ha lo stesso titolo della nota che vuole cambiare.
		const proposta = await cervello.crea(
			ORG,
			nuova({ stato: "da-rivedere", sostituisce: rivedere.id, testo: "Meglio così" }),
			"Marco"
		);
		expect(proposta.sostituisce).toBe(rivedere.id);
		// ...e non fa da doppione a un'altra.
		await assert.rejects(cervello.crea(ORG, nuova(), PERSONA), doppione);

		// Scartata la nota viva, il titolo torna libero (la proposta non lo occupa).
		await cervello.modifica(ORG, rivedere.id, { stato: "scartata" }, PERSONA);
		const nuovaViva = await cervello.crea(ORG, nuova(), PERSONA);
		expect(nuovaViva.id).not.toBe(rivedere.id);
		expect((await cervello.leggi(ORG, rivedere.id)).stato).toBe("scartata");
		// La proposta di una scartata, applicata, aggiorna la nota viva con lo stesso titolo.
		const dopo = await cervello.applica(ORG, proposta.id, PERSONA);
		expect(dopo).toMatchObject({ id: nuovaViva.id, testo: "Meglio così" });
	});

	test("modifica: il cambio di titolo o argomento e il ritorno di una scartata", async () => {
		const a = await cervello.crea(ORG, nuova({ titolo: "A" }), PERSONA);
		const b = await cervello.crea(ORG, nuova({ titolo: "B" }), PERSONA);
		await assert.rejects(cervello.modifica(ORG, b.id, { titolo: "a" }, PERSONA), doppione);
		await expect(
			cervello.modifica(ORG, a.id, { titolo: "A", testo: "ok" }, PERSONA)
		).resolves.toMatchObject({ testo: "ok" });
		await cervello.modifica(ORG, a.id, { stato: "scartata" }, PERSONA);
		await cervello.crea(ORG, nuova({ titolo: "A" }), PERSONA);
		// Ripristinare la scartata ora farebbe un doppione.
		await assert.rejects(
			cervello.modifica(ORG, a.id, { stato: "da-rivedere" }, PERSONA),
			doppione
		);
	});

	test("esistente: la nota viva per titolo e argomento", async () => {
		const a = await cervello.crea(ORG, nuova(), PERSONA);
		expect(
			await cervello.esistente(ORG, {
				titolo: "parola CHIAVE dell'articolo 8",
				argomento: "blog"
			})
		).toMatchObject({ id: a.id });
		expect(await cervello.esistente(ORG, { titolo: "Altro", argomento: "Blog" })).toBeNull();
	});
});

describe("applica e proposte", () => {
	async function coppia(extraBersaglio = {}) {
		const bersaglio = await cervello.crea(
			ORG,
			nuova({ fonte: SOFIA, tipo: "fatto", ...extraBersaglio }),
			PERSONA
		);
		const proposta = await cervello.crea(
			ORG,
			nuova({
				stato: "da-rivedere",
				sostituisce: bersaglio.id,
				testo: "Testo nuovo",
				tipo: "decisione",
				argomento: "Altro"
			}),
			{ nome: "Marco" }
		);
		return { bersaglio, proposta };
	}

	test("copia testo e tipo, conserva titolo, fonte, stato e fissata; elimina la proposta", async () => {
		const { bersaglio, proposta } = await coppia({ fissata: true });
		expect(bersaglio.fissata).toBe(true);
		const dopo = await cervello.applica(ORG, proposta.id, { nome: "Marco" });
		expect(dopo).toMatchObject({
			id: bersaglio.id,
			testo: "Testo nuovo",
			tipo: "decisione",
			titolo: bersaglio.titolo,
			argomento: "Blog",
			fonte: SOFIA,
			stato: "confermata",
			fissata: true,
			modificatoDa: "Marco"
		});
		expect(dopo.modificato).toBeGreaterThanOrEqual(bersaglio.modificato);
		await assert.rejects(cervello.leggi(ORG, proposta.id), rejects(404, "Nota non trovata"));
		expect(await rows()).toHaveLength(1);
		// L'indice vede il testo nuovo e non la proposta.
		expect(await fts('"nuovo"*')).toEqual([{ rowid: bersaglio.id }]);
		expect(await fts('"gratis"*')).toEqual([]);
	});

	test("confermare una proposta con modifica è 409: si applica", async () => {
		const { proposta } = await coppia();
		await assert.rejects(
			cervello.modifica(ORG, proposta.id, { stato: "confermata" }, PERSONA),
			rejects(409, "È una proposta di aggiornamento: usa Applica")
		);
		await assert.rejects(
			cervello.crea(
				ORG,
				nuova({ titolo: "Zeta", sostituisce: proposta.id, stato: "confermata" }),
				PERSONA
			),
			rejects(409, "È una proposta di aggiornamento: usa Applica")
		);
		// Scartarla si può.
		expect(
			(await cervello.modifica(ORG, proposta.id, { stato: "scartata" }, PERSONA)).stato
		).toBe("scartata");
	});

	test("applicare una nota che non è una proposta è 400", async () => {
		const a = await cervello.crea(ORG, nuova(), PERSONA);
		await assert.rejects(
			cervello.applica(ORG, a.id, PERSONA),
			rejects(400, "Non è una proposta di aggiornamento")
		);
	});

	test("bersaglio eliminato: la proposta diventa una nota normale", async () => {
		const { bersaglio, proposta } = await coppia();
		const seconda = await cervello.crea(
			ORG,
			nuova({ stato: "da-rivedere", sostituisce: bersaglio.id, testo: "Seconda" }),
			{ nome: "Leo" }
		);
		await cervello.elimina(ORG, bersaglio.id);
		const p = await cervello.leggi(ORG, proposta.id);
		expect(p).toMatchObject({ sostituisce: null, stato: "da-rivedere", testo: "Testo nuovo" });
		// Due proposte dello stesso titolo e argomento: la seconda segue la prima.
		// (La prima ha argomento «Altro», la seconda «Blog»: sono note diverse.)
		expect((await cervello.leggi(ORG, seconda.id)).sostituisce).toBeNull();
	});

	test("bersaglio eliminato: due proposte dello stesso titolo, la seconda resta proposta della prima", async () => {
		const { bersaglio } = await coppia();
		const p1 = await cervello.crea(
			ORG,
			nuova({ stato: "da-rivedere", sostituisce: bersaglio.id, testo: "Uno" }),
			"Leo"
		);
		const p2 = await cervello.crea(
			ORG,
			nuova({ stato: "da-rivedere", sostituisce: bersaglio.id, testo: "Due" }),
			"Marco"
		);
		await cervello.elimina(ORG, bersaglio.id);
		expect((await cervello.leggi(ORG, p1.id)).sostituisce).toBeNull();
		expect((await cervello.leggi(ORG, p2.id)).sostituisce).toBe(p1.id);
	});

	test("bersaglio sparito: applica la rende una nota normale", async () => {
		const { bersaglio, proposta } = await coppia();
		await cervello.modifica(ORG, bersaglio.id, { stato: "scartata" }, PERSONA);
		const dopo = await cervello.applica(ORG, proposta.id, PERSONA);
		expect(dopo).toMatchObject({ id: proposta.id, sostituisce: null, stato: "da-rivedere" });
	});

	test("il bersaglio modificato dopo la proposta: applica usa il suo testo di adesso come base", async () => {
		const { bersaglio, proposta } = await coppia();
		await cervello.modifica(
			ORG,
			bersaglio.id,
			{ argomento: "Marchio", titolo: "Nuovo titolo" },
			PERSONA
		);
		const dopo = await cervello.applica(ORG, proposta.id, PERSONA);
		expect(dopo).toMatchObject({
			titolo: "Nuovo titolo",
			argomento: "Marchio",
			testo: "Testo nuovo"
		});
	});

	test("il nuovo testo di una fissata oltre 6.000 caratteri è 400, e non cambia niente", async () => {
		const grande = await cervello.crea(
			ORG,
			nuova({ titolo: "Grande", testo: "g".repeat(1500), fissata: true }),
			PERSONA
		);
		const altra = await cervello.crea(
			ORG,
			nuova({ titolo: "Altra", testo: "a".repeat(2000), fissata: true }),
			PERSONA
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "Terza", testo: "t".repeat(2000), fissata: true }),
			PERSONA
		);
		const proposta = await cervello.crea(
			ORG,
			nuova({
				titolo: "Grande",
				stato: "da-rivedere",
				sostituisce: grande.id,
				testo: "n".repeat(2501)
			}),
			"Sofia"
		);
		await assert.rejects(
			cervello.applica(ORG, proposta.id, PERSONA),
			rejects(
				400,
				"Le note fissate superano 6.000 caratteri: togli una nota dal prompt o accorcia il testo"
			)
		);
		expect((await cervello.leggi(ORG, grande.id)).testo).toHaveLength(1500);
		expect((await cervello.leggi(ORG, proposta.id)).sostituisce).toBe(grande.id);
		expect(altra.fissata).toBe(true);
	});
});

describe("note fissate", () => {
	test("fissata è vero o falso: altro è 400, e non si scrive niente", async () => {
		const errore = rejects(400, "Fissata non valida: vero o falso");
		for (const fissata of ["false", "true", 1, 0, null, {}])
			await assert.rejects(cervello.crea(ORG, nuova({ fissata }), PERSONA), errore);
		const nota = await cervello.crea(ORG, nuova({ stato: "confermata" }), PERSONA);
		for (const fissata of ["false", 1, null, undefined])
			await assert.rejects(cervello.modifica(ORG, nota.id, { fissata }, PERSONA), errore);
		expect(await rows()).toHaveLength(1);
		// Senza `fissata` (la nota di un giro) non è fissata.
		expect(nota.fissata).toBe(false);
	});

	test("solo una nota confermata si può fissare", async () => {
		const rivedere = await cervello.crea(ORG, nuova({ stato: "da-rivedere" }), "Sofia");
		const errore = rejects(400, "Solo una nota confermata si può fissare");
		await assert.rejects(
			cervello.modifica(ORG, rivedere.id, { fissata: true }, PERSONA),
			errore
		);
		await assert.rejects(
			cervello.crea(
				ORG,
				nuova({ titolo: "Z", stato: "da-rivedere", fissata: true }),
				"Sofia"
			),
			errore
		);
		const ok = await cervello.modifica(
			ORG,
			rivedere.id,
			{ stato: "confermata", fissata: true },
			PERSONA
		);
		expect(ok.fissata).toBe(true);
	});

	test("al più 8", async () => {
		for (let i = 1; i <= 8; i++)
			await cervello.crea(ORG, nuova({ titolo: `Fissata ${i}`, fissata: true }), PERSONA);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "Nona", fissata: true }), PERSONA),
			rejects(400, "Al più 8 note fissate")
		);
		const nona = await cervello.crea(ORG, nuova({ titolo: "Nona" }), PERSONA);
		await assert.rejects(
			cervello.modifica(ORG, nona.id, { fissata: true }, PERSONA),
			rejects(400, "Al più 8 note fissate")
		);
		expect(await cervello.fissate(ORG)).toHaveLength(8);
		// Una fissata si modifica senza contare se stessa due volte.
		const [prima] = await cervello.fissate(ORG);
		await cervello.modifica(ORG, prima.id, { testo: "Ancora" }, PERSONA);
	});

	test("al più 6.000 caratteri in tutto", async () => {
		const limite = rejects(
			400,
			"Le note fissate superano 6.000 caratteri: togli una nota dal prompt o accorcia il testo"
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "Uno", testo: "u".repeat(3500), fissata: true }),
			PERSONA
		);
		await assert.rejects(
			cervello.crea(
				ORG,
				nuova({ titolo: "Due", testo: "d".repeat(2501), fissata: true }),
				PERSONA
			),
			limite
		);
		const due = await cervello.crea(
			ORG,
			nuova({ titolo: "Due", testo: "d".repeat(2500), fissata: true }),
			PERSONA
		);
		// Allungare una fissata oltre il limite.
		await assert.rejects(
			cervello.modifica(ORG, due.id, { testo: "d".repeat(2501) }, PERSONA),
			limite
		);
	});

	test("una nota che smette di essere confermata esce dal prompt da sola", async () => {
		const a = await cervello.crea(ORG, nuova({ fissata: true }), PERSONA);
		const dopo = await cervello.modifica(ORG, a.id, { stato: "scartata" }, PERSONA);
		expect(dopo.fissata).toBe(false);
		expect(await cervello.fissate(ORG)).toEqual([]);
	});

	test("fissate: solo le confermate fissate, per intero", async () => {
		await cervello.crea(ORG, nuova({ titolo: "Uno", fissata: true }), PERSONA);
		await cervello.crea(ORG, nuova({ titolo: "Due" }), PERSONA);
		const fissate = await cervello.fissate(ORG);
		expect(fissate).toHaveLength(1);
		expect(fissate[0]).toMatchObject({
			titolo: "Uno",
			testo: "La parola chiave è «qr code dinamico gratis»."
		});
	});
});

describe("collegamenti [[…]]", () => {
	test("collegamenti(): i titoli fra doppie quadre, senza doppioni", () => {
		expect(
			collegamenti("Vedi [[Uno]] e [[ Due  parole ]], ancora [[uno]] e [[ ]] [[a\nb]]")
		).toEqual(["Uno", "Due parole"]);
		expect(collegamenti(null)).toEqual([]);
	});

	test("si risolvono alla confermata, poi alla da rivedere non proposta; mai a proposte o scartate", async () => {
		const bersaglio = await cervello.crea(
			ORG,
			nuova({ titolo: "Calendario", testo: "Cal" }),
			PERSONA
		);
		const rivedere = await cervello.crea(
			ORG,
			nuova({ titolo: "Uscite", stato: "da-rivedere", testo: "Dicembre" }),
			"Sofia"
		);
		const scartata = await cervello.crea(
			ORG,
			nuova({ titolo: "Vecchia", stato: "scartata" }),
			PERSONA
		);
		const proposta = await cervello.crea(
			ORG,
			nuova({
				titolo: "Calendario",
				stato: "da-rivedere",
				sostituisce: bersaglio.id,
				testo: "Cal 2"
			}),
			"Sofia"
		);
		const a = await cervello.crea(
			ORG,
			nuova({
				titolo: "Piano",
				testo: "Vedi [[Calendario]], [[uscite]], [[Vecchia]] e [[Non esiste]]."
			}),
			PERSONA
		);
		const letta = await cervello.leggi(ORG, a.id);
		expect(letta.collegate.map(n => n.id)).toEqual([bersaglio.id, rivedere.id]);
		expect(letta.collegate[0]).toEqual({
			id: bersaglio.id,
			titolo: "Calendario",
			argomento: "Blog",
			stato: "confermata"
		});
		expect(letta.nonTrovati).toEqual(["Vecchia", "Non esiste"]);
		// Mai la proposta né la scartata.
		expect(letta.collegate.map(n => n.id)).not.toContain(proposta.id);
		expect(letta.collegate.map(n => n.id)).not.toContain(scartata.id);
		expect(letta.testo).toContain("[[Calendario]]");
	});

	test("citataDa: le note vive che citano, non le proposte né le scartate", async () => {
		const bersaglio = await cervello.crea(ORG, nuova({ titolo: "Calendario" }), PERSONA);
		const vivaA = await cervello.crea(
			ORG,
			nuova({ titolo: "A", testo: "[[Calendario]]" }),
			PERSONA
		);
		const vivaB = await cervello.crea(
			ORG,
			nuova({
				titolo: "B",
				stato: "da-rivedere",
				argomento: "SEO",
				testo: "[[calendario]] [[Calendario]]"
			}),
			"Sofia"
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "C", stato: "scartata", testo: "[[Calendario]]" }),
			PERSONA
		);
		await cervello.crea(
			ORG,
			nuova({
				titolo: "Calendario",
				stato: "da-rivedere",
				sostituisce: bersaglio.id,
				testo: "[[Calendario]] [[A]]"
			}),
			"Sofia"
		);
		await cervello.crea(ORG, nuova({ titolo: "D", testo: "niente" }), PERSONA);
		const letta = await cervello.leggi(ORG, bersaglio.id);
		expect(letta.citataDa.map(n => n.id)).toEqual([vivaA.id, vivaB.id]);
		expect(letta.citataDa[1]).toEqual({
			id: vivaB.id,
			titolo: "B",
			argomento: "SEO",
			stato: "da-rivedere"
		});
		// Una nota non cita se stessa.
		const sola = await cervello.crea(
			ORG,
			nuova({ titolo: "Sola", testo: "[[Sola]]" }),
			PERSONA
		);
		const leggiSola = await cervello.leggi(ORG, sola.id);
		expect(leggiSola.collegate).toEqual([]);
		expect(leggiSola.citataDa).toEqual([]);
	});

	test("lo stesso titolo in due argomenti: prima quello dell'argomento della nota che cita", async () => {
		const blog = await cervello.crea(
			ORG,
			nuova({ titolo: "Tono", argomento: "Blog" }),
			PERSONA
		);
		const marchio = await cervello.crea(
			ORG,
			nuova({ titolo: "Tono", argomento: "Marchio" }),
			PERSONA
		);
		const daMarchio = await cervello.crea(
			ORG,
			nuova({ titolo: "Regole", argomento: "Marchio", testo: "[[Tono]]" }),
			PERSONA
		);
		const daAltro = await cervello.crea(
			ORG,
			nuova({ titolo: "Regole", argomento: "Altro", testo: "[[Tono]]" }),
			PERSONA
		);
		expect((await cervello.leggi(ORG, daMarchio.id)).collegate[0].id).toBe(marchio.id);
		// Fuori dai due argomenti vince la prima trovata (id più basso).
		expect((await cervello.leggi(ORG, daAltro.id)).collegate[0].id).toBe(blog.id);
	});

	test("mappa: nodi (note vive) e archi risolti", async () => {
		const a = await cervello.crea(
			ORG,
			nuova({ titolo: "A", testo: "[[B]] [[b]] [[C]] [[A]] [[Fuori]]" }),
			PERSONA
		);
		const b = await cervello.crea(
			ORG,
			nuova({ titolo: "B", argomento: "SEO", testo: "[[A]]", tipo: "lezione" }),
			PERSONA
		);
		const c = await cervello.crea(ORG, nuova({ titolo: "C", stato: "da-rivedere" }), "Sofia");
		await cervello.crea(
			ORG,
			nuova({ titolo: "S", stato: "scartata", testo: "[[A]]" }),
			PERSONA
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "A", stato: "da-rivedere", sostituisce: a.id, testo: "[[C]]" }),
			"Sofia"
		);
		const { nodi, archi } = await cervello.mappa(ORG);
		expect(nodi.map(n => n.id)).toEqual([a.id, b.id, c.id]);
		expect(nodi[1]).toEqual({
			id: b.id,
			titolo: "B",
			argomento: "SEO",
			tipo: "lezione",
			stato: "confermata",
			fissata: false
		});
		expect(archi).toEqual([
			{ da: a.id, a: b.id },
			{ da: a.id, a: c.id },
			{ da: b.id, a: a.id }
		]);
	});
});

describe("ricerca e indice FTS5", () => {
	test("«citta» trova «Città», senza badare a maiuscole; titolo, argomento e testo", async () => {
		const a = await cervello.crea(
			ORG,
			nuova({ titolo: "Città consigliate", argomento: "Viaggi", testo: "Roma e Milano" }),
			PERSONA
		);
		const b = await cervello.crea(
			ORG,
			nuova({ titolo: "Altro", argomento: "Blog", testo: "Una CITTÀ lontana" }),
			PERSONA
		);
		await cervello.crea(ORG, nuova({ titolo: "Niente", testo: "nulla" }), PERSONA);
		expect((await cervello.cerca(ORG, "citta")).map(n => n.id)).toEqual([a.id, b.id]);
		expect((await cervello.cerca(ORG, "CITTÀ")).map(n => n.id)).toEqual([a.id, b.id]);
		// Per argomento, per prefisso, più parole tutte richieste.
		expect((await cervello.cerca(ORG, "viagg")).map(n => n.id)).toEqual([a.id]);
		expect((await cervello.cerca(ORG, "roma mil")).map(n => n.id)).toEqual([a.id]);
		// Tutte le parole non trovano niente: si ripiega su una qualunque.
		expect((await cervello.cerca(ORG, "roma lontana")).map(n => n.id).sort()).toEqual(
			[a.id, b.id].sort()
		);
		expect(await cervello.cerca(ORG, "roma sconosciuta")).toHaveLength(1);
		expect(await cervello.cerca(ORG, "sconosciuta ignota")).toEqual([]);
	});

	test("«prezzi piano pro» trova «Prezzo del piano Pro»: le parole non tutte nella stessa nota", async () => {
		const prezzo = await cervello.crea(
			ORG,
			nuova({ titolo: "Prezzo del piano Pro", testo: "Costa 19 euro al mese." }),
			PERSONA
		);
		await cervello.crea(ORG, nuova({ titolo: "Altro", testo: "Niente di simile." }), PERSONA);
		expect((await cervello.cerca(ORG, "prezzi piano pro")).map(n => n.id)).toEqual([prezzo.id]);
		// Con una nota che le ha tutte, quella sola: l'OR scatta solo a mani vuote.
		const completa = await cervello.crea(
			ORG,
			nuova({ titolo: "Prezzi", testo: "Il piano Pro costa 19 euro." }),
			PERSONA
		);
		expect((await cervello.cerca(ORG, "prezzi piano pro")).map(n => n.id)).toEqual([
			completa.id
		]);
	});

	test("senza sintassi FTS, con apici e testo vuoto", async () => {
		await cervello.crea(
			ORG,
			nuova({ titolo: "Prezzi", testo: "Il piano costa 9 euro" }),
			PERSONA
		);
		expect(await cervello.cerca(ORG, "")).toEqual([]);
		expect(await cervello.cerca(ORG, "   ")).toEqual([]);
		expect(await cervello.cerca(ORG, '"')).toEqual([]);
		// Le parole di FTS sono parole come le altre: nessuna sintassi, ma nessuna
		// parola tutte insieme si ripiega su una qualunque.
		expect(await cervello.cerca(ORG, 'prezzi OR NEAR( "x')).toHaveLength(1);
		expect(await cervello.cerca(ORG, "piano AND")).toHaveLength(1);
		expect(await cervello.cerca(ORG, "sconosciuta AND NEAR")).toHaveLength(0);
		expect(await cervello.cerca(ORG, "piano")).toHaveLength(1);
		expect(await cervello.cerca(ORG, "cos*")).toHaveLength(1);
	});

	test("il titolo pesa più del testo; il limite si rispetta", async () => {
		const nelTesto = await cervello.crea(
			ORG,
			nuova({ titolo: "Primo", testo: "parla di sconti" }),
			PERSONA
		);
		const nelTitolo = await cervello.crea(
			ORG,
			nuova({ titolo: "Sconti", testo: "altro" }),
			PERSONA
		);
		expect((await cervello.cerca(ORG, "sconti")).map(n => n.id)).toEqual([
			nelTitolo.id,
			nelTesto.id
		]);
		expect(await cervello.cerca(ORG, "sconti", { limite: 1 })).toHaveLength(1);
		for (let i = 0; i < 12; i++)
			await cervello.crea(ORG, nuova({ titolo: `Nota ${i}`, testo: "comune" }), PERSONA);
		expect(await cervello.cerca(ORG, "comune")).toHaveLength(10);
	});

	test("note vive, senza testo ma con anteprima; scartate e proposte fuori da cerca", async () => {
		const a = await cervello.crea(
			ORG,
			nuova({ titolo: "Lunga", testo: "parola " + "x".repeat(500) }),
			PERSONA
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "Fuori", stato: "scartata", testo: "parola" }),
			PERSONA
		);
		await cervello.crea(
			ORG,
			nuova({
				titolo: "Lunga",
				stato: "da-rivedere",
				sostituisce: a.id,
				testo: "parola nuova"
			}),
			"Sofia"
		);
		const trovate = await cervello.cerca(ORG, "parola");
		expect(trovate.map(n => n.id)).toEqual([a.id]);
		expect(trovate[0]).not.toHaveProperty("testo");
		expect(trovate[0].anteprima).toHaveLength(160);
	});

	test("l'indice segue modifica, scarto ed eliminazione", async () => {
		const a = await cervello.crea(ORG, nuova({ titolo: "Alfa", testo: "uno" }), PERSONA);
		expect(await fts('"uno"*')).toEqual([{ rowid: a.id }]);
		await cervello.modifica(ORG, a.id, { testo: "due", titolo: "Beta" }, PERSONA);
		expect(await fts('"uno"*')).toEqual([]);
		expect(await fts('"due"*')).toEqual([{ rowid: a.id }]);
		expect(await fts('"beta"*')).toEqual([{ rowid: a.id }]);
		expect(await fts('"alfa"*')).toEqual([]);
		// Una scartata resta nell'indice ma cerca non la dà.
		await cervello.modifica(ORG, a.id, { stato: "scartata" }, PERSONA);
		expect(await cervello.cerca(ORG, "due")).toEqual([]);
		await cervello.elimina(ORG, a.id);
		expect(await fts('"due"*')).toEqual([]);
	});

	test("elenco con q cerca anche fra le proposte", async () => {
		const a = await cervello.crea(ORG, nuova({ titolo: "Alfa" }), PERSONA);
		const p = await cervello.crea(
			ORG,
			nuova({ titolo: "Alfa", stato: "da-rivedere", sostituisce: a.id, testo: "zeta" }),
			"Sofia"
		);
		expect((await cervello.elenco(ORG, { q: "zeta" })).map(n => n.id)).toEqual([p.id]);
		expect(await cervello.elenco(ORG, { q: "zeta", argomento: "seo" })).toEqual([]);
	});

	test("la tabella note_fts: FTS5, unicode61 remove_diacritics 2, creata alla prima apertura", async () => {
		await cervello.argomenti(ORG);
		const [sql] = await call(
			"db-note.leggiSql",
			{ sql: "SELECT sql FROM sqlite_master WHERE name = 'note_fts'" },
			orgMeta(ORG)
		);
		expect(sql.sql).toMatch(/fts5/i);
		expect(sql.sql).toMatch(/unicode61 remove_diacritics 2/);
		expect(sql.sql).toMatch(/titolo, argomento, testo/);
	});

	test("note già nella tabella ma non nell'indice si indicizzano alla creazione dell'indice", async () => {
		// Si scrive la riga con l'azione standard (senza indice) e solo dopo si usa il cervello.
		await call(
			"db-note.create",
			{
				orgId: ORG,
				titolo: "Vecchia",
				argomento: "Blog",
				testo: "dimenticata",
				tipo: "fatto",
				stato: "confermata",
				creato: 1,
				modificato: 1,
				modificatoDa: "x"
			},
			orgMeta(ORG)
		);
		expect((await cervello.cerca(ORG, "dimenticata")).map(n => n.titolo)).toEqual(["Vecchia"]);
	});

	test("leggiSql rifiuta tutto tranne un SELECT: niente WITH … DELETE, PRAGMA, ATTACH, seconde istruzioni", async () => {
		await cervello.crea(ORG, nuova(), PERSONA);
		for (const sql of [
			"DELETE FROM note",
			"SELECT 1; DELETE FROM note",
			"SELECT 1;DELETE FROM note",
			"SELECT 1 -- x\n; DROP TABLE note",
			"DROP TABLE note",
			"WITH x AS (SELECT 1) DELETE FROM note",
			"WITH x AS (SELECT 1) SELECT * FROM x",
			"PRAGMA journal_mode=DELETE",
			"ATTACH DATABASE '/tmp/x.sqlite' AS x",
			"SELECT * FROM note WHERE id IN (SELECT 1) UNION SELECT 1 FROM (DELETE FROM note)",
			"select load_extension('x'); vacuum"
		])
			await assert.rejects(
				call("db-note.leggiSql", { sql }, orgMeta(ORG)),
				/Solo una lettura/,
				sql
			);
		expect(await rows()).toHaveLength(1);
		// Una parola di scrittura dentro una stringa è solo testo; il punto e virgola finale va.
		expect(
			await call("db-note.leggiSql", { sql: "SELECT 'delete; update' AS x;" }, orgMeta(ORG))
		).toEqual([{ x: "delete; update" }]);
	});
});

describe("riga e indice nella stessa transazione", () => {
	function sqliteDirect(sql) {
		return new Promise((resolve, reject) => {
			const handle = new sqlite3.Database(orgDbPath(ORG), error => {
				if (error) return reject(error);
				handle.exec(`PRAGMA busy_timeout=5000; ${sql}`, errore => {
					handle.close(() => (errore ? reject(errore) : resolve()));
				});
			});
		});
	}

	test("un errore nell'indice non lascia la riga: crea, modifica, applica, elimina", async () => {
		const a = await cervello.crea(ORG, nuova({ titolo: "A", testo: "uno" }), PERSONA);
		const p = await cervello.crea(
			ORG,
			nuova({ titolo: "A", stato: "da-rivedere", sostituisce: a.id, testo: "due" }),
			"Sofia"
		);
		const prima = await rows();
		// L'indice sparisce sotto i piedi del servizio: ogni scrittura d'indice fallisce.
		await sqliteDirect("DROP TABLE note_fts");
		await assert.rejects(cervello.crea(ORG, nuova({ titolo: "Nuova" }), PERSONA), /note_fts/);
		await assert.rejects(cervello.modifica(ORG, a.id, { testo: "tre" }, PERSONA), /note_fts/);
		await assert.rejects(cervello.applica(ORG, p.id, PERSONA), /note_fts/);
		await assert.rejects(cervello.elimina(ORG, a.id), /note_fts/);
		// Niente è cambiato: né righe nuove, né il testo, né la proposta, né l'eliminata.
		expect(await rows()).toEqual(prima);
		expect(events.filter(([name]) => name === "ai.cervello.changed")).toHaveLength(2);
	});

	test("alla riapertura l'indice si rimette in ordine: righe mancanti e orfane", async () => {
		const a = await cervello.crea(ORG, nuova({ titolo: "A", testo: "alfa" }), PERSONA);
		const b = await cervello.crea(ORG, nuova({ titolo: "B", testo: "beta" }), PERSONA);
		// Una riga scritta senza indice, una riga d'indice senza nota, una nota tolta dall'indice.
		const { id: c } = await call(
			"db-note.create",
			{
				orgId: ORG,
				titolo: "C",
				argomento: "Blog",
				testo: "gamma",
				tipo: "fatto",
				stato: "confermata",
				creato: 1,
				modificato: 1,
				modificatoDa: "x"
			},
			orgMeta(ORG)
		);
		await broker.stop();
		await sqliteDirect(
			`INSERT INTO note_fts (rowid, titolo, argomento, testo) VALUES (999, 'Orfana', 'Blog', 'fantasma');
			DELETE FROM note_fts WHERE rowid = ${b.id};`
		);
		broker = new ServiceBroker({ logger: false });
		for (const service of services) broker.createService(service);
		await broker.start();
		const trovati = async match => (await fts(match)).map(riga => riga.rowid);
		expect(await trovati('"alfa"*')).toEqual([a.id]);
		expect(await trovati('"beta"*')).toEqual([b.id]);
		expect(await trovati('"gamma"*')).toEqual([c]);
		expect(await trovati('"fantasma"*')).toEqual([]);
	});

	test("due createCervello (API e flusso) condividono la coda dell'organizzazione", async () => {
		const altro = createCervello({ call });
		const risultati = await Promise.allSettled([
			cervello.crea(ORG, nuova(), PERSONA),
			altro.crea(ORG, nuova(), "Sofia")
		]);
		expect(risultati.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(await rows()).toHaveLength(1);
	});
});

describe("nota in contrasto", () => {
	test("deve essere una confermata che c'è", async () => {
		const errore = rejects(400, "Nota in contrasto non trovata");
		const conf = await cervello.crea(ORG, nuova({ titolo: "Conf" }), PERSONA);
		const riv = await cervello.crea(
			ORG,
			nuova({ titolo: "Riv", stato: "da-rivedere" }),
			"Sofia"
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "X", contrasto: 999 }), PERSONA),
			errore
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "X", contrasto: riv.id }), PERSONA),
			errore
		);
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "X", contrasto: "boh" }), PERSONA),
			errore
		);
		const ok = await cervello.crea(
			ORG,
			nuova({ titolo: "X", stato: "da-rivedere", contrasto: String(conf.id) }),
			"Sofia"
		);
		expect(ok.contrasto).toBe(conf.id);
		await assert.rejects(cervello.modifica(ORG, ok.id, { contrasto: riv.id }, PERSONA), errore);
		expect(
			(await cervello.modifica(ORG, ok.id, { contrasto: null }, PERSONA)).contrasto
		).toBeNull();
		expect(await cervello.modifica(ORG, ok.id, { contrasto: conf.id }, PERSONA)).toMatchObject({
			contrasto: conf.id
		});
		// Senza toccarlo, una nota con un contrasto rimasto senza confermata si modifica.
		await cervello.modifica(ORG, conf.id, { stato: "scartata" }, PERSONA);
		expect(await cervello.modifica(ORG, ok.id, { testo: "ok" }, PERSONA)).toMatchObject({
			contrasto: conf.id
		});
	});
});

describe("elenco e argomenti", () => {
	test("argomenti con i conteggi, senza scartate, accorpando maiuscole e accenti", async () => {
		await cervello.crea(ORG, nuova({ titolo: "1", argomento: "Blog" }), PERSONA);
		await cervello.crea(
			ORG,
			nuova({ titolo: "2", argomento: "blog", stato: "da-rivedere" }),
			"Sofia"
		);
		await cervello.crea(
			ORG,
			nuova({ titolo: "3", argomento: "Blog", stato: "scartata" }),
			PERSONA
		);
		await cervello.crea(ORG, nuova({ titolo: "4", argomento: "Àrea" }), PERSONA);
		await cervello.crea(
			ORG,
			nuova({ titolo: "5", argomento: "SEO", stato: "da-rivedere" }),
			"Sofia"
		);
		expect(await cervello.argomenti(ORG)).toEqual([
			{ argomento: "Àrea", confermate: 1, daRivedere: 0 },
			{ argomento: "Blog", confermate: 1, daRivedere: 1 },
			{ argomento: "SEO", confermate: 0, daRivedere: 1 }
		]);
	});

	test("elenco: per argomento e stato; le scartate solo se richieste; contrasto in cima", async () => {
		const c = await cervello.crea(ORG, nuova({ titolo: "Conf" }), PERSONA);
		const r1 = await cervello.crea(ORG, nuova({ titolo: "R1", stato: "da-rivedere" }), "Sofia");
		const r2 = await cervello.crea(
			ORG,
			nuova({ titolo: "R2", stato: "da-rivedere", argomento: "SEO", contrasto: c.id }),
			"Sofia"
		);
		const s = await cervello.crea(ORG, nuova({ titolo: "S", stato: "scartata" }), PERSONA);
		expect((await cervello.elenco(ORG)).map(n => n.id).sort()).toEqual(
			[c.id, r1.id, r2.id].sort()
		);
		expect((await cervello.elenco(ORG, { argomento: "blog" })).map(n => n.id).sort()).toEqual(
			[c.id, r1.id].sort()
		);
		expect((await cervello.elenco(ORG, { stato: "da-rivedere" })).map(n => n.id)).toEqual([
			r2.id,
			r1.id
		]);
		expect((await cervello.elenco(ORG, { stato: "scartata" })).map(n => n.id)).toEqual([s.id]);
		const [prima] = await cervello.elenco(ORG, { stato: "confermata" });
		expect(prima).not.toHaveProperty("testo");
		expect(prima.anteprima).toBe("La parola chiave è «qr code dinamico gratis».");
	});

	test("eliminare una nota scioglie i contrasti con lei", async () => {
		const c = await cervello.crea(ORG, nuova({ titolo: "Conf" }), PERSONA);
		const r = await cervello.crea(
			ORG,
			nuova({ titolo: "R", stato: "da-rivedere", contrasto: c.id }),
			"Sofia"
		);
		expect((await cervello.leggi(ORG, r.id)).contrasto).toBe(c.id);
		await cervello.elimina(ORG, c.id);
		expect((await cervello.leggi(ORG, r.id)).contrasto).toBeNull();
	});

	test("un'organizzazione senza note: tutto vuoto", async () => {
		expect(await cervello.argomenti(ORG)).toEqual([]);
		expect(await cervello.elenco(ORG)).toEqual([]);
		expect(await cervello.cerca(ORG, "x")).toEqual([]);
		expect(await cervello.mappa(ORG)).toEqual({ nodi: [], archi: [] });
		expect(await cervello.fissate(ORG)).toEqual([]);
	});
});

describe("le stesse letture sopra un handle sqlite3 in sola lettura", () => {
	test("cerca, leggi, argomenti, mappa e fissate danno quello del server", async () => {
		const a = await cervello.crea(
			ORG,
			nuova({ titolo: "Città", testo: "[[B]]", fissata: true }),
			PERSONA
		);
		const b = await cervello.crea(ORG, nuova({ titolo: "B", testo: "ciao" }), "Sofia");
		const file = orgDbPath(ORG);
		expect(fs.existsSync(file)).toBe(true);
		const handle = await new Promise((resolve, reject) => {
			const aperto = new sqlite3.Database(file, sqlite3.OPEN_READONLY, errore =>
				errore ? reject(errore) : resolve(aperto)
			);
		});
		try {
			const db = lettura.daSqlite3(handle);
			expect((await lettura.cerca(db, ORG, "citta")).map(n => n.id)).toEqual(
				(await cervello.cerca(ORG, "citta")).map(n => n.id)
			);
			expect(await lettura.leggi(db, ORG, b.id)).toEqual(await cervello.leggi(ORG, b.id));
			expect((await lettura.leggi(db, ORG, b.id)).citataDa.map(n => n.id)).toEqual([a.id]);
			expect(await lettura.argomenti(db, ORG)).toEqual(await cervello.argomenti(ORG));
			expect(await lettura.mappa(db, ORG)).toEqual(await cervello.mappa(ORG));
			expect(await lettura.fissate(db, ORG)).toEqual(await cervello.fissate(ORG));
			expect(await lettura.leggi(db, ORG, 999)).toBeNull();
		} finally {
			await new Promise(resolve => handle.close(resolve));
		}
	});

	test("una tabella che non c'è: niente note, non un errore", async () => {
		const file = path.join(data.dir, "vuoto.sqlite");
		const handle = await new Promise((resolve, reject) => {
			const aperto = new sqlite3.Database(file, errore =>
				errore ? reject(errore) : resolve(aperto)
			);
		});
		try {
			const db = lettura.daSqlite3(handle);
			expect(await lettura.cerca(db, ORG, "x")).toEqual([]);
			expect(await lettura.argomenti(db, ORG)).toEqual([]);
			expect(await lettura.mappa(db, ORG)).toEqual({ nodi: [], archi: [] });
		} finally {
			await new Promise(resolve => handle.close(resolve));
		}
	});
});

describe("scritture una dopo l'altra", () => {
	test("due note con lo stesso titolo create insieme: una sola passa", async () => {
		const risultati = await Promise.allSettled([
			cervello.crea(ORG, nuova(), PERSONA),
			cervello.crea(ORG, nuova(), "Sofia")
		]);
		expect(risultati.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(await rows()).toHaveLength(1);
	});
});

describe("apostrofi e virgolette tipografici", () => {
	test("normalizza(): ’ ‘ ʼ ` ´ valgono «'», le virgolette ad angolo e ricurve «\"»", () => {
		for (const forma of [
			"dell’articolo",
			"dell‘articolo",
			"dellʼarticolo",
			"dell`articolo",
			"dell´articolo"
		])
			expect(lettura.normalizza(forma)).toBe("dell'articolo");
		expect(lettura.normalizza("“Ciao” «mondo»")).toBe('"ciao" "mondo"');
	});

	test("un dipendente che riscrive «dell’articolo 8» su una confermata «dell'articolo 8» crea una proposta, non un doppione", async () => {
		const confermata = await cervello.crea(ORG, nuova(), PERSONA);
		const esito = await cervello.importaDalGiro(ORG, {
			agente: "Sofia",
			task: { id: "t-1", titolo: "Analisi" },
			testoFile: JSON.stringify([
				{
					titolo: "Parola chiave dell’articolo 8",
					argomento: "Blog",
					tipo: "decisione",
					testo: "Meglio «qr code dinamico»."
				}
			])
		});
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const note = await rows();
		expect(note).toHaveLength(2);
		expect(note.find(n => n.id !== confermata.id)).toMatchObject({
			stato: "da-rivedere",
			sostituisce: confermata.id
		});
		// E a mano: stesso titolo con l'apostrofo tipografico è 409.
		await assert.rejects(
			cervello.crea(ORG, nuova({ titolo: "Parola chiave dell’articolo 8" }), PERSONA),
			rejects(409, "Esiste già una nota con questo titolo in questo argomento")
		);
	});

	test("[[…dell’articolo 8]] si risolve alla nota «…dell'articolo 8»", async () => {
		const bersaglio = await cervello.crea(ORG, nuova(), PERSONA);
		const citante = await cervello.crea(
			ORG,
			nuova({ titolo: "Altra", testo: "Vedi [[Parola chiave dell’articolo 8]]." }),
			PERSONA
		);
		const letta = await cervello.leggi(ORG, citante.id);
		expect(letta.collegate.map(n => n.id)).toEqual([bersaglio.id]);
		expect(letta.nonTrovati).toEqual([]);
		expect((await cervello.leggi(ORG, bersaglio.id)).citataDa.map(n => n.id)).toEqual([
			citante.id
		]);
	});
});

describe("sembraSegreto", () => {
	const SEGRETI = [
		["sk-", "chiave sk-"],
		["sk-ant", "sk-ant-api03-" + "a".repeat(30)],
		["AKIA", "AKIA" + "ABCDEFGHIJ012345"],
		["chiave privata", "-----BEGIN RSA PRIVATE KEY-----\nMIIE"],
		["chiave privata", "-----BEGIN PRIVATE KEY-----"],
		["ghp_", "ghp_" + "a1".repeat(18)],
		["gho_", "gho_" + "b2".repeat(18)],
		["github_pat_", "github_pat_11AAAA_" + "c".repeat(30)],
		["slack", "xoxb-123456789012-abcdefABCDEF"],
		["slack", "xoxa-123456789012-abcdefABCDEF"],
		["slack", "xoxp-123456789012-abcdefABCDEF"],
		["Google", "AIza" + "x".repeat(35)],
		["Google OAuth", "ya29." + "a0AfH6SMB".repeat(3)],
		["nome=valore", "API_KEY=abcdefghijklmnopqrstuvwxyz"],
		["nome: valore", "client_secret: abcdefghijklmnopqrstuvwxyz012345"],
		["nome: valore, in mezzo", 'Ecco:\n- db_password = "' + "p".repeat(24) + '"\nfine'],
		["token", "Token: " + "t".repeat(20)],
		["export", "export API_KEY=" + "k".repeat(30)],
		["export con apici", `export OPENAI_API_KEY="${"k".repeat(30)}"`],
		["elenco", "- api_key: " + "k".repeat(25)],
		["elenco numerato", "1. DB_PASSWORD=" + "p".repeat(25)],
		["nome in grassetto", "**API_KEY**: " + "k".repeat(25)],
		["nome in grassetto con due punti dentro", "**API_KEY:** " + "k".repeat(25)],
		["nome fra backtick", "`SECRET_TOKEN` = `" + "s".repeat(25) + "`"],
		["testo dopo il valore", "api_key = " + "k".repeat(25) + " # chiave di produzione"],
		["commento dopo il valore", "token: " + "t".repeat(24) + " (scade a marzo)"],
		["su più righe", "Uso:\n\n  > auth_token: " + "a".repeat(22) + "\naltro"],
		["dopo > senza spazio", ">token: " + "t".repeat(24)],
		["dopo > senza spazio, in mezzo", "Uso:\n>api_key=" + "k".repeat(24) + "\nfine"]
	];

	test.each(SEGRETI)("vero: %s", (_nome, testo) => {
		// Nel primo caso il testo letterale è troppo corto: si costruisce.
		const vero = testo === "chiave sk-" ? "usa sk-" + "a".repeat(20) : testo;
		expect(sembraSegreto(vero)).toBe(true);
	});

	test.each([
		"la password scade ogni 90 giorni",
		"Il token si rinnova ogni ora",
		"password: scade ogni 90 giorni",
		"api_key: da chiedere a Leo",
		"api_key: " + "a".repeat(19),
		"risk-assessment-framework-of-the-company",
		"task-completamento-della-consegna-lunga",
		"sk-corto",
		"AKIA corto",
		"-----BEGIN CERTIFICATE-----",
		"Parola chiave: qr code dinamico gratis",
		"export PATH=/usr/local/bin:/usr/bin",
		"- la chiave: " + "x".repeat(30),
		"password:\n" + "x".repeat(30),
		"**Token**: scade ogni ora",
		"",
		null
	])("falso: %p", testo => {
		expect(sembraSegreto(testo)).toBe(false);
	});
});

describe("importaDalGiro", () => {
	const SOFIA_NOME = "Sofia";
	const TASK = { id: "2026-11-18-analisi", titolo: "Analisi del blog" };

	// Il file di un giro: le note (o un testo qualunque) come lo scrive l'agente.
	const importa = (contenuto, agente = SOFIA_NOME) =>
		cervello.importaDalGiro(ORG, {
			agente,
			task: TASK,
			testoFile: typeof contenuto === "string" ? contenuto : JSON.stringify(contenuto)
		});

	const voce = (extra = {}) => ({
		titolo: "Parola chiave dell'articolo 8",
		argomento: "Blog",
		tipo: "decisione",
		testo: "La parola chiave è «qr code dinamico gratis».",
		...extra
	});

	const tutte = async () => (await rows()).sort((a, b) => a.id - b.id);

	test("una nota nasce «da rivedere», con fonte il dipendente e il task", async () => {
		const esito = await importa([voce()]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const [nota] = await tutte();
		expect(nota).toMatchObject({
			titolo: "Parola chiave dell'articolo 8",
			argomento: "Blog",
			tipo: "decisione",
			stato: "da-rivedere",
			testo: "La parola chiave è «qr code dinamico gratis».",
			modificatoDa: "Sofia",
			sostituisce: null,
			contrasto: null
		});
		expect(nota.fonte).toStrictEqual({
			tipo: "dipendente",
			nome: "Sofia",
			taskId: TASK.id,
			taskTitolo: TASK.titolo
		});
		// La nota si trova anche nella ricerca: la scrittura passa dal cervello.
		expect(await cervello.cerca(ORG, "qr")).toHaveLength(1);
		expect(events).toContainEqual(["ai.cervello.changed", { orgId: ORG }]);
	});

	test("argomento e tipo mancanti: «Generale» e «fatto»", async () => {
		await importa([{ titolo: "Una cosa", testo: "Vale sempre." }]);
		const [nota] = await tutte();
		expect(nota).toMatchObject({ argomento: "Generale", tipo: "fatto", stato: "da-rivedere" });
	});

	test("un elenco vuoto: niente note, niente avvisi", async () => {
		expect(await importa([])).toStrictEqual({ create: 0, avvisi: [] });
		expect(await rows()).toHaveLength(0);
	});

	test("stesso titolo di una nota «da rivedere» sua: la aggiorna", async () => {
		await importa([voce()]);
		const esito = await importa([voce({ testo: "Nuova versione.", tipo: "lezione" })]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const note = await tutte();
		expect(note).toHaveLength(1);
		expect(note[0]).toMatchObject({
			testo: "Nuova versione.",
			tipo: "lezione",
			stato: "da-rivedere",
			sostituisce: null
		});
	});

	test("maiuscole e accenti non contano: «Qr Còde» è lo stesso titolo", async () => {
		await importa([voce({ titolo: "Qr code", argomento: "Blog" })]);
		await importa([voce({ titolo: "QR CÒDE", argomento: "blog", testo: "Altro." })]);
		const note = await tutte();
		expect(note).toHaveLength(1);
		expect(note[0].testo).toBe("Altro.");
	});

	test("stesso titolo di una «da rivedere» di un altro dipendente: una proposta", async () => {
		await importa([voce()], "Leo");
		const esito = await importa([voce({ testo: "Secondo me no." })]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const [prima, proposta] = await tutte();
		expect(prima).toMatchObject({ stato: "da-rivedere", sostituisce: null });
		expect(prima.testo).toBe("La parola chiave è «qr code dinamico gratis».");
		expect(proposta).toMatchObject({
			stato: "da-rivedere",
			sostituisce: prima.id,
			testo: "Secondo me no.",
			modificatoDa: "Sofia"
		});
	});

	test("stesso titolo di una confermata: una proposta, la confermata non cambia", async () => {
		const confermata = await cervello.crea(ORG, nuova(), PERSONA);
		const esito = await importa([voce({ testo: "Cambiata dal dipendente." })]);
		expect(esito.create).toBe(1);
		const [dopo, proposta] = await tutte();
		expect(dopo).toMatchObject({
			id: confermata.id,
			stato: "confermata",
			testo: confermata.testo
		});
		expect(proposta).toMatchObject({
			stato: "da-rivedere",
			sostituisce: confermata.id,
			testo: "Cambiata dal dipendente."
		});
	});

	test("la stessa proposta in un altro giro aggiorna la proposta, non ne fa un'altra", async () => {
		const confermata = await cervello.crea(ORG, nuova(), PERSONA);
		await importa([voce({ testo: "Prima." })]);
		const esito = await importa([voce({ testo: "Poi.", tipo: "lezione" })]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const note = await tutte();
		expect(note).toHaveLength(2);
		expect(note[1]).toMatchObject({
			sostituisce: confermata.id,
			testo: "Poi.",
			tipo: "lezione"
		});
	});

	test("la proposta di un altro dipendente per la stessa nota resta una sua", async () => {
		const confermata = await cervello.crea(ORG, nuova(), PERSONA);
		await importa([voce({ testo: "Di Sofia." })]);
		await importa([voce({ testo: "Di Leo." })], "Leo");
		const note = await tutte();
		expect(note.map(n => [n.sostituisce, n.testo])).toStrictEqual([
			[null, confermata.testo],
			[confermata.id, "Di Sofia."],
			[confermata.id, "Di Leo."]
		]);
	});

	test("«sostituisce» indica la nota da cambiare, anche con un titolo diverso", async () => {
		const confermata = await cervello.crea(ORG, nuova(), PERSONA);
		const esito = await importa([
			voce({
				titolo: "Parola chiave aggiornata",
				sostituisce: "parola chiave dell'ARTICOLO 8"
			})
		]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const [, proposta] = await tutte();
		expect(proposta).toMatchObject({
			titolo: "Parola chiave aggiornata",
			stato: "da-rivedere",
			sostituisce: confermata.id
		});
	});

	test("«sostituisce» in un altro argomento vale se la nota è una sola", async () => {
		const confermata = await cervello.crea(ORG, nuova({ argomento: "SEO" }), PERSONA);
		await importa([voce({ sostituisce: "Parola chiave dell'articolo 8" })]);
		const [, proposta] = await tutte();
		expect(proposta.sostituisce).toBe(confermata.id);

		// Con due note dello stesso titolo in altri argomenti non si sceglie.
		await cervello.crea(ORG, nuova({ argomento: "Social" }), PERSONA);
		const esito = await importa([
			voce({ titolo: "Un'altra", sostituisce: "Parola chiave dell'articolo 8" })
		]);
		expect(esito.avvisi).toStrictEqual([
			"Nota 1 («Un'altra»): nessuna nota «Parola chiave dell'articolo 8» da sostituire, nota creata come nuova"
		]);
		const ultima = (await tutte()).at(-1);
		expect(ultima).toMatchObject({ titolo: "Un'altra", sostituisce: null });
	});

	test("«sostituisce» che non c'è: la nota nasce nuova e un avviso lo dice", async () => {
		const esito = await importa([voce({ sostituisce: "Una nota che non esiste" })]);
		expect(esito).toStrictEqual({
			create: 1,
			avvisi: [
				"Nota 1 («Parola chiave dell'articolo 8»): nessuna nota «Una nota che non esiste» da sostituire, nota creata come nuova"
			]
		});
		const [nota] = await tutte();
		expect(nota).toMatchObject({ stato: "da-rivedere", sostituisce: null });
	});

	test("«sostituisce» sul proprio titolo e nessuna nota: nasce nuova, avviso", async () => {
		const esito = await importa([voce({ sostituisce: "Parola chiave dell'articolo 8" })]);
		expect(esito.create).toBe(1);
		expect(esito.avvisi).toHaveLength(1);
		expect((await tutte())[0].sostituisce).toBeNull();
	});

	test("«sostituisce» su una nota «da rivedere» sua: la riscrive", async () => {
		await importa([voce({ titolo: "Bozza" })]);
		await importa([
			voce({ titolo: "Altro titolo", testo: "Riscritta.", sostituisce: "Bozza" })
		]);
		const note = await tutte();
		expect(note).toHaveLength(1);
		expect(note[0]).toMatchObject({ titolo: "Bozza", testo: "Riscritta." });
	});

	test("stesso titolo di una scartata: nasce una nota nuova, la scartata resta com'è", async () => {
		const scartata = await cervello.crea(ORG, nuova({ stato: "scartata" }), PERSONA);
		const esito = await importa([voce({ testo: "Rifatta." })]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const [vecchia, nuovaNota] = await tutte();
		expect(vecchia).toMatchObject({
			id: scartata.id,
			stato: "scartata",
			testo: scartata.testo
		});
		expect(nuovaNota).toMatchObject({
			stato: "da-rivedere",
			sostituisce: null,
			testo: "Rifatta."
		});
	});

	test("lo stesso titolo in un altro argomento è un'altra nota", async () => {
		await cervello.crea(ORG, nuova({ argomento: "SEO" }), PERSONA);
		await importa([voce()]);
		const note = await tutte();
		expect(note.map(n => [n.argomento, n.sostituisce])).toStrictEqual([
			["SEO", null],
			["Blog", null]
		]);
	});

	test("lo stesso titolo due volte nel file: la seconda aggiorna la prima, una nota sola", async () => {
		const esito = await importa([voce({ testo: "Uno." }), voce({ testo: "Due." })]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const note = await tutte();
		expect(note).toHaveLength(1);
		expect(note[0].testo).toBe("Due.");
	});

	test("«contrasta» il titolo di una confermata: la nota nasce con `contrasto`", async () => {
		const confermata = await cervello.crea(ORG, nuova({ titolo: "Tono del blog" }), PERSONA);
		const esito = await importa([
			voce({ titolo: "Tono più diretto", contrasta: "tono del BLOG" })
		]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		expect((await tutte()).at(-1)).toMatchObject({
			titolo: "Tono più diretto",
			contrasto: confermata.id
		});
	});

	test("«contrasta» in un altro argomento vale se la confermata è una sola", async () => {
		const confermata = await cervello.crea(
			ORG,
			nuova({ titolo: "Tono", argomento: "Social" }),
			PERSONA
		);
		await importa([voce({ contrasta: "Tono" })]);
		expect((await tutte()).at(-1).contrasto).toBe(confermata.id);
	});

	test("«contrasta» una nota che non c'è, o non è confermata: nasce senza contrasto, avviso", async () => {
		await cervello.crea(ORG, nuova({ titolo: "Solo bozza", stato: "da-rivedere" }), PERSONA);
		const esito = await importa([
			voce({ titolo: "Una", contrasta: "Non esiste" }),
			voce({ titolo: "Due", contrasta: "Solo bozza" })
		]);
		expect(esito.create).toBe(2);
		expect(esito.avvisi).toStrictEqual([
			"Nota 1 («Una»): nessuna nota confermata «Non esiste» da contrastare, nota creata senza contrasto",
			"Nota 2 («Due»): nessuna nota confermata «Solo bozza» da contrastare, nota creata senza contrasto"
		]);
		expect((await tutte()).slice(-2).map(n => n.contrasto)).toStrictEqual([null, null]);
	});

	test("un segreto: la nota si scarta con un avviso (senza il segreto), le altre vanno", async () => {
		const chiave = "sk-" + "a1B2c3D4e5".repeat(3);
		const esito = await importa([
			voce({ titolo: "Una" }),
			voce({ titolo: "Chiave", testo: `Usa ${chiave} per le chiamate.` }),
			voce({ titolo: "Riga", testo: "api_key: " + "x".repeat(30) }),
			voce({ titolo: "Nel titolo " + chiave, testo: "Niente." }),
			voce({ titolo: "Quattro", testo: "La password scade ogni 90 giorni." })
		]);
		expect(esito.create).toBe(2);
		expect(esito.avvisi).toStrictEqual([
			"Nota 2: sembra contenere un segreto (una chiave o una password), scartata",
			"Nota 3: sembra contenere un segreto (una chiave o una password), scartata",
			"Nota 4: sembra contenere un segreto (una chiave o una password), scartata"
		]);
		expect(esito.avvisi.join("")).not.toContain(chiave);
		expect((await tutte()).map(n => n.titolo)).toStrictEqual(["Una", "Quattro"]);
		expect(JSON.stringify(await rows())).not.toContain(chiave);
	});

	test("un segreto nell'argomento: la nota si scarta con lo stesso avviso, senza il segreto", async () => {
		const chiave = "sk-" + "a1B2c3D4e5".repeat(3);
		const esito = await importa([
			voce({ titolo: "Una" }),
			voce({ titolo: "Altra", argomento: `Blog ${chiave}` })
		]);
		expect(esito.create).toBe(1);
		expect(esito.avvisi).toStrictEqual([
			"Nota 2: sembra contenere un segreto (una chiave o una password), scartata"
		]);
		expect(JSON.stringify(await rows())).not.toContain(chiave);
	});

	test("aggiornando la propria nota senza «tipo» nel file, il tipo non torna «fatto»", async () => {
		await importa([voce({ tipo: "decisione" })]);
		const { tipo, ...senzaTipo } = voce({ testo: "Un testo riscritto." });
		expect(tipo).toBe("decisione");
		const esito = await importa([senzaTipo]);
		expect(esito).toStrictEqual({ create: 1, avvisi: [] });
		const note = await tutte();
		expect(note).toHaveLength(1);
		expect(note[0]).toMatchObject({ tipo: "decisione", testo: "Un testo riscritto." });
	});

	test("una proposta senza «tipo» eredita quello della nota che vuole cambiare", async () => {
		const confermata = await cervello.crea(ORG, nuova({ tipo: "lezione" }), PERSONA);
		const { tipo, ...senzaTipo } = voce({ testo: "Un testo nuovo." });
		expect(tipo).toBe("decisione");
		await importa([senzaTipo]);
		const proposta = (await tutte()).find(n => n.sostituisce === confermata.id);
		expect(proposta).toMatchObject({ tipo: "lezione", testo: "Un testo nuovo." });
	});

	test("una nota sbagliata: ogni motivo", async () => {
		const esito = await importa([
			voce({ titolo: "Buona" }),
			voce({ titolo: "x".repeat(121) }),
			voce({ titolo: "Tipo", tipo: "romanzo" }),
			voce({ titolo: "Lunga", testo: "x".repeat(4001) }),
			voce({ titolo: "Argomento", argomento: "x".repeat(61) }),
			"una stringa",
			null,
			[],
			{ argomento: "Blog", testo: "Manca il titolo" },
			{ titolo: "Manca il testo", argomento: "Blog" }
		]);
		expect(esito.create).toBe(1);
		expect(esito.avvisi).toStrictEqual([
			`Nota 2 («${"x".repeat(59)}…»): Titolo troppo lungo: al più 120 caratteri`,
			"Nota 3 («Tipo»): Tipo non valido",
			"Nota 4 («Lunga»): Testo troppo lungo: al più 4.000 caratteri",
			"Nota 5 («Argomento»): Argomento troppo lungo: al più 60 caratteri",
			"Nota 6: non valida",
			"Nota 7: non valida",
			"Nota 8: non valida",
			"Nota 9: servono titolo e testo, scritti come testo",
			"Nota 10 («Manca il testo»): manca il testo"
		]);
		expect((await tutte()).map(n => n.titolo)).toStrictEqual(["Buona"]);
	});

	test("campi che non sono testo: la nota si scarta, «contrasta» e «sostituisce» si ignorano", async () => {
		const esito = await importa([
			{ titolo: 42, testo: "x" },
			{ titolo: "Testo numero", testo: 42 },
			{ titolo: "Argomento oggetto", testo: "x", argomento: { a: 1 } },
			{ titolo: "Tipo numero", testo: "x", tipo: 3 },
			{ titolo: "Titolo vuoto", testo: "  " },
			{ titolo: "Campi strani", testo: "x", contrasta: 5, sostituisce: ["a"] }
		]);
		expect(esito.create).toBe(1);
		expect(esito.avvisi).toStrictEqual([
			"Nota 1: servono titolo e testo, scritti come testo",
			"Nota 2 («Testo numero»): servono titolo e testo, scritti come testo",
			"Nota 3 («Argomento oggetto»): servono titolo e testo, scritti come testo",
			"Nota 4 («Tipo numero»): servono titolo e testo, scritti come testo",
			"Nota 5 («Titolo vuoto»): manca il testo",
			"Nota 6 («Campi strani»): «contrasta» non è un titolo, ignorato",
			"Nota 6 («Campi strani»): «sostituisce» non è un titolo, ignorato"
		]);
		expect((await tutte()).map(n => n.titolo)).toStrictEqual(["Campi strani"]);
	});

	test("oltre 10 note: un avviso e solo le prime 10", async () => {
		const molte = Array.from({ length: 12 }, (_, i) => voce({ titolo: `Nota ${i + 1}` }));
		const esito = await importa(molte);
		expect(esito).toStrictEqual({
			create: 10,
			avvisi: ["cervello.json ha 12 note, al più 10: le altre non sono state lette"]
		});
		expect((await tutte()).map(n => n.titolo)).toStrictEqual(
			molte.slice(0, 10).map(n => n.titolo)
		);
	});

	test("esattamente 10 note: nessun avviso", async () => {
		const dieci = Array.from({ length: 10 }, (_, i) => voce({ titolo: `Nota ${i + 1}` }));
		expect(await importa(dieci)).toStrictEqual({ create: 10, avvisi: [] });
	});

	test("un file che non si legge o non è un elenco: un avviso, nessuna nota, nessun errore", async () => {
		expect(await importa("[{")).toStrictEqual({
			create: 0,
			avvisi: ["cervello.json non è un JSON leggibile: nessuna nota"]
		});
		expect(await importa("")).toStrictEqual({
			create: 0,
			avvisi: ["cervello.json non è un JSON leggibile: nessuna nota"]
		});
		for (const valore of [voce(), "testo", 7, null]) {
			expect(await importa(JSON.stringify(valore))).toStrictEqual({
				create: 0,
				avvisi: ["cervello.json non è un elenco di note: nessuna nota"]
			});
		}
		expect(await rows()).toHaveLength(0);
	});

	test("un dipendente non fissa e non conferma: `fissata` e `stato` del file si ignorano", async () => {
		await importa([voce({ fissata: true, stato: "confermata" })]);
		const [nota] = await tutte();
		expect(nota).toMatchObject({ stato: "da-rivedere" });
		expect(Boolean(nota.fissata)).toBe(false);
	});

	test("senza il task nella fonte: la nota nasce lo stesso, col dipendente", async () => {
		await cervello.importaDalGiro(ORG, {
			agente: "Sofia",
			task: undefined,
			testoFile: JSON.stringify([voce()])
		});
		expect((await tutte())[0].fonte).toStrictEqual({
			tipo: "dipendente",
			nome: "Sofia"
		});
	});
});

describe("il blocco nel prompt", () => {
	const { systemPrompt, CERVELLO_FILE, CERVELLO_NOTE_MAX } = require("../../lib/prompts");

	test("spiega forma del file, limite, quando scrivere e quando no, sostituisce e contrasta", () => {
		const testo = systemPrompt({ nome: "Sofia", body: "Sei Sofia.", skill: [] }, undefined);
		expect(CERVELLO_FILE).toBe("cervello.json");
		expect(CERVELLO_NOTE_MAX).toBe(10);
		expect(testo).toContain("cervello.json");
		for (const parte of [
			"Al più 10 note",
			"un titolo di al più 120 caratteri, un argomento di al più 60 e un testo di al più 4.000",
			"un fatto stabile, una decisione presa o una lezione",
			"dati dei clienti",
			"chiavi, password o altri segreti",
			'"sostituisce"',
			'"contrasta"',
			"«da rivedere»"
		])
			expect(testo).toContain(parte);
	});

	test("resta corto: il prompt di ogni giro lo porta", () => {
		const senza = systemPrompt({ nome: "Sofia", body: "Sei Sofia.", skill: [] });
		const blocco = senza.slice(
			senza.indexOf("Il cervello è"),
			senza.indexOf("Il programma si chiude")
		);
		expect(blocco.length).toBeLessThan(1300);
	});
});

describe("costanti", () => {
	test("i valori della spec", () => {
		expect(cervelloLib).toMatchObject({
			TITOLO_MAX: 120,
			ARGOMENTO_MAX: 60,
			TESTO_MAX: 4000,
			TIPI: ["fatto", "decisione", "lezione", "riferimento"],
			STATI: ["da-rivedere", "confermata", "scartata"],
			FISSATE_MAX: 8,
			FISSATE_CARATTERI: 6000,
			NOTE_PER_GIRO: 10
		});
	});
});
