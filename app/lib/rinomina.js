"use strict";

/**
 * Rinominare un dipendente nel database dell'organizzazione. Il nome è la sua
 * chiave: compare in colonne di testo (uguaglianza esatta), in due colonne JSON
 * (note.fonte, orgs.obiettivi) e nel testo libero (tag @ nelle richieste dei
 * task; nei task non ancora fatti anche titolo, richiesta e condizioni d'attesa;
 * il nome scritto nelle istruzioni e nel diario). Qui stanno le sostituzioni
 * di testo, che non toccano il database, e il giro di SQL che le applica: tutto
 * dentro la transazione che passa chi chiama (db-agents.rinomina).
 */

// Chi è parte di un nome: lettera, cifra, «_» e «-» (il formato dei nomi dei
// dipendenti, e quello che il lettore dei tag @ legge come nome, lib/store).
const PARTE_DI_NOME = "[\\p{L}\\p{N}_-]";

function perRegex(testo) {
	return String(testo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Il nome vecchio come parola intera, scritto esattamente così: «Leo» diventa
 * «Andrea» ma «Leonardo», «Leo-Pietro» e «LEO» no. `null` e `undefined` tornano com'erano.
 */
function sostituisciParola(testo, vecchio, nuovo) {
	if (typeof testo !== "string" || !vecchio) return testo;
	const regex = new RegExp(`(?<!${PARTE_DI_NOME})${perRegex(vecchio)}(?!${PARTE_DI_NOME})`, "gu");
	return testo.replace(regex, () => nuovo);
}

/**
 * Il tag `@vecchio`, senza badare alle maiuscole, a inizio testo o dopo uno
 * spazio (come legge i tag lib/store) e seguito da un carattere che non è parte
 * di un nome: «@leo» diventa «@Andrea»; «@Leonardo», «@Leo-Pietro», «x@leo.com»
 * e «foo@Leo» no.
 */
function sostituisciTag(testo, vecchio, nuovo) {
	if (typeof testo !== "string" || !vecchio) return testo;
	const regex = new RegExp(`(?<=^|\\s)@${perRegex(vecchio)}(?!${PARTE_DI_NOME})`, "giu");
	return testo.replace(regex, () => `@${nuovo}`);
}

/**
 * Gli obiettivi con il nuovo nome come responsabile e fra i destinatari, dove
 * c'era il vecchio (uguaglianza esatta). Non modifica quelli che riceve.
 */
function rinominaObiettivi(obiettivi, vecchio, nuovo) {
	return (obiettivi ?? []).map(o => {
		if (!o || typeof o !== "object") return o;
		const next = { ...o };
		if (next.responsabile === vecchio) next.responsabile = nuovo;
		if (Array.isArray(next.destinatari))
			next.destinatari = next.destinatari.map(d => (d === vecchio ? nuovo : d));
		return next;
	});
}

// Le colonne di testo che contengono il nome di un dipendente, a uguaglianza
// esatta. Le tabelle che non ci sono (organizzazione mai aperta da quel
// servizio) non hanno righe da cambiare.
const COLONNE = [
	["agents", "nome"],
	["agents", "rispondeA"],
	["tasks", "agente"],
	["tasks", "propostoDa"],
	["tasks", "approvatoDa"],
	["tasks", "creatoDa"],
	["tasks", "modificheDa"],
	["activity", "agente"],
	["runs", "agente"],
	["punti", "agente"],
	["documenti", "modificatoDa"],
	["note", "modificatoDa"],
	["campagne", "creatoDa"]
];

// Le colonne con il nome di chi ha fatto qualcosa e, accanto, se è un
// dipendente o una persona: cambiano solo le righe del dipendente, non quelle
// di una persona che si chiama come lui.
const COLONNE_CON_TIPO = [
	["documenti", "autore", "autoreTipo"],
	["uscite", "autore", "autoreTipo"],
	["grafiche", "agganciataDa", "agganciataTipo"]
];

// Le tabelle dove un task è nominato da `taskId`: se ci sono righe del
// dipendente, la bacheca di quel task va aggiornata.
const CON_TASK = ["activity", "runs", "punti"];

// Le fasi in cui un task è chiuso: il suo testo è lavoro consegnato. Nel flusso
// (lib/store, lib/workflow) l'unica è «fatto»; ogni altra fase è ancora aperta.
const FASI_FINALI = ["fatto"];

// La colonna `attese` (JSON) con il nome nuovo nel `testo` delle condizioni;
// il resto di ogni attesa resta com'è. Una colonna che non si legge, o senza
// condizioni da cambiare, torna com'era (la stessa stringa).
function attesePerNome(colonna, vecchio, nuovo) {
	let lista;
	try {
		lista = JSON.parse(colonna);
	} catch {
		return colonna;
	}
	if (!Array.isArray(lista)) return colonna;
	let cambiata = false;
	const nuove = lista.map(attesa => {
		if (attesa?.tipo !== "condizione") return attesa;
		const testo = sostituisciParola(attesa.testo, vecchio, nuovo);
		if (testo === attesa.testo) return attesa;
		cambiata = true;
		return { ...attesa, testo };
	});
	return cambiata ? JSON.stringify(nuove) : colonna;
}

// Una colonna JSON da leggere: illeggibile è un errore e la transazione torna
// indietro.
function leggiJson(testo, dove) {
	try {
		return JSON.parse(testo);
	} catch {
		throw new Error(`${dove} non è leggibile: la rinomina non è stata fatta`);
	}
}

// LIKE ignora le maiuscole solo per le lettere ASCII: per un nome con altre
// lettere il filtro sul testo si ferma a «contiene @».
function soloAscii(testo) {
	return /^[\x20-\x7e]+$/.test(testo);
}

function perLike(testo) {
	return testo.replace(/[\\%_]/g, "\\$&");
}

/**
 * Cambia `vecchio` in `nuovo` in tutto il database dell'organizzazione, nella
 * transazione `trx` (knex). Risponde con gli id dei task toccati, per gli
 * eventi: quelli con una colonna o la richiesta cambiata e quelli con righe di
 * diario, esecuzioni o punti cambiati.
 */
async function rinominaDipendente(trx, vecchio, nuovo) {
	// Il blocco in scrittura prima di ogni lettura: la transazione di knex parte
	// «deferred», e una lettura seguita da una scrittura, se un'altra connessione
	// ha scritto nel frattempo, fallisce subito con SQLITE_BUSY (busy_timeout non
	// vale per quel passaggio). Una scrittura vuota prende il blocco, e chi
	// scrive prima di noi si aspetta.
	await trx.raw("UPDATE agents SET id = id WHERE 0");
	const esistenti = new Set(
		(await trx.raw("SELECT name FROM sqlite_master WHERE type = 'table'")).map(r => r.name)
	);
	const c = tabella => esistenti.has(tabella);
	const tasks = new Set();
	const taskDi = righe => {
		for (const riga of righe) if (riga.taskId) tasks.add(riga.taskId);
	};

	// I task toccati si leggono prima di cambiare le colonne.
	if (c("tasks")) {
		const righe = await trx("tasks")
			.select("id")
			.where(q => {
				for (const [t, col] of COLONNE) if (t === "tasks") q.orWhere(col, vecchio);
			});
		for (const { id } of righe) tasks.add(id);
	}
	for (const tabella of CON_TASK) {
		if (!c(tabella)) continue;
		taskDi(await trx(tabella).distinct("taskId").where("agente", vecchio));
	}

	// Ogni colonna con questo nome è del dipendente: chi chiama (agents.rinomina)
	// rifiuta prima un nome che è anche di una persona dell'organizzazione, come
	// può essere per un agente di prima della regola.
	for (const [tabella, colonna] of COLONNE)
		if (c(tabella))
			await trx(tabella)
				.where(colonna, vecchio)
				.update({ [colonna]: nuovo });
	// Chi ha scritto un documento o un'uscita, chi ha agganciato una grafica:
	// solo se è un dipendente, non una persona che si chiama come lui.
	for (const [tabella, colonna, tipo] of COLONNE_CON_TIPO)
		if (c(tabella))
			await trx(tabella)
				.where({ [colonna]: vecchio, [tipo]: "dipendente" })
				.update({ [colonna]: nuovo });

	// La fonte di una nota: { tipo, nome, … }, il nome cambia se è un dipendente.
	// Una fonte illeggibile non dice chi sia: resta com'è.
	if (c("note")) {
		const righe = await trx("note")
			.select("id", "fonte")
			.whereRaw("instr(fonte, ?) > 0", [vecchio]);
		for (const { id, fonte } of righe) {
			let dati;
			try {
				dati = JSON.parse(fonte);
			} catch {
				continue;
			}
			if (dati?.tipo !== "dipendente" || dati.nome !== vecchio) continue;
			await trx("note")
				.where({ id })
				.update({ fonte: JSON.stringify({ ...dati, nome: nuovo }) });
		}
	}

	// Il testo libero si legge solo per le righe che contengono il nome. I tag @
	// cambiano in ogni task. Nei task non ancora fatti cambia anche il nome
	// scritto per intero (titolo, richiesta e testo delle condizioni d'attesa):
	// sono le istruzioni che i dipendenti eseguiranno. Quelli fatti sono lavoro
	// consegnato e restano com'erano.
	if (c("tasks")) {
		const righe = await trx("tasks")
			.select("id", "fase", "titolo", "richiesta", "attese")
			.where(q => {
				q.where(t => {
					t.whereRaw("instr(richiesta, '@') > 0");
					if (soloAscii(vecchio))
						t.whereRaw("richiesta LIKE ? ESCAPE '\\'", [`%@${perLike(vecchio)}%`]);
				}).orWhere(t => {
					t.whereNotIn("fase", FASI_FINALI).whereRaw(
						"(instr(titolo, ?) > 0 OR instr(richiesta, ?) > 0 OR instr(attese, ?) > 0)",
						[vecchio, vecchio, vecchio]
					);
				});
			});
		for (const riga of righe) {
			const aperto = !FASI_FINALI.includes(riga.fase);
			const cambi = {};
			let richiesta = sostituisciTag(riga.richiesta, vecchio, nuovo);
			if (aperto) {
				richiesta = sostituisciParola(richiesta, vecchio, nuovo);
				const titolo = sostituisciParola(riga.titolo, vecchio, nuovo);
				if (titolo !== riga.titolo) cambi.titolo = titolo;
				const attese = attesePerNome(riga.attese, vecchio, nuovo);
				if (attese !== riga.attese) cambi.attese = attese;
			}
			if (richiesta !== riga.richiesta) cambi.richiesta = richiesta;
			if (!Object.keys(cambi).length) continue;
			await trx("tasks").where({ id: riga.id }).update(cambi);
			tasks.add(riga.id);
		}
	}
	if (c("agents")) {
		const righe = await trx("agents")
			.select("id", "istruzioni")
			.whereRaw("instr(istruzioni, ?) > 0", [vecchio]);
		for (const { id, istruzioni } of righe) {
			const nuove = sostituisciParola(istruzioni, vecchio, nuovo);
			if (nuove !== istruzioni)
				await trx("agents").where({ id }).update({ istruzioni: nuove });
		}
	}
	if (c("activity")) {
		const righe = await trx("activity")
			.select("id", "taskId", "text")
			.whereRaw("instr(text, ?) > 0", [vecchio]);
		for (const { id, taskId, text } of righe) {
			const nuovoTesto = sostituisciParola(text, vecchio, nuovo);
			if (nuovoTesto === text) continue;
			await trx("activity").where({ id }).update({ text: nuovoTesto });
			taskDi([{ taskId }]);
		}
	}

	// Gli obiettivi dell'organizzazione (JSON): per ultimi, un testo che non si
	// legge fa tornare indietro tutto.
	if (c("orgs")) {
		const righe = await trx("orgs").select("id", "obiettivi");
		for (const { id, obiettivi } of righe) {
			if (obiettivi === null || obiettivi === undefined || obiettivi === "") continue;
			const lista = leggiJson(obiettivi, "Gli obiettivi dell'organizzazione");
			if (!Array.isArray(lista))
				throw new Error("Gli obiettivi dell'organizzazione non sono un elenco");
			const nuovi = rinominaObiettivi(lista, vecchio, nuovo);
			if (JSON.stringify(nuovi) !== JSON.stringify(lista))
				await trx("orgs")
					.where({ id })
					.update({ obiettivi: JSON.stringify(nuovi) });
		}
	}

	return [...tasks];
}

module.exports = { sostituisciParola, sostituisciTag, rinominaObiettivi, rinominaDipendente };
