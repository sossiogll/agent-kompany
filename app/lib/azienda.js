"use strict";

// I limiti dell'azienda. Si controllano a ogni scrittura; il prompt di sistema
// (lib/prompts) taglia comunque a queste misure, qualunque cosa ci sia nel
// database.
const MISSIONE_MAX = 4000;
const OBIETTIVI_MAX = 12;
const OBIETTIVO_TITOLO_MAX = 120;
const OBIETTIVO_DESCRIZIONE_MAX = 1000;

// L'errore di un giro interrotto dalla pausa dell'azienda. Lo scrive il runner,
// e «Riprendi e rilancia» rimette in coda i task fermi con questo errore.
const FERMATO_IN_PAUSA = "Fermato: l'azienda era in pausa";
// L'errore di un task fermato a mano da Alessandro, in corso o in coda: resta
// fermo finché non lo riprova o lo elimina.
const FERMATO_DA_TE = "Fermato da te";

const STATI = ["attivo", "in-pausa", "raggiunto"];
const CADENZE = ["manuale", "settimanale"];
const GIORNI = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const OBIETTIVO_ID = /^ob-(\d+)$/;

// Vuoto se manca, null se non è un testo.
function textOf(value) {
	if (value === undefined || value === null) return "";
	return typeof value === "string" ? value : null;
}

const oneLine = text => text.replace(/\s+/g, " ").trim();

// I nomi degli agenti si confrontano senza badare alle maiuscole.
const key = nome =>
	String(nome ?? "")
		.trim()
		.toLowerCase();

const isoOf = now => new Date(now).toISOString();

// Un giorno vero del calendario: 2026-02-30 ha la forma giusta ma non esiste.
function isDay(text) {
	if (!DAY.test(text)) return false;
	const [y, m, d] = text.split("-").map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

// Un obiettivo che il «punto della situazione» può prendere in mano da solo:
// attivo, a cadenza settimanale e con un responsabile.
function idoneo(o) {
	return o?.stato === "attivo" && o.cadenza === "settimanale" && key(o.responsabile) !== "";
}

// Il nome canonico di un agente che esiste, o null.
const canonico = (nome, agenti) => agenti.find(a => key(a) === key(nome)) ?? null;

// Il traguardo: vuoto, oppure un numero finito più grande di zero (anche
// scritto come testo, come lo manda un campo del modulo).
function traguardoOf(value) {
	if (value === undefined || value === null || value === "") return { ok: true, value: null };
	let n = null;
	if (typeof value === "number") n = value;
	else if (typeof value === "string" && value.trim() !== "") n = Number(value);
	return Number.isFinite(n) && n > 0 ? { ok: true, value: n } : { ok: false };
}

function checkObiettivo(item, n, errors, agenti) {
	if (!item || typeof item !== "object" || Array.isArray(item)) {
		errors.push(`Obiettivo ${n} non valido`);
		return null;
	}
	const label = `Obiettivo ${n}`;
	const rawTitolo = textOf(item.titolo);
	const titolo = rawTitolo === null ? "" : oneLine(rawTitolo);
	if (!titolo) errors.push(`${label}: scrivi il titolo`);
	else if (titolo.length > OBIETTIVO_TITOLO_MAX)
		errors.push(`${label}: il titolo è lungo al massimo ${OBIETTIVO_TITOLO_MAX} caratteri`);
	const rawDescrizione = textOf(item.descrizione);
	const descrizione = rawDescrizione === null ? "" : rawDescrizione.trim();
	if (rawDescrizione === null) errors.push(`${label}: descrizione non valida`);
	else if (descrizione.length > OBIETTIVO_DESCRIZIONE_MAX)
		errors.push(
			`${label}: la descrizione è lunga al massimo ${OBIETTIVO_DESCRIZIONE_MAX} caratteri`
		);
	const stato = item.stato ?? "attivo";
	if (!STATI.includes(stato))
		errors.push(`${label}: lo stato è «attivo», «in pausa» o «raggiunto»`);
	// Facoltativa: vuota va bene, altrimenti un giorno vero.
	const rawScadenza = textOf(item.scadenza);
	const scadenza = rawScadenza === null ? "" : rawScadenza.trim();
	if (rawScadenza === null || (scadenza && !isDay(scadenza)))
		errors.push(`${label}: la scadenza è una data come 2026-12-31`);

	// Vuoto: tutti. Altrimenti nomi di agenti che esistono, senza doppioni.
	const destinatari = [];
	const rawDestinatari = item.destinatari ?? [];
	if (!Array.isArray(rawDestinatari) || !rawDestinatari.every(d => typeof d === "string")) {
		errors.push(`${label}: destinatari non validi`);
	} else {
		for (const nome of rawDestinatari.map(oneLine).filter(Boolean)) {
			const agente = canonico(nome, agenti);
			if (!agente) errors.push(`${label}: agente non trovato: ${nome}`);
			else if (!destinatari.includes(agente)) destinatari.push(agente);
		}
	}
	let responsabile = "";
	const rawResponsabile = textOf(item.responsabile);
	if (rawResponsabile === null) errors.push(`${label}: responsabile non valido`);
	else if (oneLine(rawResponsabile)) {
		responsabile = canonico(oneLine(rawResponsabile), agenti) ?? "";
		if (!responsabile) errors.push(`${label}: agente non trovato: ${oneLine(rawResponsabile)}`);
		else if (destinatari.length && !destinatari.includes(responsabile))
			errors.push(`${label}: il responsabile dev'essere fra quelli per cui è l'obiettivo`);
	}
	const traguardo = traguardoOf(item.traguardo);
	if (!traguardo.ok) errors.push(`${label}: il traguardo è un numero più grande di zero`);
	const cadenza = item.cadenza ?? "manuale";
	if (!CADENZE.includes(cadenza)) errors.push(`${label}: la cadenza è «manuale» o «settimanale»`);
	else if (cadenza === "settimanale" && !responsabile && !oneLine(rawResponsabile ?? ""))
		errors.push(`${label}: la cadenza settimanale vuole un responsabile`);
	const giorno = item.giorno ?? "lun";
	if (!GIORNI.includes(giorno)) errors.push(`${label}: il giorno è uno fra ${GIORNI.join(", ")}`);
	return {
		given: typeof item.id === "string" ? item.id : "",
		titolo,
		descrizione,
		stato,
		scadenza,
		destinatari,
		responsabile,
		traguardo: traguardo.value,
		cadenza,
		giorno
	};
}

/**
 * Missione e obiettivi come li manda la pagina Azienda. Gli id degli
 * obiettivi li dà il programma (`ob-<n>`): un id che c'era già (in
 * `previous`) resta, gli altri prendono un numero mai usato, né fra quelli
 * salvati né fra `usati` (gli obiettivoId di punti e task, anche di obiettivi
 * eliminati: un obiettivo nuovo non eredita il loro storico).
 * `agenti` sono i nomi degli agenti dell'organizzazione: destinatari e
 * responsabile vengono da lì. `idoneoDal` e `ultimoTentativo` li scrive solo il
 * server: il primo riparte da `now` quando l'obiettivo diventa idoneo o cambia
 * responsabile, cadenza o giorno (una scadenza già passata nella settimana non
 * fa partire un punto appena salvato), il secondo è sempre quello di prima.
 * Restituisce tutti gli errori insieme, come lib/permissions.
 */
function checkAzienda(params, previous = [], { agenti = [], now = new Date(), usati = [] } = {}) {
	const errors = [];
	const rawMissione = textOf(params?.missione);
	const missione = rawMissione === null ? "" : rawMissione.trim();
	if (rawMissione === null) errors.push("Missione non valida");
	else if (missione.length > MISSIONE_MAX)
		errors.push(`La missione è lunga al massimo ${MISSIONE_MAX} caratteri`);

	const list = params?.obiettivi ?? [];
	if (!Array.isArray(list)) {
		errors.push("Obiettivi non validi");
		return { errors, value: null };
	}
	if (list.length > OBIETTIVI_MAX) {
		errors.push(`Al massimo ${OBIETTIVI_MAX} obiettivi`);
		return { errors, value: null };
	}
	const checked = list.map((item, i) => checkObiettivo(item, i + 1, errors, agenti));
	if (errors.length) return { errors, value: null };

	const known = new Set(previous.map(o => o?.id));
	const numero = id => Number(OBIETTIVO_ID.exec(typeof id === "string" ? id : "")?.[1] ?? 0);
	let next = Math.max(0, ...previous.map(o => numero(o?.id)), ...[...usati].map(numero)) + 1;
	const used = new Set();
	const obiettivi = checked.map(({ given, ...obiettivo }) => {
		const id = known.has(given) && !used.has(given) ? given : `ob-${next++}`;
		used.add(id);
		const before = previous.find(o => o?.id === id && known.has(given));
		const preso = { id, ...obiettivo };
		let idoneoDal = "";
		if (idoneo(preso)) {
			const resta =
				idoneo(before) &&
				key(before.responsabile) === key(preso.responsabile) &&
				before.cadenza === preso.cadenza &&
				(before.giorno ?? "lun") === preso.giorno;
			idoneoDal = (resta && before.idoneoDal) || isoOf(now);
		}
		return {
			...preso,
			idoneoDal,
			ultimoTentativo: before?.ultimoTentativo ?? ""
		};
	});
	return { errors, value: { missione, obiettivi } };
}

// Un obiettivo com'è nel database: solo i campi salvati. Quello che arriva da
// fuori (come `ultimo`, calcolato dalle misure) non ci finisce.
function obiettivoSalvato(o) {
	return {
		id: o.id,
		titolo: o.titolo,
		descrizione: o.descrizione,
		scadenza: o.scadenza,
		stato: o.stato,
		destinatari: o.destinatari ?? [],
		responsabile: o.responsabile ?? "",
		traguardo: o.traguardo ?? null,
		cadenza: o.cadenza ?? "manuale",
		giorno: o.giorno ?? "lun",
		idoneoDal: o.idoneoDal ?? "",
		ultimoTentativo: o.ultimoTentativo ?? ""
	};
}

// Gli obiettivi attivi che riguardano `nome`: quelli per tutti o per lui.
function obiettiviPer(nome, obiettivi) {
	return (obiettivi ?? []).filter(
		o =>
			o?.stato === "attivo" &&
			((o.destinatari ?? []).length === 0 || o.destinatari.some(d => key(d) === key(nome)))
	);
}

/**
 * Gli obiettivi dopo che `nome` non c'è più: tolto dai destinatari (un
 * obiettivo che resta senza destinatari, e prima ne aveva, si mette in pausa
 * invece di allargarsi a tutti) e, se era il responsabile, senza responsabile
 * e a cadenza manuale. Non cambia l'elenco che riceve.
 */
function senzaAgente(nome, obiettivi) {
	return (obiettivi ?? []).map(o => {
		let next = o;
		const destinatari = o.destinatari ?? [];
		if (destinatari.some(d => key(d) === key(nome))) {
			const resto = destinatari.filter(d => key(d) !== key(nome));
			next = { ...next, destinatari: resto };
			if (resto.length === 0 && o.stato !== "raggiunto") next.stato = "in-pausa";
		}
		if (key(o.responsabile) === key(nome)) {
			next = { ...next, responsabile: "", cadenza: "manuale" };
		}
		if (next !== o && !idoneo(next)) next.idoneoDal = "";
		return next;
	});
}

// Chi torna in servizio (o è di nuovo attivo) riparte da ora: gli obiettivi
// idonei di cui è responsabile prendono `idoneoDal = now`.
function rinfrescaIdoneita(nome, obiettivi, now = new Date()) {
	return (obiettivi ?? []).map(o =>
		idoneo(o) && key(o.responsabile) === key(nome) ? { ...o, idoneoDal: isoOf(now) } : o
	);
}

module.exports = {
	MISSIONE_MAX,
	OBIETTIVI_MAX,
	OBIETTIVO_TITOLO_MAX,
	OBIETTIVO_DESCRIZIONE_MAX,
	FERMATO_IN_PAUSA,
	FERMATO_DA_TE,
	checkAzienda,
	idoneo,
	obiettiviPer,
	obiettivoSalvato,
	rinfrescaIdoneita,
	senzaAgente
};
