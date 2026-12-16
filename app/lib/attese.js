"use strict";

// Le attese di un task: quello che deve succedere prima che si possa partire
// (una data, un altro task in Fatto, una condizione a parole). Si salvano nella
// colonna `attese` del task; «soddisfatta» e «pronto» non si salvano mai, si
// calcolano a ogni lettura (describe).

const ATTESE_MAX = 5;
const TESTO_MAX = 300;
const TIPI = ["data", "task", "condizione"];

const GIORNO = /^(\d{4})-(\d{2})-(\d{2})$/;
const ORA = 3_600_000;

// La data di un istante a Roma, come «2026-11-16»: non dipende dal fuso del Mac.
const ROMA_DAY = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
});

function romeDay(ms) {
	const parts = Object.fromEntries(ROMA_DAY.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
	return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * L'istante (ms) della mezzanotte di Roma di un giorno «AAAA-MM-GG». Il cambio
 * d'ora è alle 2 di notte, quindi la mezzanotte è sempre a UTC+1 o UTC+2.
 */
function romeMidnight(day) {
	const match = GIORNO.exec(day);
	if (!match) throw new Error(`Data non valida: ${day}`);
	const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	for (const offset of [2 * ORA, ORA]) {
		const candidate = utc - offset;
		if (romeDay(candidate) === day && romeDay(candidate - 1) !== day) return candidate;
	}
	throw new Error(`Data non valida: ${day}`);
}

// WorkflowError sta in lib/workflow, che userà questa libreria: si carica solo
// quando serve, per non fare un giro di require.
function fail(message) {
	const { WorkflowError } = require("./workflow");
	throw new WorkflowError(400, message);
}

function isDay(value) {
	if (typeof value !== "string") return false;
	const match = GIORNO.exec(value);
	if (!match) return false;
	// Il 30 febbraio non esiste: la data deve tornare uguale.
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return date.toISOString().slice(0, 10) === value;
}

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

// Ciò che identifica un'attesa: se cambia, la sua «È pronto» non vale più.
function sameKind(a, b) {
	return a.tipo === b.tipo && a.data === b.data && a.taskId === b.taskId && a.testo === b.testo;
}

/**
 * Valida e normalizza la lista di attese che arriva da una persona (o da una
 * proposta già tradotta in `taskId`). Dalle attese già presenti con lo stesso
 * `id` tiene l'`id` e la `fatta`, se l'attesa è rimasta uguale; la `fatta` che
 * arriva dalla richiesta non si legge mai.
 */
function cleanAttese(input, { selfId, existing = [], taskIds = new Set() } = {}) {
	if (input === undefined || input === null) return [];
	if (!Array.isArray(input)) fail("Attesa non valida");
	if (input.length > ATTESE_MAX) fail(`Al più ${ATTESE_MAX} attese per task`);

	const before = new Map((existing ?? []).map(attesa => [attesa.id, attesa]));
	const used = new Set(before.keys());
	const taken = new Set();
	const clean = input.map(item => {
		if (!item || typeof item !== "object" || Array.isArray(item)) fail("Attesa non valida");
		if (!TIPI.includes(item.tipo)) fail("Attesa non valida");
		if (item.testo !== undefined && item.testo !== null && typeof item.testo !== "string")
			fail("Attesa non valida");
		const testo = oneLine(item.testo);
		const attesa = { tipo: item.tipo };
		if (item.tipo === "data") {
			if (!isDay(item.data)) fail("Data non valida: usa AAAA-MM-GG");
			attesa.data = item.data;
		} else if (item.tipo === "task") {
			const taskId = typeof item.taskId === "string" ? item.taskId.trim() : "";
			if (taskId && taskId === selfId) fail("Un task non può aspettare se stesso");
			if (!taskId || !taskIds.has(taskId)) fail(`Il task «${taskId}» non esiste`);
			attesa.taskId = taskId;
		} else if (!testo) {
			fail("Scrivi la condizione");
		}
		if (testo.length > TESTO_MAX) fail(`Condizione troppo lunga: al più ${TESTO_MAX} caratteri`);
		if (testo) attesa.testo = testo;
		return { attesa, id: typeof item.id === "string" ? item.id : "" };
	});

	// Prima gli id che restano, poi quelli nuovi: a1, a2, … non usati.
	const kept = clean.map(({ attesa, id }) => {
		const prima = before.get(id);
		if (!prima || taken.has(id)) return null;
		taken.add(id);
		return prima;
	});
	let next = 1;
	const fresh = () => {
		while (used.has(`a${next}`) || taken.has(`a${next}`)) next++;
		const id = `a${next}`;
		taken.add(id);
		return id;
	};
	return clean.map(({ attesa }, index) => {
		const prima = kept[index];
		const id = prima ? prima.id : fresh();
		const fatta = prima && sameKind(prima, attesa) ? (prima.fatta ?? null) : null;
		return { id, ...attesa, fatta: attesa.tipo === "data" ? null : fatta };
	});
}

/**
 * Le attese di un task come le vede chi legge: ognuna con `soddisfatta` (e, per
 * un task, il suo `titolo` e la sua `fase`, o `eliminato: true`), poi `pronto`
 * (tutte soddisfatte, vero anche senza attese) e `prontoDa`, il momento in cui
 * l'ultima si è soddisfatta: null solo senza attese o se una manca; 0 se sono
 * tutte soddisfatte ma nessuna ha un momento noto (un task in Fatto senza giri).
 * `tasks`: Map id → { titolo, fase, fineUltimoGiro }.
 */
function describe(task, { tasks, now }) {
	const today = romeDay(now);
	const momenti = [];
	const attese = (task.attese ?? []).map(attesa => {
		const fatta = attesa.fatta ?? null;
		const vista = { ...attesa, fatta };
		let soddisfatta = false;
		let momento = null;
		if (attesa.tipo === "data") {
			soddisfatta = today >= attesa.data;
			if (soddisfatta) momento = romeMidnight(attesa.data);
		} else if (attesa.tipo === "task") {
			const altro = tasks.get(attesa.taskId);
			if (altro) {
				vista.titolo = altro.titolo;
				vista.fase = altro.fase;
			} else {
				vista.eliminato = true;
			}
			soddisfatta = Boolean(fatta) || altro?.fase === "fatto";
			if (soddisfatta) momento = fatta ? fatta.il : (altro.fineUltimoGiro ?? null);
		} else {
			soddisfatta = Boolean(fatta);
			if (soddisfatta) momento = fatta.il;
		}
		vista.soddisfatta = soddisfatta;
		if (Number.isFinite(momento)) momenti.push(momento);
		return vista;
	});
	const pronto = attese.every(attesa => attesa.soddisfatta);
	const prontoDa = attese.length && pronto ? Math.max(0, ...momenti) : null;
	return { attese, pronto, prontoDa };
}

/**
 * Il task `id` con queste attese chiude un giro con un altro task? Solo i cicli
 * diretti (A aspetta B e B aspetta A), come la spec; `allTasks`: id → attese.
 */
function hasCycle(id, attese, allTasks) {
	return (attese ?? []).some(
		attesa =>
			attesa.tipo === "task" &&
			(allTasks.get(attesa.taskId) ?? []).some(
				altra => altra.tipo === "task" && altra.taskId === id
			)
	);
}

module.exports = {
	ATTESE_MAX,
	TESTO_MAX,
	TIPI,
	cleanAttese,
	describe,
	hasCycle,
	romeDay,
	romeMidnight
};
