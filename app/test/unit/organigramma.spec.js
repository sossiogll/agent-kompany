"use strict";

const {
	ramoDi,
	decide,
	checkRispondeA,
	aChiPuoProporre,
	avviaSubito,
	dopoRimozione
} = require("../../lib/organigramma");

const agents = [
	{ nome: "Sofia", rispondeA: "", avviaDaSe: true, attivo: true },
	{ nome: "Leo", rispondeA: "Sofia", avviaDaSe: true, attivo: true },
	{ nome: "Marco", rispondeA: "Sofia", avviaDaSe: false, attivo: true },
	{ nome: "Ada", rispondeA: "Leo", avviaDaSe: false, attivo: true }
];

test("ramoDi: diretti e indiretti", () =>
	expect(ramoDi("sofia", agents)).toStrictEqual(["Ada", "Leo", "Marco"]));

test("decide solo chi ha sottoposti", () => {
	expect(decide("Leo", agents)).toBe(true);
	expect(decide("Marco", agents)).toBe(false);
});

test("checkRispondeA: vuoto è la direzione, nome canonico", () => {
	expect(checkRispondeA("Marco", null, agents)).toStrictEqual({ errors: [], value: "" });
	expect(checkRispondeA("Marco", "leo", agents)).toStrictEqual({ errors: [], value: "Leo" });
});

test("checkRispondeA: niente sé stesso, niente ramo, niente sconosciuti", () => {
	expect(checkRispondeA("Leo", "Leo", agents).errors).toStrictEqual([
		"Leo non può rispondere a sé stesso"
	]);
	expect(checkRispondeA("Sofia", "Ada", agents).errors).toStrictEqual([
		"Sofia non può rispondere a Ada: è nel suo ramo"
	]);
	expect(checkRispondeA("Leo", "Zoe", agents).errors).toStrictEqual(["Agente non trovato: Zoe"]);
	expect(checkRispondeA("Leo", 3, agents).errors).toStrictEqual(["«Risponde a» non valido"]);
});

test("aChiPuoProporre: sé stesso e il ramo", () => {
	expect(aChiPuoProporre("Leo", agents)).toStrictEqual(["Leo", "Ada"]);
	expect(aChiPuoProporre("Marco", agents)).toStrictEqual(["Marco"]);
});

test("avviaSubito vale solo per chi decide", () => {
	expect(avviaSubito("Leo", agents)).toBe(true);
	expect(avviaSubito("Ada", [...agents.slice(0, 3), { ...agents[3], avviaDaSe: true }])).toBe(
		false
	);
});

test("dopoRimozione: i sottoposti salgono di un livello", () => {
	expect(dopoRimozione("Leo", agents)).toStrictEqual([{ nome: "Ada", rispondeA: "Sofia" }]);
	expect(dopoRimozione("Sofia", agents)).toStrictEqual([
		{ nome: "Leo", rispondeA: "" },
		{ nome: "Marco", rispondeA: "" }
	]);
});

test("ramoDi: un ciclo nei dati vecchi non blocca", () => {
	const ciclo = [
		{ nome: "A", rispondeA: "B" },
		{ nome: "B", rispondeA: "A" }
	];
	expect(ramoDi("A", ciclo)).toStrictEqual(["B"]);
});
