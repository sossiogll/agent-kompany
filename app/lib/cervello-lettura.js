"use strict";

// La lettura del cervello (le note dell'azienda), senza dipendenze: gira sia
// dentro il server, sopra le chiamate ai servizi dati, sia nel server MCP
// «cervello» di un giro, che apre org.sqlite in sola lettura in un altro
// processo. Per questo ogni funzione prende `db`, un'interfaccia minima:
//
//   db.all(sql, params) -> Promise<righe>
//
// - nel server: `all` chiama db-note.leggiSql (vedi lib/cervello);
// - in un processo a parte: daSqlite3(handle) su un handle sqlite3.

const SENZA_SEGNI = /\p{M}/gu;
// Gli apostrofi e le virgolette tipografici valgono quelli dritti: «dell’articolo»
// e «dell'articolo» sono la stessa cosa.
const APOSTROFI = /[‘’ʼ`´]/g;
const VIRGOLETTE = /[“”«»]/g;

const ANTEPRIMA = 160;
const LIMITE_PREDEFINITO = 10;
const LIMITE_ELENCO = 500;

// Le colonne di una nota intera, e di una nota senza testo (con l'anteprima).
const COLONNE =
	"id, orgId, titolo, argomento, testo, tipo, stato, fissata, fonte, creato, modificato, modificatoDa, contrasto, sostituisce";
const COLONNE_BREVI =
	"id, orgId, titolo, argomento, tipo, stato, fissata, fonte, creato, modificato, modificatoDa, contrasto, sostituisce, substr(testo, 1, 400) AS anteprima";

/**
 * Senza accenti né maiuscole, con gli spazi ridotti e gli apostrofi e le
 * virgolette tipografici resi dritti: il confronto di titoli e argomenti.
 */
function normalizza(testo) {
	return String(testo ?? "")
		.normalize("NFD")
		.replace(SENZA_SEGNI, "")
		.replace(APOSTROFI, "'")
		.replace(VIRGOLETTE, '"')
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

/** I titoli fra `[[ ]]` di un testo, nell'ordine e senza doppioni. */
function collegamenti(testo) {
	const titoli = [];
	const visti = new Set();
	for (const trovato of String(testo ?? "").matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
		const titolo = trovato[1].replace(/\s+/g, " ").trim();
		const chiave = normalizza(titolo);
		if (!titolo || visti.has(chiave)) continue;
		visti.add(chiave);
		titoli.push(titolo);
	}
	return titoli;
}

function jsonOggetto(valore) {
	if (valore && typeof valore === "object") return valore;
	try {
		const letto = JSON.parse(valore);
		return letto && typeof letto === "object" ? letto : {};
	} catch {
		return {};
	}
}

/** Una riga della tabella `note` come la vede il resto del programma. */
function daRiga(riga) {
	const nota = {
		id: riga.id,
		orgId: riga.orgId,
		titolo: riga.titolo,
		argomento: riga.argomento,
		tipo: riga.tipo,
		stato: riga.stato,
		fissata: Boolean(riga.fissata),
		fonte: jsonOggetto(riga.fonte),
		creato: riga.creato ?? null,
		modificato: riga.modificato ?? null,
		modificatoDa: riga.modificatoDa ?? "",
		contrasto: riga.contrasto ?? null,
		sostituisce: riga.sostituisce ?? null
	};
	if ("testo" in riga) nota.testo = riga.testo ?? "";
	if ("anteprima" in riga)
		nota.anteprima = String(riga.anteprima ?? "")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, ANTEPRIMA);
	return nota;
}

/** Un handle sqlite3 (anche aperto in sola lettura) come interfaccia `db`. */
function daSqlite3(handle) {
	return {
		all: (sql, params = []) =>
			new Promise((resolve, reject) =>
				handle.all(sql, params, (errore, righe) =>
					errore ? reject(errore) : resolve(righe)
				)
			)
	};
}

/**
 * Apre `percorso` in sola lettura (OPEN_READONLY, mai creato): ogni scrittura,
 * anche una nascosta in una query, fallisce. `sqlite3` è il modulo, passato da
 * chi lo carica (questo file resta senza dipendenze). Il database lo scrive
 * un altro processo (WAL): se è occupato si aspetta fino a 5 secondi.
 */
function apriSolaLettura(sqlite3, percorso) {
	return new Promise((resolve, reject) => {
		const handle = new sqlite3.Database(percorso, sqlite3.OPEN_READONLY, errore => {
			if (errore) return reject(errore);
			handle.configure("busyTimeout", 5000);
			resolve(handle);
		});
	});
}

// La tabella manca (un'organizzazione che non ha mai usato il cervello, letta
// da un processo che non la crea): niente note, non un errore.
function senzaTabella(errore) {
	return /no such table/i.test(String(errore?.message ?? errore));
}

async function tutte(db, sql, params) {
	try {
		return await db.all(sql, params);
	} catch (errore) {
		if (senzaTabella(errore)) return [];
		throw errore;
	}
}

/** Una nota intera, di qualunque stato; null se non c'è. */
async function nota(db, orgId, id) {
	const [riga] = await tutte(db, `SELECT ${COLONNE} FROM note WHERE orgId = ? AND id = ?`, [
		orgId,
		id
	]);
	return riga ? daRiga(riga) : null;
}

/**
 * La nota viva con questo titolo e argomento (senza badare a maiuscole e
 * accenti): confermata o «da rivedere» che non è una proposta di
 * aggiornamento. Le proposte e le scartate non contano. `escludi` è l'id di
 * una nota da non considerare (quella che si sta cambiando).
 */
async function trovaViva(db, orgId, { titolo, argomento }, { escludi = null } = {}) {
	const righe = await tutte(
		db,
		"SELECT id, titolo, argomento FROM note WHERE orgId = ? AND sostituisce IS NULL AND stato IN ('confermata', 'da-rivedere') ORDER BY id",
		[orgId]
	);
	const chiaveTitolo = normalizza(titolo);
	const chiaveArgomento = normalizza(argomento);
	const trovata = righe.find(
		riga =>
			riga.id !== escludi &&
			normalizza(riga.titolo) === chiaveTitolo &&
			normalizza(riga.argomento) === chiaveArgomento
	);
	return trovata ? nota(db, orgId, trovata.id) : null;
}

/** Gli argomenti con il numero di note confermate e da rivedere (le scartate non contano). */
async function argomenti(db, orgId) {
	const righe = await tutte(
		db,
		"SELECT argomento, stato, COUNT(*) AS n FROM note WHERE orgId = ? AND stato IN ('confermata', 'da-rivedere') GROUP BY argomento, stato",
		[orgId]
	);
	// Lo stesso argomento scritto con un'altra maiuscola o un accento è uno solo.
	const perChiave = new Map();
	for (const riga of righe) {
		const chiave = normalizza(riga.argomento);
		const voce = perChiave.get(chiave) ?? {
			argomento: riga.argomento,
			confermate: 0,
			daRivedere: 0
		};
		if (riga.stato === "confermata") voce.confermate += riga.n;
		else voce.daRivedere += riga.n;
		perChiave.set(chiave, voce);
	}
	return [...perChiave.entries()]
		.sort(([a], [b]) => a.localeCompare(b, "it"))
		.map(([, voce]) => voce);
}

// Una query di ricerca per FTS5: ogni parola fra virgolette, come prefisso, tutte
// richieste. Niente sintassi di FTS5 da fuori (AND, NEAR, colonne, apici).
// `unione`: " " (tutte le parole) o " OR " (almeno una).
function matchFts(testo, unione = " ") {
	const parole = String(testo ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
	return parole
		.slice(0, 12)
		.map(parola => `"${parola}"*`)
		.join(unione);
}

// Le note che combaciano con `testo`, dalla più pertinente (il titolo pesa più
// dell'argomento, e l'argomento più del testo).
async function ricerca(db, orgId, testo, { limite, stati, proposte }) {
	const match = matchFts(testo);
	if (!match) return [];
	const segnaposti = stati.map(() => "?").join(", ");
	const sql = `SELECT n.id, n.orgId, n.titolo, n.argomento, n.tipo, n.stato, n.fissata, n.fonte, n.creato, n.modificato, n.modificatoDa, n.contrasto, n.sostituisce, substr(n.testo, 1, 400) AS anteprima
		FROM note_fts JOIN note n ON n.id = note_fts.rowid
		WHERE note_fts MATCH ? AND n.orgId = ? AND n.stato IN (${segnaposti})${proposte ? "" : " AND n.sostituisce IS NULL"}
		ORDER BY bm25(note_fts, 8.0, 3.0, 1.0), n.id
		LIMIT ?`;
	const cerca = corrispondenza => tutte(db, sql, [corrispondenza, orgId, ...stati, limite]);
	let righe = await cerca(match);
	// Nessuna nota ha tutte le parole («prezzi piano pro» contro «Prezzo del piano
	// Pro»): si riprova con una qualunque, sempre dalla più pertinente.
	if (righe.length === 0 && match.includes(" ")) righe = await cerca(matchFts(testo, " OR "));
	return righe.map(daRiga);
}

/**
 * Cerca nelle note vive (confermate e da rivedere, senza le proposte di
 * aggiornamento): titolo, argomento e testo, senza badare a maiuscole e
 * accenti, con le parole anche a metà. Al più `limite` note, senza testo.
 */
function cerca(db, orgId, testo, { limite = LIMITE_PREDEFINITO } = {}) {
	return ricerca(db, orgId, testo, {
		limite,
		stati: ["confermata", "da-rivedere"],
		proposte: false
	});
}

/**
 * Le note, senza testo: tutte tranne le scartate, o solo quelle di `stato`;
 * di un `argomento`; che combaciano con `q` (come cerca, ma con le proposte).
 */
async function elenco(db, orgId, { argomento, stato, q } = {}) {
	const stati = stato ? [stato] : ["confermata", "da-rivedere"];
	let note;
	if (q && String(q).trim()) {
		note = await ricerca(db, orgId, q, { limite: LIMITE_ELENCO, stati, proposte: true });
	} else {
		const segnaposti = stati.map(() => "?").join(", ");
		const righe = await tutte(
			db,
			`SELECT ${COLONNE_BREVI} FROM note WHERE orgId = ? AND stato IN (${segnaposti}) ORDER BY modificato DESC, id DESC`,
			[orgId, ...stati]
		);
		note = righe.map(daRiga);
	}
	if (argomento) {
		const chiave = normalizza(argomento);
		note = note.filter(item => normalizza(item.argomento) === chiave);
	}
	// Nella coda da rivedere quelle in contrasto con una confermata stanno in cima.
	if (stato === "da-rivedere")
		note = [
			...note.filter(item => item.contrasto !== null),
			...note.filter(item => item.contrasto === null)
		];
	return note;
}

// Le note a cui un collegamento può arrivare (confermate e da rivedere, mai
// proposte né scartate), col testo, e l'indice per titolo.
async function grafo(db, orgId) {
	const righe = await tutte(
		db,
		"SELECT id, titolo, argomento, tipo, stato, fissata, testo FROM note WHERE orgId = ? AND sostituisce IS NULL AND stato IN ('confermata', 'da-rivedere') ORDER BY id",
		[orgId]
	);
	const note = righe.map(riga => ({
		id: riga.id,
		titolo: riga.titolo,
		argomento: riga.argomento,
		tipo: riga.tipo,
		stato: riga.stato,
		fissata: Boolean(riga.fissata),
		testo: riga.testo ?? ""
	}));
	const perTitolo = new Map();
	for (const item of note) {
		const chiave = normalizza(item.titolo);
		perTitolo.set(chiave, [...(perTitolo.get(chiave) ?? []), item]);
	}
	/**
	 * La nota a cui porta `[[titolo]]` scritto in una nota dell'argomento
	 * `argomento`: nel suo argomento prima, poi in tutti; a parità, la confermata
	 * prima di quella da rivedere.
	 */
	function risolvi(titolo, argomento) {
		const candidate = perTitolo.get(normalizza(titolo)) ?? [];
		const mio = normalizza(argomento);
		const punti = item =>
			(normalizza(item.argomento) === mio ? 0 : 2) + (item.stato === "confermata" ? 0 : 1);
		return [...candidate].sort((a, b) => punti(a) - punti(b) || a.id - b.id)[0] ?? null;
	}
	return { note, risolvi };
}

const riassunto = ({ id, titolo, argomento, stato }) => ({ id, titolo, argomento, stato });

/**
 * Una nota intera con i titoli delle note che cita (`collegate`: i [[…]] che
 * si risolvono; `nonTrovati`: quelli che non portano a niente) e di quelle che
 * la citano (`citataDa`, che sono solo note vive). null se non c'è.
 */
async function leggi(db, orgId, id) {
	const trovata = await nota(db, orgId, id);
	if (!trovata) return null;
	const { note, risolvi } = await grafo(db, orgId);
	const collegate = [];
	const nonTrovati = [];
	for (const titolo of collegamenti(trovata.testo)) {
		const bersaglio = risolvi(titolo, trovata.argomento);
		if (!bersaglio) nonTrovati.push(titolo);
		else if (bersaglio.id !== trovata.id && !collegate.some(item => item.id === bersaglio.id))
			collegate.push(riassunto(bersaglio));
	}
	const citataDa = note
		.filter(
			altra =>
				altra.id !== trovata.id &&
				collegamenti(altra.testo).some(
					titolo => risolvi(titolo, altra.argomento)?.id === trovata.id
				)
		)
		.map(riassunto);
	return { ...trovata, collegate, nonTrovati, citataDa };
}

/** I nodi (le note vive) e gli archi (i [[…]] risolti, da → a) per la mappa. */
async function mappa(db, orgId) {
	const { note, risolvi } = await grafo(db, orgId);
	const archi = [];
	const visti = new Set();
	for (const da of note) {
		for (const titolo of collegamenti(da.testo)) {
			const a = risolvi(titolo, da.argomento);
			if (!a || a.id === da.id || visti.has(`${da.id}>${a.id}`)) continue;
			visti.add(`${da.id}>${a.id}`);
			archi.push({ da: da.id, a: a.id });
		}
	}
	return {
		nodi: note.map(({ id, titolo, argomento, tipo, stato, fissata }) => ({
			id,
			titolo,
			argomento,
			tipo,
			stato,
			fissata
		})),
		archi
	};
}

/** Le note confermate che stanno sempre nel prompt, per intero. */
async function fissate(db, orgId) {
	const righe = await tutte(
		db,
		`SELECT ${COLONNE} FROM note WHERE orgId = ? AND stato = 'confermata' AND fissata = 1 ORDER BY id`,
		[orgId]
	);
	return righe.map(daRiga);
}

module.exports = {
	normalizza,
	collegamenti,
	daRiga,
	daSqlite3,
	apriSolaLettura,
	nota,
	trovaViva,
	argomenti,
	cerca,
	elenco,
	leggi,
	mappa,
	fissate
};
