"use strict";

const assert = require("node:assert/strict");

const {
	ATTESE_MAX,
	TESTO_MAX,
	TIPI,
	cleanAttese,
	describe: describeAttese,
	hasCycle,
	romeDay,
	romeMidnight
} = require("../../lib/attese");
const { WorkflowError } = require("../../lib/workflow");

const at = iso => Date.parse(iso);
const taskIds = new Set(["t1", "t2", "me"]);
const ctx = (extra = {}) => ({ selfId: "me", taskIds, ...extra });

function fails(input, message, options = ctx()) {
	try {
		cleanAttese(input, options);
	} catch (error) {
		assert.ok(error instanceof WorkflowError);
		assert.equal(error.status, 400);
		assert.equal(error.message, message);
		return;
	}
	assert.fail(`Doveva fallire con «${message}»`);
}

describe("le costanti", () => {
	test("limiti e tipi", () => {
		assert.equal(ATTESE_MAX, 5);
		assert.equal(TESTO_MAX, 300);
		assert.deepEqual(TIPI, ["data", "task", "condizione"]);
	});
});

describe("romeDay e romeMidnight", () => {
	test("il giorno di Roma di un istante, in qualunque fuso del Mac", () => {
		const old = process.env.TZ;
		process.env.TZ = "America/New_York";
		try {
			assert.equal(romeDay(at("2027-03-27T22:30:00Z")), "2027-03-27");
			assert.equal(romeDay(at("2027-03-27T23:10:00Z")), "2027-03-28");
		} finally {
			if (old === undefined) delete process.env.TZ;
			else process.env.TZ = old;
		}
	});

	test("la mezzanotte di Roma, d'inverno, d'estate e col cambio d'ora", () => {
		assert.equal(romeMidnight("2026-11-17"), at("2026-11-16T23:00:00Z"));
		assert.equal(romeMidnight("2026-07-01"), at("2026-06-30T22:00:00Z"));
		assert.equal(romeMidnight("2027-03-28"), at("2027-03-27T23:00:00Z"));
		assert.equal(romeMidnight("2027-03-29"), at("2027-03-28T22:00:00Z"));
		assert.equal(romeMidnight("2026-10-25"), at("2026-10-24T22:00:00Z"));
		assert.equal(romeMidnight("2026-10-26"), at("2026-10-25T23:00:00Z"));
	});
});

describe("cleanAttese", () => {
	test("senza lista, nessuna attesa", () => {
		assert.deepEqual(cleanAttese(undefined, ctx()), []);
		assert.deepEqual(cleanAttese(null, ctx()), []);
		assert.deepEqual(cleanAttese([], ctx()), []);
	});

	test("al più 5 attese", () => {
		const sei = Array.from({ length: 6 }, () => ({ tipo: "condizione", testo: "x" }));
		fails(sei, "Al più 5 attese per task");
		assert.equal(cleanAttese(sei.slice(0, 5), ctx()).length, 5);
	});

	test("attesa non valida", () => {
		fails("a1", "Attesa non valida");
		fails([null], "Attesa non valida");
		fails(["x"], "Attesa non valida");
		fails([{ tipo: "boh" }], "Attesa non valida");
		fails([{}], "Attesa non valida");
	});

	test("data non valida", () => {
		const message = "Data non valida: usa AAAA-MM-GG";
		fails([{ tipo: "data" }], message);
		fails([{ tipo: "data", data: "12/01/2027" }], message);
		fails([{ tipo: "data", data: "2027-02-30" }], message);
		fails([{ tipo: "data", data: "2027-13-01" }], message);
		fails([{ tipo: "data", data: 20270112 }], message);
	});

	test("un task che non esiste, o se stesso", () => {
		fails([{ tipo: "task", taskId: "zzz" }], "Il task «zzz» non esiste");
		fails([{ tipo: "task" }], "Il task «» non esiste");
		fails([{ tipo: "task", taskId: "me" }], "Un task non può aspettare se stesso");
	});

	test("la condizione: obbligatoria e al più 300 caratteri", () => {
		fails([{ tipo: "condizione" }], "Scrivi la condizione");
		fails([{ tipo: "condizione", testo: "   " }], "Scrivi la condizione");
		const message = "Condizione troppo lunga: al più 300 caratteri";
		fails([{ tipo: "condizione", testo: "x".repeat(301) }], message);
		const ok = cleanAttese([{ tipo: "condizione", testo: "x".repeat(300) }], ctx());
		assert.equal(ok[0].testo.length, 300);
	});

	test("normalizza: id nuovi, testo ripulito, fatta mai dalla richiesta", () => {
		const out = cleanAttese(
			[
				{ tipo: "data", data: "2027-01-12", testo: " dopo l'Epifania ", extra: 1 },
				{ tipo: "task", taskId: "t1", fatta: { da: "io", il: 1 } },
				{ tipo: "condizione", testo: "  il   rilascio\n" }
			],
			ctx()
		);
		assert.deepEqual(out, [
			{ id: "a1", tipo: "data", data: "2027-01-12", testo: "dopo l'Epifania", fatta: null },
			{ id: "a2", tipo: "task", taskId: "t1", fatta: null },
			{ id: "a3", tipo: "condizione", testo: "il rilascio", fatta: null }
		]);
	});

	test("tiene id e fatta di un'attesa già presente, assegna id non usati agli altri", () => {
		const fatta = { da: "Alessandro", il: 1000 };
		const existing = [
			{ id: "a1", tipo: "condizione", testo: "via libera", fatta },
			{ id: "a3", tipo: "data", data: "2027-01-12", fatta: null }
		];
		const out = cleanAttese(
			[
				{ id: "a1", tipo: "condizione", testo: "via libera" },
				{ tipo: "task", taskId: "t2" },
				{ id: "a3", tipo: "data", data: "2027-01-12" },
				{ id: "zz", tipo: "condizione", testo: "altro" }
			],
			ctx({ existing })
		);
		assert.deepEqual(
			out.map(a => a.id),
			["a1", "a2", "a3", "a4"]
		);
		assert.deepEqual(out[0].fatta, fatta);
		assert.equal(out[1].fatta, null);
	});

	test("un'attesa cambiata nel contenuto o nel tipo perde la fatta", () => {
		const fatta = { da: "Alessandro", il: 1000 };
		const existing = [{ id: "a1", tipo: "condizione", testo: "via libera", fatta }];
		const changed = cleanAttese([{ id: "a1", tipo: "condizione", testo: "altro" }], ctx({ existing }));
		assert.equal(changed[0].id, "a1");
		assert.equal(changed[0].fatta, null);
		const retyped = cleanAttese([{ id: "a1", tipo: "task", taskId: "t1" }], ctx({ existing }));
		assert.equal(retyped[0].fatta, null);
	});

	test("lo stesso id due volte: il secondo ne prende uno nuovo", () => {
		const existing = [{ id: "a1", tipo: "condizione", testo: "x", fatta: null }];
		const out = cleanAttese(
			[
				{ id: "a1", tipo: "condizione", testo: "x" },
				{ id: "a1", tipo: "condizione", testo: "x" }
			],
			ctx({ existing })
		);
		assert.deepEqual(
			out.map(a => a.id),
			["a1", "a2"]
		);
	});
});

describe("describe", () => {
	const NOW = at("2026-11-17T10:00:00Z");
	const vuoti = new Map();
	const task = attese => ({ id: "me", attese });
	const viste = (attese, tasks = vuoti, now = NOW) =>
		describeAttese(task(attese), { tasks, now });

	test("senza attese: pronto, prontoDa null", () => {
		assert.deepEqual(viste([]), { attese: [], pronto: true, prontoDa: null });
		assert.deepEqual(describeAttese({ id: "me" }, { tasks: vuoti, now: NOW }), {
			attese: [],
			pronto: true,
			prontoDa: null
		});
	});

	test("data al confine di mezzanotte di Roma, anche col cambio d'ora", () => {
		const old = process.env.TZ;
		process.env.TZ = "America/New_York";
		try {
			const attesa = { id: "a1", tipo: "data", data: "2027-03-28", fatta: null };
			// 27/3 23:30 a Roma (22:30Z): non ancora.
			const prima = viste([attesa], vuoti, at("2027-03-27T22:30:00Z"));
			assert.equal(prima.attese[0].soddisfatta, false);
			assert.equal(prima.pronto, false);
			assert.equal(prima.prontoDa, null);
			// 28/3 00:10 a Roma (23:10Z del 27): sì.
			const dopo = viste([attesa], vuoti, at("2027-03-27T23:10:00Z"));
			assert.equal(dopo.attese[0].soddisfatta, true);
			assert.equal(dopo.pronto, true);
			assert.equal(dopo.prontoDa, at("2027-03-27T23:00:00Z"));
		} finally {
			if (old === undefined) delete process.env.TZ;
			else process.env.TZ = old;
		}
	});

	test("task: da fare no, fatto sì, con titolo e fase", () => {
		const attesa = { id: "a1", tipo: "task", taskId: "t1", fatta: null };
		const aperto = new Map([["t1", { titolo: "Sitemap", fase: "da-fare", fineUltimoGiro: null }]]);
		const r1 = viste([attesa], aperto);
		assert.equal(r1.attese[0].soddisfatta, false);
		assert.equal(r1.attese[0].titolo, "Sitemap");
		assert.equal(r1.attese[0].fase, "da-fare");
		assert.equal(r1.attese[0].eliminato, undefined);
		assert.equal(r1.pronto, false);
		const chiuso = new Map([
			["t1", { titolo: "Sitemap", fase: "fatto", fineUltimoGiro: at("2026-11-16T09:00:00Z") }]
		]);
		const r2 = viste([attesa], chiuso);
		assert.equal(r2.attese[0].soddisfatta, true);
		assert.equal(r2.pronto, true);
		assert.equal(r2.prontoDa, at("2026-11-16T09:00:00Z"));
	});

	test("task eliminato: non soddisfatta, eliminato true; con fatta sì", () => {
		const attesa = { id: "a1", tipo: "task", taskId: "t1", fatta: null };
		const r1 = viste([attesa]);
		assert.equal(r1.attese[0].soddisfatta, false);
		assert.equal(r1.attese[0].eliminato, true);
		assert.equal(r1.attese[0].titolo, undefined);
		const fatta = { ...attesa, fatta: { da: "Alessandro", il: at("2026-11-17T08:00:00Z") } };
		const r2 = viste([fatta]);
		assert.equal(r2.attese[0].soddisfatta, true);
		assert.equal(r2.attese[0].eliminato, true);
		assert.equal(r2.prontoDa, at("2026-11-17T08:00:00Z"));
	});

	test("task segnato a mano ma esistente e non in Fatto: soddisfatta, vale fatta.il", () => {
		const attesa = {
			id: "a1",
			tipo: "task",
			taskId: "t1",
			fatta: { da: "Luca", il: at("2026-11-17T07:00:00Z") }
		};
		const tasks = new Map([["t1", { titolo: "X", fase: "errore", fineUltimoGiro: at("2026-11-10T07:00:00Z") }]]);
		const r = viste([attesa], tasks);
		assert.equal(r.attese[0].soddisfatta, true);
		assert.equal(r.prontoDa, at("2026-11-17T07:00:00Z"));
	});

	test("condizione: con fatta sì, senza no", () => {
		const senza = { id: "a1", tipo: "condizione", testo: "via libera", fatta: null };
		assert.equal(viste([senza]).attese[0].soddisfatta, false);
		const con = { ...senza, fatta: { da: "Alessandro", il: at("2026-11-17T09:00:00Z") } };
		const r = viste([con]);
		assert.equal(r.attese[0].soddisfatta, true);
		assert.equal(r.prontoDa, at("2026-11-17T09:00:00Z"));
	});

	test("prontoDa è il massimo dei momenti; null se una manca", () => {
		const tasks = new Map([
			["t1", { titolo: "A", fase: "fatto", fineUltimoGiro: at("2026-11-16T12:00:00Z") }]
		]);
		const attese = [
			{ id: "a1", tipo: "data", data: "2026-11-10", fatta: null },
			{ id: "a2", tipo: "task", taskId: "t1", fatta: null },
			{ id: "a3", tipo: "condizione", testo: "ok", fatta: { da: "A", il: at("2026-11-15T12:00:00Z") } }
		];
		const r = viste(attese, tasks);
		assert.equal(r.pronto, true);
		assert.equal(r.prontoDa, at("2026-11-16T12:00:00Z"));
		const manca = viste([...attese, { id: "a4", tipo: "condizione", testo: "no", fatta: null }], tasks);
		assert.equal(manca.pronto, false);
		assert.equal(manca.prontoDa, null);
	});

	test("tutte soddisfatte ma nessun momento noto: prontoDa è 0, non null", () => {
		// Un task in Fatto senza giri (fineUltimoGiro null): è pronto, ma da quando
		// non si sa. null vale solo «senza attese» o «non pronto».
		const attesa = { id: "a1", tipo: "task", taskId: "t1", fatta: null };
		const tasks = new Map([["t1", { titolo: "A", fase: "fatto", fineUltimoGiro: null }]]);
		const r = viste([attesa], tasks);
		assert.equal(r.pronto, true);
		assert.equal(r.prontoDa, 0);
	});

	test("non cambia il task né le attese date", () => {
		const attese = [{ id: "a1", tipo: "condizione", testo: "x", fatta: null }];
		const copia = JSON.parse(JSON.stringify(attese));
		viste(attese);
		assert.deepEqual(attese, copia);
	});
});

describe("hasCycle", () => {
	const aspetta = id => [{ id: "a1", tipo: "task", taskId: id, fatta: null }];

	test("A aspetta B e B aspetta A: ciclo", () => {
		const all = new Map([["B", aspetta("A")]]);
		assert.equal(hasCycle("A", aspetta("B"), all), true);
	});

	test("B non aspetta A: nessun ciclo", () => {
		const all = new Map([["B", []]]);
		assert.equal(hasCycle("A", aspetta("B"), all), false);
		assert.equal(hasCycle("A", aspetta("C"), all), false);
		assert.equal(hasCycle("A", [{ id: "a1", tipo: "data", data: "2027-01-01", fatta: null }], all), false);
	});
});
