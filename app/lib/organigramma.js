"use strict";

// L'albero degli agenti: ognuno risponde a un altro agente, o alla direzione
// (rispondeA vuoto). Funzioni pure su [{ nome, rispondeA, avviaDaSe, attivo }];
// i nomi si confrontano senza maiuscole.

const key = nome =>
	String(nome || "")
		.trim()
		.toLowerCase();

const trovaAgente = (nome, agents) => (agents || []).find(a => key(a.nome) === key(nome));

const perNome = (a, b) => a.localeCompare(b, "it", { sensitivity: "base" });

// Gli agenti che rispondono direttamente a `nome`.
const diretti = (nome, agents) =>
	(agents || []).filter(a => key(a.rispondeA) !== "" && key(a.rispondeA) === key(nome));

// I sottoposti diretti e indiretti, senza `nome`, ordinati. Visita in ampiezza
// che ignora i nodi già visti: un ciclo nei dati vecchi non blocca.
function ramoDi(nome, agents) {
	const visti = new Set([key(nome)]);
	const ramo = [];
	let coda = [nome];
	while (coda.length) {
		const prossimi = [];
		for (const capo of coda) {
			for (const a of diretti(capo, agents)) {
				if (visti.has(key(a.nome))) continue;
				visti.add(key(a.nome));
				ramo.push(a.nome);
				prossimi.push(a.nome);
			}
		}
		coda = prossimi;
	}
	return ramo.sort(perNome);
}

// Decide chi ha almeno un sottoposto diretto.
const decide = (nome, agents) => diretti(nome, agents).length > 0;

// Il «Risponde a» di un agente: vuoto = la direzione; altrimenti il nome
// canonico di un altro agente che non sia nel suo ramo.
function checkRispondeA(nome, value, agents) {
	if (value === undefined || value === null) return { errors: [], value: "" };
	if (typeof value !== "string") return { errors: ["«Risponde a» non valido"], value: "" };
	const testo = value.trim();
	if (testo === "") return { errors: [], value: "" };
	const capo = trovaAgente(testo, agents);
	if (!capo) return { errors: [`Agente non trovato: ${testo}`], value: "" };
	if (key(capo.nome) === key(nome)) {
		return { errors: [`${nome} non può rispondere a sé stesso`], value: "" };
	}
	if (ramoDi(nome, agents).some(n => key(n) === key(capo.nome))) {
		return { errors: [`${nome} non può rispondere a ${capo.nome}: è nel suo ramo`], value: "" };
	}
	return { errors: [], value: capo.nome };
}

// A chi può mandare una proposta: a sé stesso e al suo ramo.
const aChiPuoProporre = (nome, agents) => [nome, ...ramoDi(nome, agents)];

// Un agente avvia subito (senza approvazione) solo se lo ha scelto e decide.
function avviaSubito(nome, agents) {
	const agente = trovaAgente(nome, agents);
	return Boolean(agente && agente.avviaDaSe) && decide(nome, agents);
}

// Se `nome` esce dall'organigramma, chi rispondeva a lui passa al suo capo.
function dopoRimozione(nome, agents) {
	const agente = trovaAgente(nome, agents);
	const sopra = agente ? agente.rispondeA || "" : "";
	return diretti(nome, agents)
		.map(a => ({ nome: a.nome, rispondeA: sopra }))
		.sort((a, b) => perNome(a.nome, b.nome));
}

module.exports = {
	diretti,
	ramoDi,
	decide,
	checkRispondeA,
	aChiPuoProporre,
	avviaSubito,
	dopoRimozione
};
