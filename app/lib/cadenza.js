"use strict";

/**
 * La cadenza del punto della situazione: un obiettivo settimanale ha la sua
 * scadenza ogni settimana, nel suo giorno, alle 8:00 di Roma (ora legale o
 * solare). Qui solo il calcolo; chi controlla e crea il task è lib/workflow.
 */

// Come Date.getDay(): 0 è domenica.
const GIORNI = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];

const ORA = 8;

// Data e ora di Roma di un istante, come in prompts.js (ROMA_DAY).
const ROMA = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23"
});

function romaDi(ms) {
	const parts = Object.fromEntries(ROMA.formatToParts(ms).map(p => [p.type, p.value]));
	return {
		anno: Number(parts.year),
		mese: Number(parts.month),
		giorno: Number(parts.day),
		ora: Number(parts.hour),
		minuto: Number(parts.minute)
	};
}

// Le 8:00 di Roma del giorno di calendario `utcDay` (mezzanotte UTC di quel
// giorno): Roma è avanti di una o di due ore, e alle 8 l'ora non cambia mai.
function ottoDi(utcDay) {
	for (const avanti of [1, 2]) {
		const t = utcDay + (ORA - avanti) * 60 * 60 * 1000;
		const r = romaDi(t);
		if (r.ora === ORA && r.minuto === 0) return t;
	}
	throw new Error("Ora di Roma non calcolabile");
}

function indiceDi(giorno) {
	const indice = GIORNI.indexOf(giorno);
	if (indice < 0) throw new RangeError(`Giorno non valido: ${giorno}`);
	return indice;
}

// Le scadenze di `giorno` vicine a `now`, dalla settimana prima a quella dopo,
// in ordine.
function scadenzeVicine(now, giorno) {
	const indice = indiceDi(giorno);
	const { anno, mese, giorno: oggi } = romaDi(now);
	const result = [];
	for (let d = -7; d <= 7; d++) {
		const day = Date.UTC(anno, mese - 1, oggi + d);
		if (new Date(day).getUTCDay() === indice) result.push(ottoDi(day));
	}
	return result;
}

/** L'ultima volta (≤ `now`) che a Roma era `giorno` alle 8:00, in ms. */
function scadenzaPrecedente(now, giorno) {
	return scadenzeVicine(now, giorno)
		.filter(t => t <= now)
		.at(-1);
}

/** La prossima volta (> `now`) che a Roma sarà `giorno` alle 8:00, in ms. */
function prossimaScadenza(now, giorno) {
	return scadenzeVicine(now, giorno).find(t => t > now);
}

/**
 * Il punto dell'obiettivo è da fare adesso: settimanale, attivo, con un
 * responsabile in grado di farlo (`agenteOk`: c'è, è attivo e ha plugin),
 * nessun punto aperto, una scadenza passata dopo che è diventato idoneo e
 * nessun tentativo da quella scadenza in poi. Un Mac spento per settimane
 * recupera con un punto solo.
 */
function puntoDovuto({ obiettivo, aperto, agenteOk, now }) {
	const o = obiettivo ?? {};
	if (o.stato !== "attivo" || o.cadenza !== "settimanale") return false;
	if (!String(o.responsabile ?? "").trim() || !agenteOk || aperto) return false;
	if (!GIORNI.includes(o.giorno)) return false;
	const s = scadenzaPrecedente(now, o.giorno);
	if (!(s > Date.parse(o.idoneoDal))) return false;
	// Vuoto (o illeggibile): mai tentato.
	return !(Date.parse(o.ultimoTentativo) >= s);
}

module.exports = { GIORNI, prossimaScadenza, puntoDovuto, scadenzaPrecedente };
