"use strict";

// Decide quali avvisi mandare, confrontando il riepilogo di adesso con quanto
// già notificato. Funzione pura: lo stato è un oggetto semplice, serializzabile.
//
// stato = { chiavi: ["<orgId>|<taskId>|<tipo>", …] }: le coppie task+stato
// presenti all'ultimo giro. Un task che esce da uno stato sparisce dall'elenco
// e, se rientra, viene notificato di nuovo.
//
// Le uscite da pubblicare (`daPubblicare` del riepilogo) hanno un tipo loro,
// «pubblicare», con chiave `<orgId>|uscita-<id>|pubblicare`: valgono solo
// quando la loro ora è arrivata (a Roma), quindi una di domani o delle 10:30
// alle 10:29 non è ancora fra le coppie e, quando lo diventa, è una novità.

// Le etichette dei canali, le stesse del server (ETICHETTA_CANALE).
const ETICHETTA_CANALE = {
	linkedin: "LinkedIn",
	facebook: "Facebook",
	instagram: "Instagram",
	youtube: "YouTube",
	tiktok: "TikTok",
	altro: "Altro"
};

// Senza ora l'uscita è da fare dalle 9:00 del suo giorno.
const ORA_SENZA_ORA = "09:00";

const FORMATO_ROMA = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23"
});

// Giorno (YYYY-MM-DD) e ora (HH:MM) di Roma all'istante `ms`.
function romaDi(ms) {
	const p = Object.fromEntries(FORMATO_ROMA.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
	return { giorno: `${p.year}-${p.month}-${p.day}`, ora: `${p.hour}:${p.minute}` };
}

// L'ora dell'uscita è arrivata: giorno passato, o oggi con l'ora (9:00 se manca) già suonata.
function oraArrivata(voce, adesso) {
	if (!voce || typeof voce.data !== "string") return false;
	const roma = romaDi(adesso);
	if (voce.data < roma.giorno) return true;
	if (voce.data > roma.giorno) return false;
	const ora = typeof voce.ora === "string" && voce.ora ? voce.ora : ORA_SENZA_ORA;
	return ora <= roma.ora;
}

function coppie(riepilogo, adesso) {
	const trovate = [];
	for (const org of (riepilogo && riepilogo.orgs) || []) {
		for (const task of org.daDecidere || []) {
			trovate.push({ orgId: org.id, taskId: task.id, titolo: task.titolo, tipo: "decidere" });
		}
		for (const task of org.inErrore || []) {
			trovate.push({ orgId: org.id, taskId: task.id, titolo: task.titolo, tipo: "errore" });
		}
		for (const uscita of org.daPubblicare || []) {
			if (!oraArrivata(uscita, adesso)) continue;
			const canale = ETICHETTA_CANALE[uscita.canale] ?? ETICHETTA_CANALE.altro;
			trovate.push({ orgId: org.id, uscitaId: uscita.id, titolo: `${canale} · ${uscita.account}`, tipo: "pubblicare" });
		}
	}
	return trovate;
}

const chiave = (c) => `${c.orgId}|${c.uscitaId === undefined ? c.taskId : `uscita-${c.uscitaId}`}|${c.tipo}`;

function nuove(prima, riepilogo, adesso = Date.now()) {
	// Riepilogo non disponibile (sessione scaduta, server fermo): non si sa
	// nulla di nuovo, quindi niente avvisi e lo stato resta com'è.
	if (riepilogo === null || riepilogo === undefined) {
		return { avvisi: [], stato: prima || { chiavi: [] } };
	}
	const attuali = coppie(riepilogo, adesso);
	const stato = { chiavi: attuali.map(chiave) };
	// Al primo giro si memorizza e basta: all'avvio non arrivano avvisi vecchi.
	if (prima === null || prima === undefined) return { avvisi: [], stato };
	const giaNotificate = new Set(prima.chiavi);
	const avvisi = attuali.filter((c) => !giaNotificate.has(chiave(c)));
	return { avvisi, stato };
}

module.exports = { nuove };
