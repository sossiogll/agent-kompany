"use strict";

const assert = require("node:assert/strict");

const { GIORNI, prossimaScadenza, puntoDovuto, scadenzaPrecedente } = require("../../lib/cadenza");

const at = iso => Date.parse(iso);

describe("le scadenze della cadenza, alle 8:00 di Roma", () => {
	test("i giorni, da domenica", () => {
		expect(GIORNI).toStrictEqual(["dom", "lun", "mar", "mer", "gio", "ven", "sab"]);
	});

	test("l'ultimo lunedì alle 8:00, d'inverno", () => {
		assert.equal(
			scadenzaPrecedente(at("2026-11-18T10:00:00Z"), "lun"),
			at("2026-11-16T07:00:00Z")
		);
	});

	test("lunedì alle 7:59 di Roma: la scadenza è quella del lunedì prima", () => {
		assert.equal(
			scadenzaPrecedente(at("2026-11-16T06:59:00Z"), "lun"),
			at("2026-11-09T07:00:00Z")
		);
		// Alle 8:00 in punto è già quella del giorno.
		assert.equal(
			scadenzaPrecedente(at("2026-11-16T07:00:00Z"), "lun"),
			at("2026-11-16T07:00:00Z")
		);
	});

	test("con l'ora legale", () => {
		assert.equal(
			scadenzaPrecedente(at("2027-03-30T12:00:00Z"), "lun"),
			at("2027-03-29T06:00:00Z")
		);
	});

	test("la domenica del cambio d'ora", () => {
		// 31 ottobre 2027 alle 12:00 di Roma: già l'ora solare (UTC+1).
		assert.equal(
			scadenzaPrecedente(at("2027-10-31T11:00:00Z"), "dom"),
			at("2027-10-31T07:00:00Z")
		);
	});

	test("la prossima scadenza: dopo now, anche nel giorno giusto", () => {
		assert.equal(
			prossimaScadenza(at("2026-11-18T10:00:00Z"), "lun"),
			at("2026-11-23T07:00:00Z")
		);
		assert.equal(
			prossimaScadenza(at("2026-11-16T06:59:00Z"), "lun"),
			at("2026-11-16T07:00:00Z")
		);
		assert.equal(
			prossimaScadenza(at("2026-11-16T07:00:00Z"), "lun"),
			at("2026-11-23T07:00:00Z")
		);
		// Attraverso il cambio d'ora di primavera.
		assert.equal(
			prossimaScadenza(at("2027-03-23T12:00:00Z"), "lun"),
			at("2027-03-29T06:00:00Z")
		);
	});
});

describe("puntoDovuto", () => {
	// Idoneo da mercoledì 11 novembre 2026.
	const OBIETTIVO = {
		id: "ob-1",
		titolo: "100 clienti",
		stato: "attivo",
		cadenza: "settimanale",
		giorno: "lun",
		responsabile: "Sofia",
		idoneoDal: "2026-11-11T10:00:00.000Z",
		ultimoTentativo: ""
	};
	// Lunedì 16 novembre alle 8:01 di Roma.
	const LUNEDI = at("2026-11-16T07:01:00Z");
	const dovuto = (fields = {}, extra = {}) =>
		puntoDovuto({
			obiettivo: { ...OBIETTIVO, ...fields },
			aperto: false,
			agenteOk: true,
			now: LUNEDI,
			...extra
		});

	test("idoneo da mercoledì: il giovedì dopo no, il primo punto aspetta il lunedì", () => {
		assert.equal(dovuto({}, { now: at("2026-11-12T10:00:00Z") }), false);
		assert.equal(dovuto(), true);
	});

	test("già tentato dopo la scadenza: no", () => {
		assert.equal(dovuto({ ultimoTentativo: "2026-11-16T07:00:30.000Z" }), false);
		// Tentato prima della scadenza: sì.
		assert.equal(dovuto({ ultimoTentativo: "2026-11-09T07:05:00.000Z" }), true);
	});

	test("con un punto aperto: no", () => {
		assert.equal(dovuto({}, { aperto: true }), false);
	});

	test("in pausa, manuale o senza responsabile: no", () => {
		assert.equal(dovuto({ stato: "in-pausa" }), false);
		assert.equal(dovuto({ stato: "raggiunto" }), false);
		assert.equal(dovuto({ cadenza: "manuale" }), false);
		assert.equal(dovuto({ responsabile: "" }), false);
	});

	test("responsabile disattivato o senza plugin: no", () => {
		assert.equal(dovuto({}, { agenteOk: false }), false);
	});

	test("Mac spento per tre lunedì: un punto solo, poi più niente fino al prossimo", () => {
		const obiettivo = {
			...OBIETTIVO,
			idoneoDal: "2026-10-20T10:00:00.000Z",
			ultimoTentativo: "2026-10-26T07:05:00.000Z"
		};
		const now = at("2026-11-16T09:00:00Z");
		assert.equal(puntoDovuto({ obiettivo, aperto: false, agenteOk: true, now }), true);
		// startPunto scrive ultimoTentativo = adesso.
		const dopo = { ...obiettivo, ultimoTentativo: new Date(now).toISOString() };
		assert.equal(puntoDovuto({ obiettivo: dopo, aperto: false, agenteOk: true, now }), false);
		assert.equal(
			puntoDovuto({
				obiettivo: dopo,
				aperto: false,
				agenteOk: true,
				now: at("2026-11-20T09:00:00Z")
			}),
			false
		);
		// Il lunedì dopo, di nuovo.
		assert.equal(
			puntoDovuto({
				obiettivo: dopo,
				aperto: false,
				agenteOk: true,
				now: at("2026-11-23T07:00:00Z")
			}),
			true
		);
	});

	test("senza idoneoDal o con un giorno che non c'è: no", () => {
		assert.equal(dovuto({ idoneoDal: "" }), false);
		assert.equal(dovuto({ giorno: "lunedì" }), false);
	});
});
