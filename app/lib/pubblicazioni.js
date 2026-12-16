"use strict";

const { orgMeta } = require("./db");
const { romeDay } = require("./attese");

// Le pubblicazioni di un'organizzazione: le campagne, le loro uscite (un post
// su un account, in un momento) e le grafiche di ogni uscita, i posti da
// riempire con un documento dell'archivio. Le righe stanno nel database
// dell'organizzazione (servizi db-campagne, db-uscite, db-grafiche); lo stato di
// un'uscita non si salva mai, si calcola a ogni lettura (statoDi).

const CANALI = ["linkedin", "facebook", "instagram", "youtube", "tiktok", "altro"];
const FORMATI = ["post", "carosello", "storia", "video", "altro"];
const TIPI_GRAFICA = ["immagine", "video"];

// Il nome di un canale nei titoli e nelle pagine.
const ETICHETTA_CANALE = {
	linkedin: "LinkedIn",
	facebook: "Facebook",
	instagram: "Instagram",
	youtube: "YouTube",
	tiktok: "TikTok",
	altro: "Altro"
};

const CAMPAGNA_NOME_MAX = 80;
const ACCOUNT_MAX = 80;
const TESTO_MAX = 5000;
const PRIMO_COMMENTO_MAX = 1000;
const AVVERTENZE_MAX = 10;
const AVVERTENZA_MAX = 300;
const GRAFICHE_MAX = 20;
const GRAFICA_TESTO_MAX = 1000;
const LINK_MAX = 2000;
// Le voci di un pubblicazioni.json.
const VOCI_MAX = 50;

// La cartella dell'archivio con quelle delle campagne: Social/<nome>.
const CARTELLA_SOCIAL = "Social";

const GIORNO = /^(\d{4})-(\d{2})-(\d{2})$/;
const ORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const GIORNO_MS = 86_400_000;

const LINK_NON_VALIDO = `Link non valido: solo https://, al più ${LINK_MAX} caratteri`;
const ORA_SENZA_DATA = "L'ora senza la data non vale: scrivi anche la data";
// Le risposte (409) di updateUscita e setGrafiche con le loro condizioni: chi
// importa una consegna le riconosce dal messaggio.
const GIA_PUBBLICATA = "L'uscita è già pubblicata";
const MODIFICATA_DA_PERSONA = "L'uscita è stata modificata da una persona";

const SENZA_SEGNI = /\p{M}/gu;

// L'ora di un istante a Roma, come «09:05»: non dipende dal fuso del Mac.
const ROMA_ORA = new Intl.DateTimeFormat("en-GB", {
	timeZone: "Europe/Rome",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23"
});

// WorkflowError sta in lib/workflow, che carica i prompt: si carica solo quando
// serve, così i prompt possono usare questa libreria senza un giro di require.
function fail(status, message) {
	const { WorkflowError } = require("./workflow");
	throw new WorkflowError(status, message);
}

// Senza accenti né maiuscole: il confronto dei nomi delle campagne.
function normalized(text) {
	return String(text).normalize("NFD").replace(SENZA_SEGNI, "").toLowerCase();
}

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

function pieno(value) {
	return value !== null && value !== undefined;
}

function vuoto(value) {
	return !pieno(value) || (typeof value === "string" && !value.trim());
}

// Un id arrivato da fuori (un corpo JSON può portarlo come stringa) in numero
// intero, o null se non lo è.
function toId(value) {
	if (typeof value === "string" && !value.trim()) return null;
	if (typeof value !== "number" && typeof value !== "string") return null;
	const id = Number(value);
	return Number.isSafeInteger(id) ? id : null;
}

function isDay(value) {
	const match = GIORNO.exec(value);
	if (!match) return false;
	// Il 30 febbraio non esiste: la data deve tornare uguale.
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return date.toISOString().slice(0, 10) === value;
}

// Il giorno «AAAA-MM-GG» che viene `n` giorni dopo `day`.
function dopoGiorni(day, n) {
	const [y, m, d] = day.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d) + n * GIORNO_MS).toISOString().slice(0, 10);
}

function romeTime(ms) {
	const parts = Object.fromEntries(
		ROMA_ORA.formatToParts(new Date(ms)).map(p => [p.type, p.value])
	);
	return `${parts.hour}:${parts.minute}`;
}

/** Un link `https://` di al più 2000 caratteri, senza spazi intorno; null se non lo è. */
function checkLink(value) {
	if (typeof value !== "string") return null;
	const link = value.trim();
	if (link.length > LINK_MAX || !link.startsWith("https://") || /\s/.test(link)) return null;
	try {
		return new URL(link).protocol === "https:" ? link : null;
	} catch {
		return null;
	}
}

// Chi fa una modifica: { nome, tipo }, dipendente se non è una persona.
function chiDi(chi) {
	const nome = typeof chi === "object" && chi ? chi.nome : chi;
	return { nome: String(nome ?? ""), tipo: chi?.tipo === "persona" ? "persona" : "dipendente" };
}

// La grafica che porta il documento di `grafica`: lei stessa, o quella a cui
// rimanda con stessaDi (anche a catena); null se nessuna ne ha uno. Un giro di
// stessaDi si ferma.
function fonteDi(grafica, byId) {
	const visti = new Set();
	for (let g = grafica; g && !visti.has(g.id); g = byId.get(g.stessaDi)) {
		visti.add(g.id);
		if (pieno(g.documentoId)) return g;
	}
	return null;
}

// Passato l'istante dell'uscita a Roma: data e ora, o la fine del giorno se
// l'ora manca. All'ora esatta non è ancora in ritardo.
function inRitardo(uscita, now) {
	if (!uscita.data) return false;
	const oggi = romeDay(now);
	if (!uscita.ora) return oggi > uscita.data;
	return `${oggi} ${romeTime(now)}` > `${uscita.data} ${uscita.ora}`;
}

/**
 * Lo stato di un'uscita all'istante `now` (ms), in quest'ordine: pubblicato,
 * in ritardo, manca la grafica (o manca il video, se mancano solo video),
 * pronto. `grafiche` sono quelle dell'uscita (per `uscitaId`) e quelle a cui
 * rimandano con stessaDi, anche di altre uscite. `senzaData` e `mancaGrafica`
 * valgono qualunque sia lo stato: un'uscita in ritardo dice se le manca la
 * grafica.
 */
function statoDi(uscita, grafiche = [], now = Date.now()) {
	const byId = new Map(grafiche.map(g => [g.id, g]));
	const vuote = grafiche.filter(g => g.uscitaId === uscita.id && !fonteDi(g, byId));
	const mancaGrafica = vuote.length > 0;
	let stato = "pronto";
	if (pieno(uscita.pubblicato)) stato = "pubblicato";
	else if (inRitardo(uscita, now)) stato = "in-ritardo";
	else if (vuote.some(g => g.tipo !== "video")) stato = "manca-grafica";
	else if (mancaGrafica) stato = "manca-video";
	return { stato, senzaData: !uscita.data, mancaGrafica };
}

// Un testo su più righe, senza spazi intorno: null se non è un testo.
function testoDi(value) {
	if (!pieno(value)) return "";
	return typeof value === "string" ? value.trim() : null;
}

/**
 * Le grafiche di un'uscita, in ordine: { id?, tipo, descrizione, alt,
 * documentoId, stessaDi }. Il tipo di base è «immagine». Restituisce
 * { valore, errori }.
 */
function checkGrafiche(list) {
	if (!Array.isArray(list)) return { valore: [], errori: ["Grafiche non valide: un elenco"] };
	const errori = [];
	if (list.length > GRAFICHE_MAX) errori.push(`Al più ${GRAFICHE_MAX} grafiche per uscita`);
	const valore = list.slice(0, GRAFICHE_MAX).map((voce, i) => {
		const g = voce && typeof voce === "object" ? voce : {};
		const n = `Grafica ${i + 1}`;
		const tipo = vuoto(g.tipo) ? "immagine" : String(g.tipo).trim().toLowerCase();
		if (!TIPI_GRAFICA.includes(tipo)) errori.push(`${n}: tipo non valido, immagine o video`);
		const descrizione = testoDi(g.descrizione);
		const alt = testoDi(g.alt);
		if (descrizione === null || descrizione.length > GRAFICA_TESTO_MAX)
			errori.push(`${n}: descrizione non valida, al più ${GRAFICA_TESTO_MAX} caratteri`);
		if (alt === null || alt.length > GRAFICA_TESTO_MAX)
			errori.push(
				`${n}: testo alternativo non valido, al più ${GRAFICA_TESTO_MAX} caratteri`
			);
		const documentoId = vuoto(g.documentoId) ? null : toId(g.documentoId);
		if (!vuoto(g.documentoId) && documentoId === null)
			errori.push(`${n}: documento non valido`);
		const stessaDi = vuoto(g.stessaDi) ? null : toId(g.stessaDi);
		if (!vuoto(g.stessaDi) && stessaDi === null)
			errori.push(`${n}: grafica da riusare non valida`);
		const id = toId(g.id);
		return {
			...(id === null ? {} : { id }),
			tipo,
			descrizione: descrizione ?? "",
			alt: alt ?? "",
			documentoId,
			stessaDi
		};
	});
	return { valore, errori };
}

/**
 * Controlla e ripulisce i campi di un'uscita: spazi tolti, avvertenze vuote
 * scartate, i vuoti facoltativi a null (data, ora, link) o "" (i testi).
 * Restituisce { valore, errori }. Con `parziale` (una modifica) solo i campi
 * scritti: chi chiama controlla l'ora senza data insieme all'uscita che c'è.
 * Le grafiche solo se ci sono (checkGrafiche).
 */
function checkUscita(input, { parziale = false } = {}) {
	const dati = input && typeof input === "object" ? input : {};
	const valore = {};
	const errori = [];
	const campo = nome => !parziale || dati[nome] !== undefined;

	if (campo("canale")) {
		const canale = oneLine(dati.canale).toLowerCase();
		if (CANALI.includes(canale)) valore.canale = canale;
		else errori.push(`Canale non valido: ${CANALI.join(", ")}`);
	}
	if (campo("account")) {
		const account = typeof dati.account === "string" ? oneLine(dati.account) : "";
		if (!account) errori.push("Scrivi l'account");
		else if (account.length > ACCOUNT_MAX)
			errori.push(`Account troppo lungo: al più ${ACCOUNT_MAX} caratteri`);
		else valore.account = account;
	}
	if (campo("formato")) {
		const formato = oneLine(dati.formato).toLowerCase();
		if (FORMATI.includes(formato)) valore.formato = formato;
		else errori.push(`Formato non valido: ${FORMATI.join(", ")}`);
	}
	if (campo("data")) {
		const data = vuoto(dati.data) ? null : String(dati.data).trim();
		if (data === null || isDay(data)) valore.data = data;
		else errori.push("Data non valida: AAAA-MM-GG");
	}
	if (campo("ora")) {
		const ora = vuoto(dati.ora) ? null : String(dati.ora).trim();
		if (ora === null || ORA.test(ora)) valore.ora = ora;
		else errori.push("Ora non valida: HH:MM");
	}
	if (valore.ora && "data" in valore && !valore.data) errori.push(ORA_SENZA_DATA);

	for (const [nome, etichetta, max] of [
		["testo", "Testo", TESTO_MAX],
		["variante", "Variante", TESTO_MAX],
		["primoCommento", "Primo commento", PRIMO_COMMENTO_MAX]
	]) {
		if (!campo(nome)) continue;
		const testo = testoDi(dati[nome]);
		if (testo === null) errori.push(`${etichetta} non valido`);
		else if (testo.length > max)
			errori.push(`${etichetta} troppo lungo: al più ${max} caratteri`);
		else valore[nome] = testo;
	}
	if (campo("link")) {
		const link = vuoto(dati.link) ? null : checkLink(dati.link);
		if (link === null && !vuoto(dati.link)) errori.push(LINK_NON_VALIDO);
		else valore.link = link;
	}
	if (campo("avvertenze")) {
		if (pieno(dati.avvertenze) && !Array.isArray(dati.avvertenze))
			errori.push("Avvertenze non valide: un elenco di righe");
		else {
			const avvertenze = (dati.avvertenze ?? [])
				.filter(riga => typeof riga === "string")
				.map(oneLine)
				.filter(Boolean);
			if (avvertenze.length > AVVERTENZE_MAX)
				errori.push(`Al più ${AVVERTENZE_MAX} avvertenze`);
			else if (avvertenze.some(riga => riga.length > AVVERTENZA_MAX))
				errori.push(`Avvertenza troppo lunga: al più ${AVVERTENZA_MAX} caratteri`);
			else valore.avvertenze = avvertenze;
		}
	}
	if (dati.grafiche !== undefined) {
		const grafiche = checkGrafiche(dati.grafiche);
		errori.push(...grafiche.errori);
		valore.grafiche = grafiche.valore;
	}
	return { valore, errori };
}

// Prima per data e ora, quelle senza data in fondo; poi per id.
function perData(a, b) {
	if (!a.data !== !b.data) return a.data ? -1 : 1;
	const ka = `${a.data ?? ""} ${a.ora ?? ""}`;
	const kb = `${b.data ?? ""} ${b.ora ?? ""}`;
	return ka < kb ? -1 : ka > kb ? 1 : a.id - b.id;
}

function perPosizione(a, b) {
	return a.posizione - b.posizione || a.id - b.id;
}

// Le modifiche alle pubblicazioni di un'organizzazione si mettono in fila, per
// organizzazione e non per istanza: due richieste insieme non creano due
// campagne con lo stesso nome, né un'uscita in una campagna che si elimina.
const code = new Map();

function inFila(orgId, task) {
	const run = (code.get(orgId) ?? Promise.resolve()).then(task);
	const queued = run.catch(() => {});
	code.set(orgId, queued);
	// La coda si svuota quando nessuno vi si è accodato dopo.
	queued.then(() => code.get(orgId) === queued && code.delete(orgId));
	return run;
}

/**
 * `archivio` è quello di lib/archivio: le cartelle delle campagne si creano e si
 * rinominano da lì, e i documenti delle grafiche si controllano da lì. Eliminare
 * un'uscita, una grafica o una campagna non tocca mai l'archivio.
 */
function createPubblicazioni({ call, archivio, emit = () => {}, now = Date.now }) {
	const db = (orgId, action, params) => call(action, params, orgMeta(orgId));
	const changed = orgId => emit("ai.pubblicazioni.changed", { orgId });

	async function fetchUscita(orgId, id) {
		const number = toId(id);
		const [row] =
			number === null
				? []
				: await db(orgId, "db-uscite.find", { query: { id: number, orgId } });
		if (!row) fail(404, "Uscita non trovata");
		return row;
	}

	async function fetchCampagna(orgId, id) {
		const number = toId(id);
		const [row] =
			number === null
				? []
				: await db(orgId, "db-campagne.find", { query: { id: number, orgId } });
		if (!row) fail(404, "Campagna non trovata");
		return row;
	}

	function graficheDi(orgId, uscitaId) {
		return db(orgId, "db-grafiche.find", { query: { orgId, uscitaId } });
	}

	// Le grafiche e quelle a cui rimandano con stessaDi, anche a catena.
	async function conRimandi(orgId, grafiche) {
		const byId = new Map(grafiche.map(g => [g.id, g]));
		for (;;) {
			const mancano = [
				...new Set(
					[...byId.values()].map(g => g.stessaDi).filter(id => pieno(id) && !byId.has(id))
				)
			];
			if (!mancano.length) return [...byId.values()];
			const trovate = await db(orgId, "db-grafiche.find", {
				query: { orgId, id: { $in: mancano } }
			});
			for (const g of trovate) byId.set(g.id, g);
			// Una che non c'è più non si cerca di nuovo.
			for (const id of mancano) if (!byId.has(id)) byId.set(id, { id, documentoId: null });
		}
	}

	// I documenti dell'archivio che le grafiche nominano, per id.
	async function documentiDi(orgId, grafiche) {
		const ids = [...new Set(grafiche.map(g => g.documentoId).filter(pieno))];
		if (!ids.length) return new Map();
		const righe = await db(orgId, "db-documenti.find", {
			query: { orgId, id: { $in: ids } },
			fields: ["id", "titolo", "file", "formato"]
		});
		return new Map(
			righe.map(d => [d.id, { id: d.id, titolo: d.titolo, file: d.file, formato: d.formato }])
		);
	}

	// Le grafiche come contano: un documento eliminato dall'archivio lascia il
	// posto vuoto.
	function effettive(grafiche, documenti) {
		const lista = grafiche.map(g =>
			pieno(g.documentoId) && !documenti.has(g.documentoId) ? { ...g, documentoId: null } : g
		);
		return { lista, byId: new Map(lista.map(g => [g.id, g])) };
	}

	// L'uscita con le sue grafiche in ordine, ognuna col documento che la riempie
	// (anche per stessaDi) o null, e lo stato.
	function vista(uscita, { lista, byId }, documenti) {
		const grafiche = lista
			.filter(g => g.uscitaId === uscita.id)
			.sort(perPosizione)
			.map(g => ({ ...g, documento: documenti.get(fonteDi(g, byId)?.documentoId) ?? null }));
		return { ...uscita, grafiche, ...statoDi(uscita, lista, now()) };
	}

	async function dettaglio(orgId, uscita) {
		const [campagne, proprie] = await Promise.all([
			db(orgId, "db-campagne.find", { query: { id: uscita.campagnaId, orgId } }),
			graficheDi(orgId, uscita.id)
		]);
		const tutte = await conRimandi(orgId, proprie);
		const documenti = await documentiDi(orgId, tutte);
		return {
			...vista(uscita, effettive(tutte, documenti), documenti),
			campagna: campagne[0] ?? null
		};
	}

	/** Le campagne e tutte le uscite, per data e ora, ognuna con grafiche e stato. */
	async function list(orgId) {
		const [campagne, uscite, grafiche] = await Promise.all([
			db(orgId, "db-campagne.find", { query: { orgId }, sort: ["nome", "id"] }),
			db(orgId, "db-uscite.find", { query: { orgId } }),
			db(orgId, "db-grafiche.find", { query: { orgId } })
		]);
		const documenti = await documentiDi(orgId, grafiche);
		const contano = effettive(grafiche, documenti);
		return { campagne, uscite: uscite.sort(perData).map(u => vista(u, contano, documenti)) };
	}

	/** L'uscita con campagna, grafiche (col documento risolto) e stato. */
	async function get(orgId, id) {
		return dettaglio(orgId, await fetchUscita(orgId, id));
	}

	// ── Campagne ──

	function nomeCampagna(nome) {
		const clean = typeof nome === "string" ? oneLine(nome) : "";
		if (!clean) fail(400, "Scrivi il nome della campagna");
		if (clean.length > CAMPAGNA_NOME_MAX)
			fail(400, `Nome della campagna troppo lungo: al più ${CAMPAGNA_NOME_MAX} caratteri`);
		return clean;
	}

	function linkCampagna(link) {
		if (vuoto(link)) return null;
		return checkLink(link) ?? fail(400, LINK_NON_VALIDO);
	}

	async function campagnaChiamata(orgId, nome, exceptId) {
		const tutte = await db(orgId, "db-campagne.find", { query: { orgId } });
		const key = normalized(nome);
		return tutte.find(c => c.id !== exceptId && normalized(c.nome) === key) ?? null;
	}

	// Il nome della cartella: una «/» separerebbe due cartelle.
	function nomeCartella(nome) {
		return nome.replace(/\//g, "-");
	}

	// La cartella Social/<nome>: quella che c'è, o una nuova (e Social se manca).
	async function cartellaPer(orgId, nome) {
		const cartella = nomeCartella(nome);
		const trovata = await archivio.folderByPath(orgId, `${CARTELLA_SOCIAL}/${cartella}`);
		if (trovata !== null) return trovata;
		const social =
			(await archivio.folderByPath(orgId, CARTELLA_SOCIAL)) ??
			(await archivio.createFolder(orgId, { nome: CARTELLA_SOCIAL })).id;
		return (await archivio.createFolder(orgId, { nome: cartella, padreId: social })).id;
	}

	/**
	 * La campagna con questo nome, senza badare a maiuscole e accenti; se non
	 * c'è si crea, con la sua cartella Social/<nome>.
	 */
	async function campagnaPerNome(orgId, { nome, link } = {}, chi) {
		const clean = nomeCampagna(nome);
		const pulito = linkCampagna(link);
		return inFila(orgId, async () => {
			const trovata = await campagnaChiamata(orgId, clean);
			if (trovata) return trovata;
			const row = await db(orgId, "db-campagne.create", {
				orgId,
				nome: clean,
				link: pulito,
				cartellaId: await cartellaPer(orgId, clean),
				creato: now(),
				creatoDa: chiDi(chi).nome
			});
			changed(orgId);
			return row;
		});
	}

	/**
	 * Nome e link nuovi (quelli scritti). Il nome nuovo rinomina anche la
	 * cartella; se la cartella non c'è più se ne fa una nuova.
	 */
	function renameCampagna(orgId, id, { nome, link } = {}) {
		return inFila(orgId, async () => {
			const campagna = await fetchCampagna(orgId, id);
			const changes = {};
			if (nome !== undefined) {
				changes.nome = nomeCampagna(nome);
				if (await campagnaChiamata(orgId, changes.nome, campagna.id))
					fail(409, "Esiste già una campagna con questo nome");
			}
			if (link !== undefined) changes.link = linkCampagna(link);
			if (changes.nome !== undefined && changes.nome !== campagna.nome)
				changes.cartellaId = await rinominaCartella(orgId, campagna, changes.nome);
			const row = await db(orgId, "db-campagne.update", { id: campagna.id, ...changes });
			changed(orgId);
			return row;
		});
	}

	async function rinominaCartella(orgId, campagna, nome) {
		if (pieno(campagna.cartellaId)) {
			try {
				await archivio.updateFolder(orgId, campagna.cartellaId, {
					nome: nomeCartella(nome)
				});
				return campagna.cartellaId;
			} catch (error) {
				if (error.status !== 404) throw error;
			}
		}
		return cartellaPer(orgId, nome);
	}

	/** Solo una campagna senza uscite. La sua cartella resta nell'archivio. */
	function removeCampagna(orgId, id) {
		return inFila(orgId, async () => {
			const campagna = await fetchCampagna(orgId, id);
			const [una] = await db(orgId, "db-uscite.find", {
				query: { orgId, campagnaId: campagna.id },
				limit: 1
			});
			if (una) fail(409, "La campagna ha ancora delle uscite");
			await db(orgId, "db-campagne.remove", { id: campagna.id });
			changed(orgId);
		});
	}

	// ── Grafiche ──

	// I documenti e le grafiche da riusare devono esserci.
	async function checkRiferimenti(orgId, grafiche) {
		for (const id of new Set(grafiche.map(g => g.documentoId).filter(pieno))) {
			try {
				await archivio.get(orgId, id);
			} catch (error) {
				if (error.status === 404) fail(400, "Documento non trovato nell'archivio");
				throw error;
			}
		}
		const rimandi = [...new Set(grafiche.map(g => g.stessaDi).filter(pieno))];
		if (!rimandi.length) return;
		const trovate = await db(orgId, "db-grafiche.find", {
			query: { orgId, id: { $in: rimandi } },
			fields: ["id"]
		});
		if (trovate.length !== rimandi.length) fail(400, "La grafica da riusare non c'è");
	}

	// Le grafiche `tolte` escono. Un posto che ne usava il documento (stessaDi)
	// lo tiene: prende il documento, e chi l'aveva agganciato.
	async function togliGrafiche(orgId, tolte) {
		if (!tolte.length) return;
		const tutte = await db(orgId, "db-grafiche.find", { query: { orgId } });
		const byId = new Map(tutte.map(g => [g.id, g]));
		const via = new Set(tolte.map(g => g.id));
		for (const g of tutte) {
			if (via.has(g.id) || !via.has(g.stessaDi)) continue;
			const fonte = fonteDi(g, byId);
			await db(orgId, "db-grafiche.update", {
				id: g.id,
				stessaDi: null,
				documentoId: fonte?.documentoId ?? null,
				agganciataDa: fonte?.agganciataDa ?? null,
				agganciataTipo: fonte?.agganciataTipo ?? null,
				agganciata: fonte?.agganciata ?? null
			});
		}
		for (const id of via) await db(orgId, "db-grafiche.remove", { id });
	}

	// Le grafiche `nuove` (controllate) al posto di `esistenti`, in ordine: una
	// con l'id di una esistente la cambia, le altre nascono, quelle non nominate
	// escono. Chi ha agganciato un documento cambia solo col documento.
	async function scriviGrafiche(orgId, uscita, nuove, esistenti, chi) {
		const perId = new Map(esistenti.map(g => [g.id, g]));
		const tenute = new Set();
		for (const [i, g] of nuove.entries()) {
			const prima = tenute.has(g.id) ? undefined : perId.get(g.id);
			const campi = {
				posizione: i + 1,
				tipo: g.tipo,
				descrizione: g.descrizione,
				alt: g.alt,
				documentoId: g.documentoId,
				// Una grafica non rimanda a se stessa.
				stessaDi: prima && g.stessaDi === prima.id ? null : g.stessaDi
			};
			if (!prima || prima.documentoId !== g.documentoId)
				Object.assign(
					campi,
					pieno(g.documentoId)
						? { agganciataDa: chi.nome, agganciataTipo: chi.tipo, agganciata: now() }
						: { agganciataDa: null, agganciataTipo: null, agganciata: null }
				);
			if (prima) {
				tenute.add(prima.id);
				await db(orgId, "db-grafiche.update", { id: prima.id, ...campi });
			} else await db(orgId, "db-grafiche.create", { orgId, uscitaId: uscita.id, ...campi });
		}
		await togliGrafiche(
			orgId,
			esistenti.filter(g => !tenute.has(g.id))
		);
	}

	// ── Uscite ──

	function fermaSeErrori(errori) {
		if (errori.length) fail(400, errori.join("; "));
	}

	// Le condizioni di chi importa una consegna, guardate dentro la fila, sulla
	// riga appena letta: `soloNonPubblicata` (mai su un'uscita pubblicata),
	// `soloNonModificata` (mai su una che una persona ha modificato).
	function fermaSeCambiata(uscita, { soloNonPubblicata = false, soloNonModificata = false } = {}) {
		if (soloNonPubblicata && pieno(uscita.pubblicato)) fail(409, GIA_PUBBLICATA);
		if (soloNonModificata && uscita.modificatoDaPersona) fail(409, MODIFICATA_DA_PERSONA);
	}

	/**
	 * Un'uscita nuova nella campagna `input.campagnaId`, con le sue grafiche se
	 * ci sono; `input.taskId` è il task che l'ha creata.
	 */
	function createUscita(orgId, input, chi) {
		return inFila(orgId, async () => {
			const { valore, errori } = checkUscita(input);
			fermaSeErrori(errori);
			const campagna = await fetchCampagna(orgId, input?.campagnaId);
			const { grafiche = [], ...campi } = valore;
			await checkRiferimenti(orgId, grafiche);
			const autore = chiDi(chi);
			const quando = now();
			const row = await db(orgId, "db-uscite.create", {
				orgId,
				campagnaId: campagna.id,
				...campi,
				taskId: typeof input?.taskId === "string" && input.taskId ? input.taskId : null,
				autore: autore.nome,
				autoreTipo: autore.tipo,
				modificatoDaPersona: false,
				pubblicato: null,
				pubblicatoDa: null,
				linkPubblicato: null,
				creato: quando,
				modificato: quando
			});
			await scriviGrafiche(orgId, row, grafiche, [], autore);
			changed(orgId);
			return dettaglio(orgId, row);
		});
	}

	/**
	 * Cambia i campi scritti (anche `campagnaId`; `grafiche` come setGrafiche).
	 * Una modifica di una persona mette modificatoDaPersona. `condizioni`: vedi
	 * fermaSeCambiata.
	 */
	function updateUscita(orgId, id, input, chi, condizioni) {
		return inFila(orgId, async () => {
			const uscita = await fetchUscita(orgId, id);
			fermaSeCambiata(uscita, condizioni);
			const { valore, errori } = checkUscita(input, { parziale: true });
			const { grafiche, ...campi } = valore;
			const data = "data" in campi ? campi.data : uscita.data;
			const ora = "ora" in campi ? campi.ora : uscita.ora;
			if (ora && !data && !errori.includes(ORA_SENZA_DATA)) errori.push(ORA_SENZA_DATA);
			fermaSeErrori(errori);
			if (input?.campagnaId !== undefined)
				campi.campagnaId = (await fetchCampagna(orgId, input.campagnaId)).id;
			if (grafiche) await checkRiferimenti(orgId, grafiche);
			const autore = chiDi(chi);
			const row = await db(orgId, "db-uscite.update", {
				id: uscita.id,
				...campi,
				...(autore.tipo === "persona" ? { modificatoDaPersona: true } : {}),
				modificato: now()
			});
			if (grafiche)
				await scriviGrafiche(orgId, row, grafiche, await graficheDi(orgId, row.id), autore);
			changed(orgId);
			return dettaglio(orgId, row);
		});
	}

	/** L'uscita e le sue grafiche; i documenti restano nell'archivio. */
	function removeUscita(orgId, id) {
		return inFila(orgId, async () => {
			const uscita = await fetchUscita(orgId, id);
			await togliGrafiche(orgId, await graficheDi(orgId, uscita.id));
			await db(orgId, "db-uscite.remove", { id: uscita.id });
			changed(orgId);
		});
	}

	/**
	 * Le grafiche dell'uscita, in ordine, al posto di quelle di prima:
	 * { id?, tipo, descrizione, alt, documentoId, stessaDi? }. Una tolta non
	 * toglie il suo documento dall'archivio. `condizioni`: vedi fermaSeCambiata.
	 */
	function setGrafiche(orgId, uscitaId, grafiche, chi, condizioni) {
		return inFila(orgId, async () => {
			const uscita = await fetchUscita(orgId, uscitaId);
			fermaSeCambiata(uscita, condizioni);
			const { valore, errori } = checkGrafiche(grafiche);
			fermaSeErrori(errori);
			await checkRiferimenti(orgId, valore);
			const autore = chiDi(chi);
			await scriviGrafiche(orgId, uscita, valore, await graficheDi(orgId, uscita.id), autore);
			const row = await db(orgId, "db-uscite.update", {
				id: uscita.id,
				...(autore.tipo === "persona" ? { modificatoDaPersona: true } : {}),
				modificato: now()
			});
			changed(orgId);
			return dettaglio(orgId, row);
		});
	}

	// ── Pubblicato ──

	/** Segna l'uscita pubblicata adesso da `chi`, col link del post se c'è. */
	function segnaPubblicato(orgId, id, { link } = {}, chi) {
		return inFila(orgId, async () => {
			const uscita = await fetchUscita(orgId, id);
			const linkPubblicato = vuoto(link)
				? null
				: (checkLink(link) ?? fail(400, LINK_NON_VALIDO));
			const row = await db(orgId, "db-uscite.update", {
				id: uscita.id,
				pubblicato: now(),
				pubblicatoDa: chiDi(chi).nome,
				linkPubblicato
			});
			changed(orgId);
			return dettaglio(orgId, row);
		});
	}

	function annullaPubblicato(orgId, id) {
		return inFila(orgId, async () => {
			const uscita = await fetchUscita(orgId, id);
			const row = await db(orgId, "db-uscite.update", {
				id: uscita.id,
				pubblicato: null,
				pubblicatoDa: null,
				linkPubblicato: null
			});
			changed(orgId);
			return dettaglio(orgId, row);
		});
	}

	// Le uscite con il nome della loro campagna.
	async function conCampagna(orgId) {
		const [uscite, campagne] = await Promise.all([
			db(orgId, "db-uscite.find", { query: { orgId } }),
			db(orgId, "db-campagne.find", { query: { orgId }, fields: ["id", "nome"] })
		]);
		const nomi = new Map(campagne.map(c => [c.id, c.nome]));
		return uscite.sort(perData).map(u => ({ ...u, campagna: nomi.get(u.campagnaId) ?? "" }));
	}

	/**
	 * Le uscite non pubblicate da fare oggi a Roma (con l'ora o senza) e quelle
	 * in ritardo, all'istante `nowMs`.
	 */
	async function daPubblicare(orgId, nowMs = now()) {
		const oggi = romeDay(nowMs);
		return (await conCampagna(orgId))
			.filter(u => !pieno(u.pubblicato) && u.data && (u.data === oggi || inRitardo(u, nowMs)))
			.map(u => ({
				id: u.id,
				campagna: u.campagna,
				canale: u.canale,
				account: u.account,
				data: u.data,
				ora: u.ora ?? null
			}));
	}

	/** Le uscite dei prossimi `giorni` giorni da oggi (Roma), pubblicate o no. */
	async function prossime(orgId, giorni = 30) {
		const oggi = romeDay(now());
		const fine = dopoGiorni(oggi, giorni);
		return (await conCampagna(orgId))
			.filter(u => u.data && u.data >= oggi && u.data < fine)
			.map(u => ({
				id: u.id,
				campagna: u.campagna,
				canale: u.canale,
				account: u.account,
				formato: u.formato,
				data: u.data,
				ora: u.ora ?? null,
				pubblicato: pieno(u.pubblicato)
			}));
	}

	return {
		list,
		get,
		campagnaPerNome,
		renameCampagna,
		removeCampagna,
		createUscita,
		updateUscita,
		removeUscita,
		setGrafiche,
		segnaPubblicato,
		annullaPubblicato,
		daPubblicare,
		prossime
	};
}

module.exports = {
	CANALI,
	FORMATI,
	TIPI_GRAFICA,
	ETICHETTA_CANALE,
	CAMPAGNA_NOME_MAX,
	ACCOUNT_MAX,
	TESTO_MAX,
	PRIMO_COMMENTO_MAX,
	AVVERTENZE_MAX,
	AVVERTENZA_MAX,
	GRAFICHE_MAX,
	GRAFICA_TESTO_MAX,
	LINK_MAX,
	VOCI_MAX,
	CARTELLA_SOCIAL,
	GIA_PUBBLICATA,
	MODIFICATA_DA_PERSONA,
	statoDi,
	checkUscita,
	checkGrafiche,
	checkLink,
	createPubblicazioni
};
