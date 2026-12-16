"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { idoneo, obiettivoSalvato } = require("./azienda");
const { GIORNI, prossimaScadenza } = require("./cadenza");
const { isOrgNotFound, orgMeta } = require("./db");
const { impostazioniDi, senzaPlugin } = require("./fornitori");
const { permessiOf } = require("./permissions");
const { TASK_ID, assertId, listDelivered, notFound, taskDir, titleOf } = require("./store");

// I campi di una riga: nel task.md stavano nel frontmatter, su una riga sola.
const LINE_FIELDS = [
	"titolo",
	"agente",
	"fase",
	"lavoro",
	"sessione",
	"sessioneFornitore",
	"sessioneRecinto",
	"errore",
	"avviso",
	"inCoda",
	"creato"
];
const TEXT_FIELDS = ["richiesta", "trovato", "note"];

// I punti che la pagina Azienda mostra per ogni obiettivo, dal più recente.
const PUNTI_VISTI = 20;

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s*\n\s*/g, " ")
		.trim();
}

function slugOf(title) {
	const slug = title
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.slice(0, 60)
		.replace(/^-+|-+$/g, "");
	return slug || "task";
}

// Il mese di un istante a Roma, come «2026-11»: il fuso fisso, non quello della macchina.
const ROMA_MONTH = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit"
});

function monthOf(ms) {
	const parts = Object.fromEntries(ROMA_MONTH.formatToParts(ms).map(p => [p.type, p.value]));
	return `${parts.year}-${parts.month}`;
}

const ROMA_DAY = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
});

// I giorni della Dashboard.
const DASHBOARD_DAYS = 14;

const ROMA_STAMP = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23"
});

/** L'istante a Roma nel nome di una cartella del cestino, «2026-11-13-154502». */
function stampOf(ms) {
	const p = Object.fromEntries(ROMA_STAMP.formatToParts(ms).map(part => [part.type, part.value]));
	return `${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}${p.second}`;
}

// «9 nov»: il giorno di un istante a Roma, per gli avvisi di un obiettivo.
const ROMA_GIORNO_BREVE = new Intl.DateTimeFormat("it-IT", {
	timeZone: "Europe/Rome",
	day: "numeric",
	month: "short"
});

const sameName = (a, b) =>
	String(a ?? "")
		.trim()
		.toLowerCase() ===
	String(b ?? "")
		.trim()
		.toLowerCase();

/** Il giorno di Roma di un istante, «2026-11-09». */
function dayOf(ms) {
	return ROMA_DAY.format(ms);
}

/**
 * Gli ultimi `count` giorni di Roma fino a quello di `now`, dal più vecchio.
 * Si conta dal mezzogiorno UTC: un cambio d'ora non salta né ripete un giorno.
 */
function lastDays(now, count) {
	const [y, m, d] = dayOf(now).split("-").map(Number);
	return Array.from({ length: count }, (_, i) =>
		dayOf(Date.UTC(y, m - 1, d - (count - 1 - i), 12))
	);
}

function localDate(now) {
	return new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit"
	}).format(now);
}

/** Una cartella `<org>/tasks/<id>` su disco, in qualunque organizzazione. */
function folderExists(aiRoot, id) {
	if (!fs.existsSync(aiRoot)) return false;
	return fs
		.readdirSync(aiRoot, { withFileTypes: true })
		.filter(entry => entry.isDirectory() && TASK_ID.test(entry.name))
		.some(entry => fs.existsSync(path.join(aiRoot, entry.name, "tasks", id)));
}

function orgTaken() {
	const error = new Error("Esiste già un'organizzazione con questo id");
	error.code = "EEXIST";
	return error;
}

/**
 * Organizzazioni, agenti e task nel database, con la forma che il flusso usava
 * quando stavano nei file. Le cartelle dei task (appunti, registri, documenti
 * consegnati) restano su disco: `consegnati` si legge da lì.
 *
 * Ogni organizzazione ha il suo database: le chiamate ai servizi dati portano
 * orgMeta(orgId). L'elenco delle organizzazioni sta in db-organizzazioni.
 * `aiRoot` è la cartella delle organizzazioni (ORGS_DIR): i task di una stanno
 * in `<aiRoot>/<orgId>/tasks/<id>`. `warn` riceve gli avvisi, come
 * un'organizzazione saltata da eachOrg.
 */
function createRepo({ aiRoot, call, emit = () => {}, warn = message => console.warn(message) }) {
	const changed = (orgId, id) => emit("ai.task.changed", { orgId, id });
	// Una chiamata ai servizi dati dell'organizzazione `orgId`.
	const db = (orgId, action, params) => call(action, params, orgMeta(orgId));

	// I .md confermati che l'archivio non ha importato (un'importazione non
	// riuscita, un file saltato): restano in deliverables/ e la bacheca li mostra
	// come «Non archiviati». Un documento eliminato da una persona ha la sua voce
	// in documentiImportati e non torna. Vuoto per un task mai passato per
	// l'archivio: la bacheca mostra già tutti i suoi `consegnati`.
	function deliveredOutside(row, consegnati) {
		if (!Array.isArray(row.documentiImportati)) return [];
		const importati = new Set(row.documentiImportati.map(voce => voce?.origine));
		const confermati = new Set(
			(row.documenti ?? []).filter(doc => doc?.scelto).map(doc => doc.file)
		);
		return consegnati.filter(
			file => confermati.has(file) && !importati.has(`consegna/${file}`)
		);
	}

	function toTask(orgId, row) {
		const consegnati = listDelivered(taskDir(aiRoot, orgId, row.id));
		return {
			id: row.id,
			...Object.fromEntries(LINE_FIELDS.map(field => [field, String(row[field] ?? "")])),
			...Object.fromEntries(TEXT_FIELDS.map(field => [field, String(row[field] ?? "")])),
			documenti: row.documenti ?? [],
			// Le attese (lib/attese); i task di prima non ne hanno.
			attese: row.attese ?? [],
			// I task di prima della colonna li ha creati Alessandro.
			creatoDa: row.creatoDa || "Alessandro",
			propostoDa: row.propostoDa || "",
			// Chi l'ha spostato in Da fare e chi ha chiesto le ultime modifiche:
			// vuoti nelle righe di prima, e i prompt dicono «Alessandro».
			approvatoDa: row.approvatoDa || "",
			modificheDa: row.modificheDa || "",
			// «punto» per un punto della situazione, il suo obiettivo e il punto da
			// cui nasce un task proposto: vuoti nei task di prima.
			tipo: row.tipo || "",
			obiettivoId: row.obiettivoId || "",
			puntoId: row.puntoId ?? null,
			sviluppo: row.sviluppo ?? null,
			cartelle: row.cartelle ?? [],
			consegnati,
			// Già passato per l'archivio dei documenti (documentiImportati non è
			// null): la bacheca mostra i suoi documenti da lì, mai i file di
			// `consegnati`, perché un documento eliminato non torni; solo quelli
			// di `consegnatiFuori`.
			archiviato: Array.isArray(row.documentiImportati),
			consegnatiFuori: deliveredOutside(row, consegnati)
		};
	}

	async function listOrgs() {
		const orgs = await call("db-organizzazioni.find", { sort: "id" });
		return orgs.map(({ id, name }) => ({ id, name }));
	}

	/**
	 * `fn(orgId)` in ogni organizzazione, una dopo l'altra. Un'organizzazione
	 * nell'elenco senza la sua cartella la rifiuta il servizio dati: si salta
	 * con un avviso che la nomina, e le altre non restano ferme per lei.
	 * Restituisce il primo risultato diverso da undefined, e lì si ferma.
	 */
	async function eachOrg(fn, perche) {
		for (const { id: orgId } of await listOrgs()) {
			try {
				const result = await fn(orgId);
				if (result !== undefined) return result;
			} catch (error) {
				if (!isOrgNotFound(error)) throw error;
				warn(
					`${perche}: organizzazione ${orgId} saltata, è nell'elenco ma la sua cartella non c'è`
				);
			}
		}
		return undefined;
	}

	/** Un id già nell'elenco, o con una cartella che lo tiene occupato. */
	async function isOrgTaken(id) {
		assertId(id, "Organizzazione");
		return (
			(await call("db-organizzazioni.count", { query: { id } })) > 0 ||
			Boolean(fs.lstatSync(path.join(aiRoot, id), { throwIfNoEntry: false }))
		);
	}

	/**
	 * Un'organizzazione nuova: la sua cartella con tasks/, la riga dell'elenco e
	 * la riga delle impostazioni nel suo database (`fields`: permessi già
	 * controllati, ed eventualmente il plugin di prima). Se una scrittura
	 * fallisce, toglie quello che ha creato.
	 */
	async function createOrg({ id, name, ...fields }) {
		if (await isOrgTaken(id)) throw orgTaken();
		const dir = path.join(aiRoot, id);
		const createdAt = Date.now();
		fs.mkdirSync(path.join(dir, "tasks"), { recursive: true });
		try {
			await call("db-organizzazioni.create", { id, name, createdAt });
			try {
				await db(id, "db-orgs.create", { id, name, ...fields, createdAt });
			} catch (error) {
				await call("db-organizzazioni.remove", { id }).catch(() => {});
				throw error;
			}
		} catch (error) {
			fs.rmSync(dir, { recursive: true, force: true });
			throw error;
		}
	}

	/**
	 * L'organizzazione nel cestino: toglie la sua riga dall'elenco, chiude le
	 * connessioni al suo database (`closeDb(id)`) e sposta la sua cartella in
	 * `<cestino>/<id>-<AAAA-MM-GG-HHmmss>` (ora di Roma). Nulla si cancella. Se
	 * lo spostamento non riesce la riga torna e l'errore risale:
	 * l'organizzazione non sparisce a metà. Restituisce la cartella nel cestino.
	 */
	async function trashOrg(id, { cestino, closeDb, now = Date.now() }) {
		assertId(id, "Organizzazione");
		const [row] = await call("db-organizzazioni.find", { query: { id } });
		if (!row) throw notFound("Organizzazione");
		await call("db-organizzazioni.remove", { id });
		let target;
		try {
			await closeDb(id);
			fs.mkdirSync(cestino, { recursive: true });
			const base = path.join(cestino, `${id}-${stampOf(now)}`);
			target = base;
			for (let n = 2; fs.lstatSync(target, { throwIfNoEntry: false }); n++)
				target = `${base}-${n}`;
			fs.renameSync(path.join(aiRoot, id), target);
		} catch (error) {
			const { name, createdAt } = row;
			await call("db-organizzazioni.create", { id, name, createdAt }).catch(failure =>
				warn(`Organizzazione ${id} non rimessa nell'elenco: ${failure.message}`)
			);
			throw error;
		}
		// Una lettura arrivata fra la chiusura e lo spostamento può aver riaperto
		// il file: le sue connessioni si chiudono anche loro.
		await Promise.resolve()
			.then(() => closeDb(id))
			.catch(failure =>
				warn(`Organizzazione ${id}: connessioni non chiuse (${failure.message})`)
			);
		return target;
	}

	/** Il nome nuovo, nell'elenco e nelle impostazioni dell'organizzazione. */
	async function renameOrg(id, name) {
		await getOrg(id);
		await saveOrg(id, { name });
	}

	/**
	 * Nome e impostazioni (read, domains, credentials) in una scrittura sola
	 * dell'organizzazione, poi il nome nell'elenco: se la seconda fallisce, la
	 * prima ha già tutto.
	 */
	async function saveOrg(id, { name, ...fields }) {
		await db(id, "db-orgs.update", { id, name, ...fields });
		await call("db-organizzazioni.update", { id, name });
	}

	// La colonna `plugin` resta nel database ma non si legge più: il plugin è
	// dell'agente (lib/migrations).
	async function getOrg(orgId) {
		assertId(orgId, "Organizzazione");
		const [org] = await db(orgId, "db-orgs.find", { query: { id: orgId } });
		if (!org) throw notFound("Organizzazione");
		return {
			id: org.id,
			name: org.name,
			read: org.read ?? [],
			domains: org.domains ?? [],
			credentials: org.credentials ?? []
		};
	}

	/**
	 * Le AI usabili dai dipendenti dell'organizzazione, nella forma completa
	 * (lib/fornitori, impostazioniDi).
	 */
	async function getFornitori(orgId) {
		assertId(orgId, "Organizzazione");
		const [org] = await db(orgId, "db-orgs.find", { query: { id: orgId } });
		if (!org) throw notFound("Organizzazione");
		return impostazioniDi(org.fornitori);
	}

	/** Il fornitore `id` usabile o no: le altre scelte restano come sono. */
	async function setFornitore(orgId, id, usabile) {
		const fornitori = await getFornitori(orgId);
		fornitori[id] = { usabile: usabile === true };
		await db(orgId, "db-orgs.update", { id: orgId, fornitori });
		return fornitori;
	}

	async function listAgents(orgId) {
		const agents = await db(orgId, "db-agents.find", { query: { orgId }, sort: "nome" });
		return agents.map(agent => ({
			nome: agent.nome,
			ruolo: agent.ruolo ?? "",
			plugins: agent.plugins ?? [],
			skill: agent.skill ?? [],
			// Gli agenti di prima sono di Claude.
			fornitore: agent.fornitore || "claude",
			modello: agent.modello ?? "",
			sviluppo: agent.sviluppo === true,
			body: String(agent.istruzioni ?? "").trim(),
			attivo: agent.attivo !== false,
			// Chi risponde a chi: vuoto = la direzione (lib/organigramma).
			rispondeA: agent.rispondeA ?? "",
			avviaDaSe: agent.avviaDaSe === true,
			permessi: permessiOf(agent.permessi)
		}));
	}

	async function listTasks(orgId) {
		assertId(orgId, "Organizzazione");
		const rows = await db(orgId, "db-tasks.find", { query: { orgId } });
		return rows.map(row => toTask(orgId, row)).sort((a, b) => a.creato.localeCompare(b.creato));
	}

	async function getTask(orgId, id) {
		assertId(orgId, "Organizzazione");
		assertId(id, "Task");
		const [row] = await db(orgId, "db-tasks.find", { query: { id, orgId } });
		if (!row) throw notFound("Task");
		return toTask(orgId, row);
	}

	async function saveTask(orgId, task) {
		assertId(orgId, "Organizzazione");
		assertId(task.id, "Task");
		await db(orgId, "db-tasks.update", {
			id: task.id,
			...Object.fromEntries(LINE_FIELDS.map(field => [field, oneLine(task[field])])),
			...Object.fromEntries(
				TEXT_FIELDS.map(field => [field, String(task[field] ?? "").trim()])
			),
			documenti: task.documenti ?? [],
			// Un task senza il campo lascia le attese com'è.
			...(task.attese !== undefined && { attese: task.attese }),
			// La copia e il ramo dello sviluppatore. Un task senza il campo lo
			// lascia com'è: l'aggiornamento tocca solo le colonne passate.
			...(task.sviluppo !== undefined && { sviluppo: task.sviluppo }),
			// I commit del programma nelle cartelle in scrittura dell'agente.
			...(task.cartelle !== undefined && { cartelle: task.cartelle }),
			...(task.approvatoDa !== undefined && { approvatoDa: oneLine(task.approvatoDa) }),
			...(task.modificheDa !== undefined && { modificheDa: oneLine(task.modificheDa) })
		});
		changed(orgId, task.id);
	}

	/**
	 * Toglie il task e la sua cartella (appunti, documenti, copia dello
	 * sviluppatore). rmSync non segue i link: quello che puntano resta. I giri
	 * restano nel database, perché la spesa del mese li conta.
	 */
	async function removeTask(orgId, id) {
		await getTask(orgId, id);
		await db(orgId, "db-tasks.remove", { id });
		fs.rmSync(taskDir(aiRoot, orgId, id), { recursive: true, force: true });
		changed(orgId, id);
	}

	// Un id di task resta unico fra tutte le organizzazioni, anche se ognuna ha
	// il suo database.
	async function idTaken(id) {
		const inDb = await eachOrg(
			async orgId =>
				(await db(orgId, "db-tasks.count", { query: { id } })) > 0 ? true : undefined,
			"Id del task nuovo"
		);
		return inDb === true || folderExists(aiRoot, id);
	}

	async function createTask(
		orgId,
		{
			titolo: given = "",
			richiesta,
			agente = "",
			avviso = "",
			inCoda = "",
			creatoDa = "Alessandro",
			propostoDa = "",
			approvatoDa = "",
			fase = "da-fare",
			tipo = "",
			obiettivoId = "",
			puntoId = null,
			attese = []
		},
		now = new Date()
	) {
		assertId(orgId, "Organizzazione");
		// Senza titolo scelto, la prima riga della richiesta.
		const titolo = oneLine(given) || titleOf(richiesta);
		const base = `${localDate(now)}-${slugOf(titolo)}`;
		let id = base;
		for (let n = 2; await idTaken(id); n++) id = `${base}-${n}`;
		const dir = taskDir(aiRoot, orgId, id);
		fs.mkdirSync(path.join(dir, "work"), { recursive: true });
		fs.mkdirSync(path.join(dir, "deliverables"), { recursive: true });
		const row = {
			id,
			titolo,
			agente: oneLine(agente),
			fase,
			lavoro: "",
			sessione: "",
			sessioneFornitore: "",
			sessioneRecinto: "",
			errore: "",
			avviso: oneLine(avviso),
			inCoda: oneLine(inCoda),
			creato: now.toISOString(),
			richiesta: String(richiesta).trim(),
			trovato: "",
			documenti: [],
			attese,
			note: "",
			creatoDa: oneLine(creatoDa) || "Alessandro",
			propostoDa: oneLine(propostoDa),
			approvatoDa: oneLine(approvatoDa),
			modificheDa: "",
			tipo: oneLine(tipo),
			obiettivoId: oneLine(obiettivoId),
			puntoId: Number.isInteger(puntoId) ? puntoId : null,
			sviluppo: null,
			cartelle: []
		};
		// La lista vuota, non null: null è un task di prima dell'archivio, che la
		// migrazione dei documenti importa (lib/migrations).
		await db(orgId, "db-tasks.create", { ...row, orgId, documentiImportati: [] });
		changed(orgId, id);
		return { ...row, consegnati: [], archiviato: true, consegnatiFuori: [] };
	}

	/**
	 * L'ultima misura di ogni obiettivo: l'ultimo punto riuscito che ne ha una,
	 * come `{ valore, at }`, per id dell'obiettivo.
	 */
	async function ultimeMisure(orgId) {
		const punti = await db(orgId, "db-punti.find", {
			query: { orgId, esito: "ok" },
			sort: ["at", "id"]
		});
		const misure = new Map();
		for (const punto of punti)
			if (typeof punto.valore === "number")
				misure.set(punto.obiettivoId, { valore: punto.valore, at: punto.at });
		return misure;
	}

	/**
	 * Missione, obiettivi e pausa: quello che serve al prompt di ogni giro e alla
	 * pagina Azienda. Le righe di prima delle colonne nuove le hanno vuote. Ogni
	 * obiettivo porta l'ultima misura (`ultimo`, o null): si legge dai punti, non
	 * si salva con l'obiettivo.
	 */
	async function readAzienda(orgId) {
		assertId(orgId, "Organizzazione");
		const [org] = await db(orgId, "db-orgs.find", { query: { id: orgId } });
		if (!org) throw notFound("Organizzazione");
		const misure = await ultimeMisure(orgId);
		return {
			missione: org.missione ?? "",
			obiettivi: (org.obiettivi ?? []).map(o => ({ ...o, ultimo: misure.get(o.id) ?? null })),
			pausa: org.pausa === true
		};
	}

	/**
	 * Un punto fatto: lo storico dell'obiettivo `obiettivoId`, scritto da
	 * `agente` all'istante `now`. `valore` è la misura, se il punto ne ha una.
	 */
	async function createPunto(
		orgId,
		{ obiettivoId, agente, valore = null, resoconto = "", taskId = "", esito = "ok" },
		now = new Date()
	) {
		assertId(orgId, "Organizzazione");
		const row = {
			orgId,
			obiettivoId: String(obiettivoId),
			at: now.toISOString(),
			agente: oneLine(agente),
			valore: typeof valore === "number" && Number.isFinite(valore) ? valore : null,
			resoconto: String(resoconto ?? "").trim(),
			taskId: String(taskId ?? ""),
			esito: esito === "senza-resoconto" ? esito : "ok"
		};
		const { id } = await db(orgId, "db-punti.create", row);
		return { id, ...row };
	}

	/**
	 * L'ultimo punto riuscito dell'obiettivo `obiettivoId` (`{ valore, at,
	 * resoconto }`), o null: il punto successivo si confronta con quello.
	 */
	async function lastPunto(orgId, obiettivoId) {
		assertId(orgId, "Organizzazione");
		const punti = await db(orgId, "db-punti.find", {
			query: { orgId, obiettivoId: String(obiettivoId), esito: "ok" },
			sort: ["at", "id"]
		});
		const punto = punti.at(-1);
		return punto
			? { valore: punto.valore ?? null, at: punto.at, resoconto: punto.resoconto ?? "" }
			: null;
	}

	/**
	 * Gli id degli obiettivi che punti e task portano, anche di obiettivi
	 * eliminati: lib/azienda non li ridà a un obiettivo nuovo, che altrimenti ne
	 * erediterebbe storico, misura e punto aperto.
	 */
	async function obiettiviUsati(orgId) {
		assertId(orgId, "Organizzazione");
		const punti = await db(orgId, "db-punti.find", { query: { orgId } });
		const tasks = await db(orgId, "db-tasks.find", { query: { orgId } });
		const ids = new Set();
		for (const row of [...punti, ...tasks]) if (row.obiettivoId) ids.add(row.obiettivoId);
		return [...ids];
	}

	/**
	 * Il punto dell'obiettivo `obiettivoId` è partito all'istante `iso`: lo
	 * scrive il programma, gli altri campi restano quelli salvati.
	 */
	async function setUltimoTentativo(orgId, obiettivoId, iso) {
		assertId(orgId, "Organizzazione");
		const [org] = await db(orgId, "db-orgs.find", { query: { id: orgId } });
		if (!org) throw notFound("Organizzazione");
		const obiettivi = (org.obiettivi ?? []).map(o =>
			obiettivoSalvato(o.id === obiettivoId ? { ...o, ultimoTentativo: iso } : o)
		);
		await db(orgId, "db-orgs.update", { id: orgId, obiettivi });
	}

	/**
	 * Per la pagina Azienda: missione, pausa e obiettivi con lo storico dei punti
	 * (gli ultimi PUNTI_VISTI, dal più recente, ognuno con i task che ha
	 * proposto), il punto in corso o fallito (`aperto`) e l'`avviso` che dice
	 * perché la cadenza non gira. `agents` sono gli agenti di listAgents.
	 * `prossimo`: la prossima scadenza dopo `now` degli obiettivi idonei (attivi,
	 * settimanali, con un responsabile) senza avviso, vuoto per gli altri.
	 */
	async function getAzienda(orgId, { agents, now = Date.now() } = {}) {
		const { missione, obiettivi, pausa } = await readAzienda(orgId);
		const squadra = agents ?? (await listAgents(orgId));
		const punti = await db(orgId, "db-punti.find", { query: { orgId }, sort: ["at", "id"] });
		// I task di punto che non sono in Fatto, dal più recente.
		const dei = (await db(orgId, "db-tasks.find", { query: { orgId, tipo: "punto" } }))
			.filter(task => task.fase !== "fatto")
			.sort((a, b) => String(b.creato).localeCompare(String(a.creato)));
		const recenti = obiettivi.map(o =>
			punti
				.filter(punto => punto.obiettivoId === o.id)
				.reverse()
				.slice(0, PUNTI_VISTI)
		);
		const ids = recenti.flat().map(punto => punto.id);
		const proposti = new Map();
		if (ids.length) {
			const rows = await db(orgId, "db-tasks.find", {
				query: { orgId, puntoId: { $in: ids } }
			});
			for (const row of rows.sort((a, b) =>
				String(a.creato).localeCompare(String(b.creato))
			)) {
				const list = proposti.get(row.puntoId) ?? [];
				list.push({
					id: row.id,
					titolo: row.titolo,
					agente: row.agente ?? "",
					fase: row.fase ?? ""
				});
				proposti.set(row.puntoId, list);
			}
		}
		return {
			missione,
			pausa,
			obiettivi: obiettivi.map((o, i) => {
				const task = dei.find(t => t.obiettivoId === o.id);
				const aperto = task
					? { id: task.id, fase: task.fase ?? "", errore: task.errore ?? "" }
					: null;
				const storico = punti.filter(punto => punto.obiettivoId === o.id).length;
				const avviso = avvisoDi(o, { aperto, task, storico, squadra });
				return {
					...o,
					punti: recenti[i].map(punto => ({
						id: punto.id,
						at: punto.at,
						agente: punto.agente ?? "",
						valore: punto.valore ?? null,
						resoconto: punto.resoconto ?? "",
						esito: punto.esito ?? "ok",
						taskId: punto.taskId ?? "",
						proposti: proposti.get(punto.id) ?? []
					})),
					aperto,
					// Con un avviso la cadenza è ferma: nessuna scadenza da promettere.
					prossimo:
						!avviso && idoneo(o) && GIORNI.includes(o.giorno)
							? new Date(prossimaScadenza(now, o.giorno)).toISOString()
							: "",
					avviso
				};
			})
		};
	}

	// Perché la cadenza di un obiettivo non gira, in una riga; vuoto se gira.
	function avvisoDi(o, { aperto, task, storico, squadra }) {
		const attivo = o.stato === "attivo";
		if (attivo && !o.responsabile && storico > 0)
			return "Senza responsabile: la cadenza è ferma";
		if (aperto?.errore) {
			const giorno = ROMA_GIORNO_BREVE.format(Date.parse(task.creato));
			return `Cadenza ferma: il punto del ${giorno} non è riuscito, Riprova o Elimina`;
		}
		const resp =
			attivo && o.responsabile
				? squadra.find(agent => sameName(agent.nome, o.responsabile))
				: null;
		if (resp?.attivo === false) return `Punto saltato: ${resp.nome} è disattivato`;
		if (resp && senzaPlugin(resp)) return `Punto saltato: ${resp.nome} non ha plugin`;
		return "";
	}

	/** La pausa salvata dell'azienda: la leggono il flusso alla partenza e gli agenti. */
	async function isPaused(orgId) {
		assertId(orgId, "Organizzazione");
		const [org] = await db(orgId, "db-orgs.find", { query: { id: orgId } });
		if (!org) throw notFound("Organizzazione");
		return org.pausa === true;
	}

	async function setPausa(orgId, pausa) {
		await getOrg(orgId);
		await db(orgId, "db-orgs.update", { id: orgId, pausa: pausa === true });
	}

	// Valori già controllati (lib/azienda).
	async function saveAzienda(orgId, { missione, obiettivi }) {
		assertId(orgId, "Organizzazione");
		await db(orgId, "db-orgs.update", { id: orgId, missione, obiettivi });
	}

	/**
	 * Un giro che parte: restituisce il suo id. L'id è dell'organizzazione: due
	 * organizzazioni hanno giri con lo stesso id.
	 */
	async function createRun(orgId, { taskId, agente, phase, sessione, startedAt }) {
		const run = await db(orgId, "db-runs.create", {
			orgId,
			taskId,
			agente,
			phase,
			sessione,
			startedAt,
			steps: 0
		});
		return run.id;
	}

	function closeRun(orgId, id, { endedAt, ok, errore, costUsd, steps }) {
		return db(orgId, "db-runs.update", { id, endedAt, ok, errore, costUsd, steps });
	}

	function setRunSteps(orgId, id, steps) {
		return db(orgId, "db-runs.update", { id, steps });
	}

	/**
	 * Alla partenza nessun giro è in corso. Un giro aperto con l'esito già
	 * scritto viene dall'importazione di prima che segnasse la fine: si chiude
	 * all'inizio, con il suo esito. Gli altri li ha lasciati uno spegnimento
	 * brusco: interrotti adesso. In ogni organizzazione, una dopo l'altra.
	 */
	async function closeOpenRuns(now = Date.now()) {
		await eachOrg(async orgId => {
			const open = await db(orgId, "db-runs.find", { query: { endedAt: null } });
			for (const run of open) {
				if (run.ok === true || run.ok === false) {
					await db(orgId, "db-runs.update", {
						id: run.id,
						endedAt: run.startedAt ?? now
					});
				} else {
					await db(orgId, "db-runs.update", {
						id: run.id,
						endedAt: now,
						ok: false,
						errore: "Interrotto: il programma è stato spento"
					});
				}
			}
		}, "Giri aperti alla partenza");
	}

	// Una voce arrivata quando il giro non è più seguito: i passi si ricontano.
	async function recountSteps(orgId, id) {
		const steps = await db(orgId, "db-activity.count", { query: { runId: id } });
		await setRunSteps(orgId, id, steps);
	}

	function addActivity({ runId, orgId, taskId, agente, at, kind, text }) {
		return db(orgId, "db-activity.create", { runId, orgId, taskId, agente, at, kind, text });
	}

	function runsOf(orgId, taskId) {
		return db(orgId, "db-runs.find", { query: { orgId, taskId }, sort: ["startedAt", "id"] });
	}

	/** I giri del task dal primo, ognuno con le voci del suo diario. */
	async function listRuns(orgId, taskId) {
		const runs = await runsOf(orgId, taskId);
		const voci = await db(orgId, "db-activity.find", {
			query: { orgId, taskId },
			sort: ["at", "id"]
		});
		return runs.map(run => ({
			id: run.id,
			phase: run.phase ?? "",
			startedAt: run.startedAt ?? null,
			endedAt: run.endedAt ?? null,
			ok: run.ok ?? null,
			errore: run.errore ?? "",
			costUsd: run.costUsd ?? null,
			steps: run.steps ?? 0,
			voci: voci
				.filter(voce => voce.runId === run.id)
				.map(({ at, kind, text }) => ({ at, kind, text: text ?? "" }))
		}));
	}

	/** La somma dei costi noti dei giri del task; null se nessuno ne ha uno. */
	async function taskCost(orgId, taskId) {
		const costs = (await runsOf(orgId, taskId))
			.map(run => run.costUsd)
			.filter(cost => typeof cost === "number");
		if (costs.length === 0) return null;
		// 0.1 + 0.2 non fa 0.3: un milionesimo di dollaro basta.
		return Math.round(costs.reduce((sum, cost) => sum + cost, 0) * 1e6) / 1e6;
	}

	/**
	 * Il costo di ogni task dell'organizzazione, come taskCost ma con una sola
	 * lettura: per id, solo i task con almeno un giro che ha un costo.
	 */
	async function taskCosts(orgId) {
		assertId(orgId, "Organizzazione");
		const sums = new Map();
		for (const run of await db(orgId, "db-runs.find", { query: { orgId } })) {
			if (typeof run.costUsd !== "number") continue;
			sums.set(run.taskId, (sums.get(run.taskId) ?? 0) + run.costUsd);
		}
		// Come in taskCost: un milionesimo di dollaro basta.
		for (const [taskId, sum] of sums) sums.set(taskId, Math.round(sum * 1e6) / 1e6);
		return sums;
	}

	/**
	 * I giri di ogni task dell'organizzazione, con una sola lettura: per id,
	 * in ordine di partenza, `{ fase, da, a, ok }` (millisecondi; `a` e `ok`
	 * null finché il giro non finisce). Per il Gantt della bacheca.
	 */
	async function taskRuns(orgId) {
		assertId(orgId, "Organizzazione");
		const giri = new Map();
		for (const run of await db(orgId, "db-runs.find", { query: { orgId } })) {
			if (!Number.isFinite(run.startedAt)) continue;
			const list = giri.get(run.taskId) ?? [];
			list.push({
				fase: run.phase ?? "",
				da: run.startedAt,
				a: Number.isFinite(run.endedAt) ? run.endedAt : null,
				ok: typeof run.ok === "boolean" ? run.ok : null
			});
			giri.set(run.taskId, list);
		}
		for (const list of giri.values()) list.sort((x, y) => x.da - y.da);
		return giri;
	}

	/**
	 * Quanto ha speso ogni agente nel mese di `now` a Roma: la somma dei costi
	 * dei giri partiti in quel mese, per nome. Una sola lettura per
	 * organizzazione; gli agenti senza giri non compaiono.
	 */
	async function monthlySpend(orgId, now = Date.now()) {
		assertId(orgId, "Organizzazione");
		const month = monthOf(now);
		const runs = await db(orgId, "db-runs.find", { query: { orgId } });
		const sums = new Map();
		for (const run of runs) {
			if (typeof run.costUsd !== "number" || !Number.isFinite(run.startedAt)) continue;
			if (monthOf(run.startedAt) !== month) continue;
			sums.set(run.agente, (sums.get(run.agente) ?? 0) + run.costUsd);
		}
		// Come in taskCost: un milionesimo di dollaro basta.
		for (const [agente, sum] of sums) sums.set(agente, Math.round(sum * 1e6) / 1e6);
		return sums;
	}

	/**
	 * I numeri della Dashboard: per ognuno degli ultimi `DASHBOARD_DAYS` giorni
	 * (fuso di Roma, oggi compreso, dal più vecchio) la spesa e i giri partiti;
	 * per il mese in corso spesa, giri, giri finiti in errore, passi e durata
	 * media dei giri chiusi con una durata (null se nessuno).
	 */
	async function dashboard(orgId, now = Date.now()) {
		assertId(orgId, "Organizzazione");
		const giorni = lastDays(now, DASHBOARD_DAYS).map(giorno => ({ giorno, costo: 0, giri: 0 }));
		const byDay = new Map(giorni.map(g => [g.giorno, g]));
		const month = monthOf(now);
		const mese = { costo: 0, giri: 0, errori: 0, passi: 0, durataMedia: null };
		let durata = 0;
		let chiusi = 0;
		const runs = await db(orgId, "db-runs.find", { query: { orgId } });
		for (const run of runs) {
			if (!Number.isFinite(run.startedAt)) continue;
			const cost = typeof run.costUsd === "number" ? run.costUsd : 0;
			const day = byDay.get(dayOf(run.startedAt));
			if (day) {
				day.giri++;
				day.costo += cost;
			}
			if (monthOf(run.startedAt) !== month) continue;
			mese.giri++;
			mese.costo += cost;
			mese.passi += Number.isFinite(run.steps) ? run.steps : 0;
			if (Number.isFinite(run.endedAt)) {
				if (run.ok === false) mese.errori++;
				// I giri importati dai file di prima hanno inizio e fine uguali:
				// una durata che non c'è, fuori dalla media.
				if (run.endedAt > run.startedAt) {
					durata += run.endedAt - run.startedAt;
					chiusi++;
				}
			}
		}
		// Come in taskCost: un milionesimo di dollaro basta.
		const round = n => Math.round(n * 1e6) / 1e6;
		for (const g of giorni) g.costo = round(g.costo);
		mese.costo = round(mese.costo);
		if (chiusi) mese.durataMedia = Math.round(durata / chiusi);
		return { giorni, mese };
	}

	return {
		dashboard,
		listOrgs,
		eachOrg,
		isOrgTaken,
		createOrg,
		trashOrg,
		renameOrg,
		saveOrg,
		getOrg,
		getFornitori,
		setFornitore,
		listAgents,
		listTasks,
		getTask,
		saveTask,
		removeTask,
		createTask,
		readAzienda,
		createPunto,
		lastPunto,
		obiettiviUsati,
		setUltimoTentativo,
		getAzienda,
		isPaused,
		setPausa,
		saveAzienda,
		createRun,
		closeRun,
		closeOpenRuns,
		setRunSteps,
		recountSteps,
		addActivity,
		listRuns,
		taskCost,
		taskCosts,
		taskRuns,
		monthlySpend
	};
}

module.exports = { createRepo, slugOf };
