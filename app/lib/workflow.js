"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const {
	CERVELLO_FILE,
	NUOVI_TASK_DESCRIZIONE_MAX,
	NUOVI_TASK_FILE,
	NUOVI_TASK_MAX,
	PROPOSAL_FILE,
	PUNTO_FILE,
	REQUIRED_HEADINGS,
	RESOCONTO_MAX,
	TASK_TITLE_MAX,
	analysisPrompt,
	changesPrompt,
	deliveryPrompt,
	devChangesPrompt,
	devDeliveryPrompt,
	folderDeliveryPrompt,
	planPrompt,
	pubblicazioniPrompt,
	puntoPrompt
} = require("./prompts");
const { applyFolder, impronta, protectedFiles } = require("./applica");
const { aChiPuoProporre, avviaSubito } = require("./organigramma");
const { commitFolder, openFolder } = require("./cartella");
const { FERMATO_DA_TE, FERMATO_IN_PAUSA } = require("./azienda");
const { puntoDovuto } = require("./cadenza");
const { GRAFICHE_FILE, PUBBLICAZIONI_FILE, usciteCollegate } = require("./pubblicazioni-import");
const { ATTESE_MAX, TESTO_MAX, cleanAttese, describe: describeAttese, hasCycle } = require("./attese");
const { ORG_NOT_FOUND } = require("./db");
const { senzaPlugin } = require("./fornitori");
const { NESSUN_REPOSITORY, SCRITTURA, permessiOf } = require("./permissions");
const { DOCUMENT_FILE, MANIFEST_FILE, STAGING_DIR, ensureTaskDirs, taskDir } = require("./store");

// Quello che lo sviluppatore consegna, in deliverables: il ramo in un pacchetto
// e il riassunto del lavoro.
const BUNDLE_FILE = "ramo.bundle";
const SUMMARY_FILE = "riassunto.md";
const SUMMARY_MAX = 20_000;

class WorkflowError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

// Quello che l'agente lascia sul disco non è fidato: un link simbolico farebbe
// leggere al programma, che non è nel sandbox, file che l'agente non può aprire.
function readRegular(file) {
	return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()
		? fs.readFileSync(file, "utf8")
		: null;
}

// proposal.json con il suo riassunto: tutto quello che serve al piano dello
// sviluppatore, la base della proposta degli altri.
function parseProposal(work) {
	const text = readRegular(path.join(work, PROPOSAL_FILE));
	if (text === null) throw new Error("Proposta mancante: l'agente non ha scritto proposal.json");

	let proposal;
	try {
		proposal = JSON.parse(text);
	} catch {
		throw new Error("Proposta non valida: proposal.json non è un JSON leggibile");
	}
	const { summary } = proposal ?? {};
	if (typeof summary !== "string" || !summary.trim())
		throw new Error("Proposta non valida: manca il riassunto");
	return { summary: summary.trim(), proposal };
}

// Il piano dello sviluppatore: solo il riassunto, nessun documento.
function readPlan(work) {
	return parseProposal(work).summary;
}

function readProposal(work) {
	const { summary, proposal } = parseProposal(work);
	const { documents } = proposal;
	if (!Array.isArray(documents) || documents.length === 0)
		throw new Error("Proposta non valida: nessun documento");
	const files = documents.map(d => d?.file);
	if (!files.every(file => typeof file === "string" && DOCUMENT_FILE.test(file)))
		throw new Error("Proposta non valida: nome di documento non ammesso");
	if (new Set(files).size !== files.length)
		throw new Error("Proposta non valida: documento ripetuto");

	return {
		summary,
		documenti: documents.map(d => ({
			file: d.file,
			titolo:
				String(d.title ?? "")
					.replace(/\s+/g, " ")
					.trim() || d.file,
			scelto: true
		}))
	};
}

// I documenti confermati devono esserci, con i loro titoli; il resto si toglie,
// tranne i documenti per l'archivio (documenti/ e documenti.json) e le
// pubblicazioni (pubblicazioni.json e grafiche.json), che il programma importa
// dopo (lib/archivio, lib/pubblicazioni-import).
function checkDelivered(deliverables, files) {
	const keep = [...files, STAGING_DIR, MANIFEST_FILE, PUBBLICAZIONI_FILE, GRAFICHE_FILE];
	for (const name of fs.readdirSync(deliverables)) {
		if (!keep.includes(name))
			fs.rmSync(path.join(deliverables, name), { recursive: true, force: true });
	}
	for (const file of files) {
		const text = readRegular(path.join(deliverables, file));
		if (text === null) throw new Error(`Documento mancante: ${file}`);
		const lines = text.split("\n");
		const missing = REQUIRED_HEADINGS.find(
			heading => !lines.some(line => line.trim().startsWith(heading))
		);
		if (missing) throw new Error(`${file}: manca il titolo «${missing}»`);
	}
}

// Il riassunto dello sviluppatore si apre una volta sola, senza seguire i link:
// un processo lasciato dall'agente potrebbe sostituire il file fra un controllo
// e la lettura. Se ne tengono al più SUMMARY_MAX caratteri.
function readDevSummary(file) {
	const notRegular = () => new Error(`Riassunto non valido: ${SUMMARY_FILE} non è un file vero`);
	let fd;
	try {
		// O_NONBLOCK: aprire una FIFO non deve bloccare in attesa di chi scrive.
		fd = fs.openSync(
			file,
			fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
		);
	} catch (error) {
		if (error.code === "ENOENT")
			throw new Error(`Riassunto mancante: l'agente non ha scritto ${SUMMARY_FILE}`);
		throw notRegular();
	}
	try {
		if (!fs.fstatSync(fd).isFile()) throw notRegular();
		// Un carattere in UTF-8 occupa al più 4 byte.
		const buffer = Buffer.alloc(SUMMARY_MAX * 4);
		let length = 0;
		let n;
		while (
			length < buffer.length &&
			(n = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0
		)
			length += n;
		return Array.from(buffer.toString("utf8", 0, length))
			.slice(0, SUMMARY_MAX)
			.join("")
			.trim();
	} finally {
		fs.closeSync(fd);
	}
}

// nuovi-task.json non supera questo peso: 10 task con titolo e descrizione
// pieni, in UTF-8, ci stanno.
const NUOVI_TASK_BYTES = 512 * 1024;
// cervello.json: 10 note di 4 000 caratteri, anche scritte con le sequenze \u, ci stanno.
const CERVELLO_BYTES = 512 * 1024;
// punto.json: un resoconto pieno, in UTF-8, e il valore.
const PUNTO_BYTES = 64 * 1024;

// Un file piccolo che l'agente lascia nella cartella di lavoro (`nome` nei
// messaggi): come il riassunto dello sviluppatore, si apre una volta sola,
// senza seguire i link e solo se è un file vero, e non supera `maxBytes`. null
// se non c'è.
function readSmallFile(file, maxBytes, nome) {
	const notRegular = () => new Error(`${nome} non è un file vero`);
	let fd;
	try {
		// O_NONBLOCK: una FIFO al suo posto non deve bloccare il giro.
		fd = fs.openSync(
			file,
			fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
		);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw notRegular();
	}
	try {
		if (!fs.fstatSync(fd).isFile()) throw notRegular();
		// Un byte in più del massimo: se arriva, il file è troppo grande.
		const buffer = Buffer.alloc(maxBytes + 1);
		let length = 0;
		let n;
		while (
			length < buffer.length &&
			(n = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0
		)
			length += n;
		if (length > maxBytes) throw new Error(`${nome} è troppo grande`);
		return buffer.toString("utf8", 0, length);
	} finally {
		fs.closeSync(fd);
	}
}

// «8 000», come si scrive nei testi.
const thousands = n => String(n).replace(/\B(?=(\d{3})+$)/g, " ");

// I task che l'agente propone ad altri agenti.
const readNuoviTask = file => readSmallFile(file, NUOVI_TASK_BYTES, NUOVI_TASK_FILE);

// Il punto della situazione scritto dall'agente: `resoconto` (testo non vuoto,
// al più RESOCONTO_MAX caratteri) e `valore` (un numero da zero in su, o
// niente). Lancia se il resoconto non c'è o non va; un valore sbagliato da
// solo diventa null, e `valoreScartato` lo dice.
function parsePunto(text) {
	if (text === null) throw new Error(`L'agente non ha scritto ${PUNTO_FILE}`);
	let punto;
	try {
		punto = JSON.parse(text);
	} catch {
		throw new Error(`${PUNTO_FILE} non è un JSON leggibile`);
	}
	if (!punto || typeof punto !== "object" || Array.isArray(punto))
		throw new Error(`${PUNTO_FILE} non è un oggetto con il resoconto`);
	const resoconto = typeof punto.resoconto === "string" ? punto.resoconto.trim() : "";
	if (!resoconto) throw new Error(`${PUNTO_FILE}: manca il resoconto`);
	if (resoconto.length > RESOCONTO_MAX)
		throw new Error(
			`${PUNTO_FILE}: il resoconto è lungo al massimo ${thousands(RESOCONTO_MAX)} caratteri`
		);
	const { valore } = punto;
	const assente = valore === undefined || valore === null;
	const buono = typeof valore === "number" && Number.isFinite(valore) && valore >= 0;
	return {
		resoconto,
		valore: buono ? valore : null,
		valoreScartato: !assente && !buono
	};
}

// L'elenco dei task proposti: un JSON con al più NUOVI_TASK_MAX voci. Le voci
// si controllano una per una dopo, alla creazione.
function parseNuoviTask(text) {
	let list;
	try {
		list = JSON.parse(text);
	} catch {
		throw new Error(`${NUOVI_TASK_FILE} non è un JSON leggibile`);
	}
	if (!Array.isArray(list)) throw new Error(`${NUOVI_TASK_FILE} non è un elenco di task`);
	return list;
}

// Quello che l'agente scrive torna nel diario: su una riga, e non troppo lungo.
function shortText(value, max) {
	const chars = Array.from(String(value).replace(/\s+/g, " ").trim());
	return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

// La copia che la 8093 monta: la sua radice, risolta. Il tema no: l'agente
// può mettere un link al suo posto (o al posto di una cartella sopra) anche
// dopo un controllo, con un processo rimasto acceso, e Docker lo seguirebbe sul
// Mac esponendo file come ~/.ssh al PHP del tema. La radice invece l'agente
// non la può sostituire (la cartella del task non è scrivibile per lui); i
// link dentro la copia si risolvono nel container (vedi docker-compose.yml).
function copyDirOf(clone) {
	const invalid = () =>
		new Error("La copia dello sviluppatore non è una cartella vera: la 8093 non parte");
	let root;
	let expected;
	try {
		root = fs.realpathSync(clone);
		expected = path.join(fs.realpathSync(path.dirname(clone)), path.basename(clone));
	} catch {
		throw invalid();
	}
	if (root !== expected || !fs.statSync(root).isDirectory()) throw invalid();
	return root;
}

// Giri contemporanei in tutto, di agenti diversi.
const MAX_PARALLEL = 2;

// Lunghezza massima del titolo di un task, come nel modulo.
const TITLE_MAX = TASK_TITLE_MAX;

// Piani di un agente che possono aspettare Alessandro insieme: oltre, un primo
// piano non parte finché lui non ne conferma uno. Si spende solo per piani che
// legge, e un piano non invecchia mentre gli altri si consegnano.
const PLANS_WAITING_MAX = 2;
// Elimina su un task al lavoro: quanto aspettare che il suo giro fermato si
// chiuda (il runner manda SIGKILL dopo pochi secondi; la 8093 può tardare).
const HALT_WAIT = 30_000;

// Esito di un giro che non è partito: agente disattivato o coda fermata.
const HELD = "held";
const PLANS = "plans";
const DROPPED = "dropped";

// La 8093 di base non c'è: i test e chi non usa lo sviluppatore non accendono
// nulla. Il servizio dei task passa quella vera (lib/sito-agente).
const NO_SITE = { start: async () => {}, stop: async () => {} };

// Un'accensione della 8093 che non finisce (Docker appeso, il Mac sospeso)
// terrebbe il lucchetto per sempre e fermerebbe tutte le consegne dopo.
const SITE_START_TIMEOUT = 5 * 60 * 1000;
const SITE_START_LATE = "Il sito di prova non si è acceso entro 5 minuti";
// Anche lo spegnimento ha un tempo massimo: alla partenza la bacheca lo
// aspetta prima di aprirsi, in consegna tiene il lucchetto della 8093.
const SITE_STOP_TIMEOUT = 60 * 1000;

// I task che un agente può aspettare, nel prompt: quelli non in Fatto, i più recenti.
const FASI_APERTE = ["backlog", "da-fare", "in-lavorazione", "da-confermare"];
const TASK_APERTI_MAX = 30;
// Le uscite dei prossimi giorni nel prompt di chi scrive i post.
const USCITE_GIORNI = 30;

// C'è qualcosa a quel percorso, anche un link (che non si segue).
function exists(file) {
	try {
		fs.lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

const ATTESE_SOLO_BACKLOG = "Le attese si cambiano solo in Backlog";
const ATTESA_PAUSA = "L'azienda è in pausa: il task partirà quando la riprendi";

function createWorkflow({
	aiRoot,
	repo,
	execute,
	maxParallel = MAX_PARALLEL,
	devRepo = require("./devrepo"),
	sito = NO_SITE,
	repoRoot,
	siteStartTimeout = SITE_START_TIMEOUT,
	siteStopTimeout = SITE_STOP_TIMEOUT,
	plansWaitingMax = PLANS_WAITING_MAX,
	// Ferma i processi dei giri di un'organizzazione e aspetta che siano chiusi
	// (il runner): la pausa dell'azienda. I test passano un runner finto.
	stopOrg = async () => {},
	// Il contrario, alla ripresa: il runner torna a far partire i giri
	// dell'organizzazione, che dopo stopOrg rifiuta.
	releaseOrg = async () => {},
	// «Ferma» su un task: il runner chiude il suo giro e non lo fa più partire
	// finché releaseTask, a giro chiuso.
	stopTask = async () => {},
	releaseTask = async () => {},
	haltWait = HALT_WAIT,
	// Scrive l'ultimo tentativo del punto di un obiettivo. Il servizio passa
	// orgs.segnaTentativo, in fila con i salvataggi degli obiettivi, che
	// altrimenti lo sovrascriverebbero; da solo (i test) lo scrive il repo.
	segnaTentativo = (orgId, obiettivoId, iso) => repo.setUltimoTentativo(orgId, obiettivoId, iso),
	// L'archivio dei documenti (lib/archivio, passato dal servizio: questo file
	// non lo carica). A consegna riuscita riceve i documenti del task; senza
	// (le prove di prima) non si archivia nulla.
	archivio = null,
	// Le pubblicazioni (lib/pubblicazioni con lib/pubblicazioni-import, passate
	// dal servizio): a consegna riuscita, dopo i documenti, le uscite di
	// pubblicazioni.json e le grafiche di grafiche.json. Senza (le prove di
	// prima) non si importano.
	pubblicazioni = null,
	// Il cervello dell'azienda (lib/cervello, passato dal servizio): a giro
	// riuscito riceve le note di work/cervello.json. Senza (le prove di prima)
	// il file si toglie e nient'altro.
	cervello = null,
	// L'ora di adesso (ms), per le attese: quando una data scocca e quando una
	// persona segna «È pronto». I test la fissano.
	clock = Date.now
}) {
	// I giri in attesa, nell'ordine in cui sono arrivati. `held`: l'agente è
	// disattivato, o ha già troppi piani da confermare (`plans`), o l'azienda è
	// in pausa, e il giro aspetta `resume` (o `unpause`). `urgent`: nasce da
	// una decisione di Alessandro e passa davanti ai primi piani dello stesso
	// agente.
	const queue = [];
	// Un posto per agente (`${orgId}/${agente}`): al più `maxParallel` in tutto.
	// `started` diventa vero quando il controllo dell'agente è passato.
	const slots = new Map();
	const busy = new Set();
	let seq = 0;
	let waiters = [];
	let stopped = false;
	// Le organizzazioni in pausa. La pausa è salvata nel database; qui si tiene
	// per decidere senza attese, e recover la rilegge alla partenza.
	const paused = new Set();
	// I task fermati da Alessandro mentre il loro giro era già partito o stava
	// per partire: il giro finisce con FERMATO_DA_TE.
	const halted = new Set();
	// Le azioni della bacheca leggono e scrivono il database con delle attese
	// in mezzo: una alla volta, così due clic su Conferma non passano entrambi
	// il controllo del task occupato e due task uguali non prendono lo stesso id.
	let turn = Promise.resolve();
	// La 8093 è una sola: le consegne degli sviluppatori la usano una alla
	// volta, anche se sono di agenti diversi e girano in parallelo.
	let siteTurn = Promise.resolve();

	const key = (orgId, id) => `${orgId}/${id}`;

	function guard(fn) {
		return (...args) => {
			const result = turn.then(() => fn(...args));
			turn = result.catch(() => {});
			return result.catch(error => {
				// Anche un'organizzazione senza cartella, rifiutata dai servizi dati.
				if (error.code === "ENOTFOUND" || error.type === ORG_NOT_FOUND)
					throw new WorkflowError(404, error.message);
				throw error;
			});
		};
	}

	// Fermo: niente in corso e, in coda, solo giri che aspettano un agente.
	function settled() {
		return slots.size === 0 && (stopped || queue.every(job => job.held));
	}

	function pump() {
		const ready = j => !j.held && !slots.has(key(j.orgId, j.agente));
		while (!stopped && slots.size < maxParallel) {
			const job = queue.find(j => j.urgent && ready(j)) ?? queue.find(ready);
			if (!job) break;
			queue.splice(queue.indexOf(job), 1);
			launch(job);
		}
		if (settled()) {
			waiters.forEach(resolve => resolve());
			waiters = [];
		}
	}

	// Chi aspetta che un'organizzazione non abbia più giri presi (orgIdle).
	let orgWaiters = [];
	const orgBusy = orgId => [...slots.values()].some(slot => slot.orgId === orgId);

	function wakeOrgWaiters() {
		orgWaiters = orgWaiters.filter(waiter => {
			if (orgBusy(waiter.orgId)) return true;
			waiter.resolve(true);
			return false;
		});
	}

	function launch(job) {
		const slotKey = key(job.orgId, job.agente);
		const slot = { orgId: job.orgId, agente: job.agente, taskId: job.id, phase: job.phase };
		slots.set(slotKey, slot);
		run(job, slot)
			.then(outcome => {
				if ((outcome === HELD || outcome === PLANS) && !stopped) {
					// Torna al suo posto nella coda, prima dei giri arrivati dopo;
					// se nel frattempo l'agente è stato riattivato, o Alessandro ha
					// deciso su un piano, riparte subito. In pausa mai: ripartirebbe
					// e tornerebbe indietro di continuo.
					job.held = !slot.resumed || paused.has(job.orgId);
					job.plans = outcome === PLANS;
					const at = queue.findIndex(j => j.seq > job.seq);
					queue.splice(at < 0 ? queue.length : at, 0, job);
				} else {
					busy.delete(key(job.orgId, job.id));
				}
			})
			.finally(async () => {
				// Il runner libera il task fermato prima che un Riprova lo rimetta
				// in coda.
				if (halted.delete(key(job.orgId, job.id)))
					await releaseTask(job.orgId, job.id).catch(error =>
						console.error(`Task ${job.id}: ${error.message}`)
					);
				slots.delete(slotKey);
				wakeOrgWaiters();
				pump();
			});
	}

	function enqueue(orgId, task, phase, held = false, urgent = false) {
		busy.add(key(orgId, task.id));
		queue.push({
			orgId,
			id: task.id,
			agente: task.agente,
			phase,
			seq: seq++,
			held: held || paused.has(orgId),
			urgent
		});
		pump();
	}

	// Il giro in coda resta scritto nel task fino alla partenza: se il programma
	// si spegne mentre aspetta un agente disattivato, al riavvio aspetta ancora.
	async function saveAndQueue(orgId, task, phase, urgent = false) {
		task.inCoda = phase;
		await repo.saveTask(orgId, task);
		enqueue(orgId, task, phase, false, urgent);
	}

	/**
	 * L'agente è tornato attivo, o Alessandro ha deciso su un suo piano: i
	 * giri in attesa ripartono (chi aspetta ancora torna in attesa da sé).
	 */
	function resume(orgId, agente) {
		const nome = String(agente).toLowerCase();
		unhold(job => job.orgId === orgId && job.agente.toLowerCase() === nome);
	}

	function unhold(same) {
		for (const job of queue) if (same(job)) job.held = false;
		// Un giro che sta ancora leggendo l'agente può averlo visto disattivato.
		for (const slot of slots.values()) if (same(slot)) slot.resumed = true;
		pump();
	}

	// Un task cancellato o una scrittura fallita mentre l'agente lavora non
	// deve far cadere il programma.
	async function fail(orgId, id, error) {
		try {
			const task = await repo.getTask(orgId, id);
			task.fase = "in-lavorazione";
			task.errore = String(error.message ?? error);
			task.inCoda = "";
			await repo.saveTask(orgId, task);
		} catch (saveError) {
			console.error(`Task ${id}: ${error.message ?? error} (${saveError.message})`);
		}
	}

	// Il task com'è a giro riuscito, controllato ma non ancora salvato: prima si
	// chiude il giro, così chi vede il task cambiato trova già costo ed esito.
	// `sessione`: { sessione, sessioneFornitore, sessioneRecinto } (sessioneDelGiro).
	async function finishAnalysis(orgId, id, sessione) {
		const task = await repo.getTask(orgId, id);
		const { summary, documenti } = readProposal(path.join(taskDir(aiRoot, orgId, id), "work"));
		return Object.assign(task, {
			trovato: summary,
			documenti,
			...sessione,
			fase: "da-confermare",
			errore: ""
		});
	}

	async function finishDelivery(orgId, id) {
		const task = await repo.getTask(orgId, id);
		const files = task.documenti.filter(d => d.scelto).map(d => d.file);
		checkDelivered(path.join(taskDir(aiRoot, orgId, id), "deliverables"), files);
		return Object.assign(task, { fase: "fatto", errore: "" });
	}

	// Il piano dello sviluppatore: niente documenti da scegliere, si dà il via.
	async function finishPlan(orgId, id, sessione) {
		const task = await repo.getTask(orgId, id);
		const trovato = readPlan(path.join(taskDir(aiRoot, orgId, id), "work"));
		return Object.assign(task, {
			trovato,
			documenti: [],
			...sessione,
			fase: "da-confermare",
			errore: ""
		});
	}

	// Il ramo consegnato entra nel repo vero come `agenti/<nome>/<id>`. Dopo una
	// consegna la copia è dell'agente (config e hook di git compresi): git gira
	// solo sul repo vero e su una copia del pacchetto, mai nella copia.
	async function finishDevDelivery(orgId, id, agente) {
		const task = await repo.getTask(orgId, id);
		const deliverables = path.join(taskDir(aiRoot, orgId, id), "deliverables");
		// Il riassunto prima del ramo: una consegna incompleta non tocca il repo.
		const riassunto = readDevSummary(path.join(deliverables, SUMMARY_FILE));
		const base = task.sviluppo?.base;
		const ref = `agenti/${agente}/${id}`;
		if (!repoRoot) throw new Error(NESSUN_REPOSITORY);
		devRepo.importBundle({ repoRoot, bundle: path.join(deliverables, BUNDLE_FILE), base, ref });
		const { ramo, commits, file, avvisi } = devRepo.describeBranch({ repoRoot, base, ref });
		return Object.assign(task, {
			sviluppo: { base, ramo, commits, file, avvisi, riassunto },
			fase: "fatto",
			errore: ""
		});
	}

	// Le cartelle in scrittura dell'agente: assolute, con il loro ramo.
	function workFoldersOf(agent) {
		const cartelle = permessiOf(agent?.permessi).cartelle.filter(c => c.permesso === SCRITTURA);
		if (cartelle.length && !repoRoot) throw new Error(NESSUN_REPOSITORY);
		return cartelle.map(c => ({ ...c, abs: path.join(repoRoot, c.percorso) }));
	}

	// Un repository (il worktree di una cartella in scrittura) lo usa una
	// consegna alla volta, dal controllo che sia pulito fino al commit: due
	// agenti sulla stessa cartella, o su due cartelle dello stesso worktree, si
	// mescolerebbero.
	const folderTurns = new Map();
	function onFolder(top, fn) {
		const result = (folderTurns.get(top) ?? Promise.resolve()).then(() => {
			if (stopped)
				throw new Error("Interrotto: il programma si è chiuso prima della consegna");
			return fn();
		});
		const tail = result.catch(() => {});
		folderTurns.set(top, tail);
		tail.then(() => {
			if (folderTurns.get(top) === tail) folderTurns.delete(top);
		});
		return result;
	}

	// Tutti i repository di una consegna, presi sempre nello stesso ordine:
	// due consegne che ne vogliono due non si aspettano a vicenda per sempre.
	function onFolders(tops, fn) {
		const sorted = [...new Set(tops)].sort();
		return sorted.reduceRight((inner, top) => () => onFolder(top, inner), fn)();
	}

	// Lo sviluppatore con le cartelle in scrittura consegna solo il riassunto:
	// le modifiche sono già nelle cartelle, i commit li fa il programma.
	async function finishFolderDevDelivery(orgId, id) {
		const task = await repo.getTask(orgId, id);
		const deliverables = path.join(taskDir(aiRoot, orgId, id), "deliverables");
		const riassunto = readDevSummary(path.join(deliverables, SUMMARY_FILE));
		return Object.assign(task, {
			sviluppo: { ...task.sviluppo, riassunto },
			fase: "fatto",
			errore: ""
		});
	}

	/**
	 * Il punto della situazione a giro riuscito: legge work/punto.json, salva il
	 * punto nello storico dell'obiettivo e porta il task in Fatto con il
	 * resoconto. Un file mancante o sbagliato non fa fallire il giro, che è
	 * costato: il punto si salva «senza resoconto» e il diario lo dice.
	 * Restituisce il task, non ancora salvato, e il punto.
	 */
	async function finishPunto(orgId, id, agente, runId) {
		const note = text =>
			record({ runId, orgId, taskId: id, agente, at: Date.now(), kind: "error", text });
		const task = await repo.getTask(orgId, id);
		const file = path.join(taskDir(aiRoot, orgId, id), "work", PUNTO_FILE);
		let letto;
		try {
			letto = parsePunto(readSmallFile(file, PUNTO_BYTES, PUNTO_FILE));
		} catch (error) {
			await note(`${error.message}: punto senza resoconto`);
			letto = null;
		}
		if (letto?.valoreScartato)
			await note(`${PUNTO_FILE}: valore non valido, il punto resta senza misura`);
		const punto = await repo.createPunto(orgId, {
			obiettivoId: task.obiettivoId,
			agente,
			valore: letto?.valore ?? null,
			resoconto: letto?.resoconto ?? "",
			taskId: id,
			esito: letto ? "ok" : "senza-resoconto"
		});
		Object.assign(task, { trovato: letto?.resoconto ?? "", fase: "fatto", errore: "" });
		return { task, punto };
	}

	// La copia del ramo `website` si fa una volta, prima del primo giro. Senza
	// la sua base (un'interruzione fra copia e salvataggio) la copia non serve:
	// si rifà, senza mai lanciare git dentro quella vecchia.
	function ensureClone(orgId, task) {
		// Senza repository (l'app del Mac quando non se n'è scelto uno) né
		// copia, né consegna, né 8093: il giro si ferma prima dell'agente.
		if (!repoRoot) throw new Error(NESSUN_REPOSITORY);
		const clone = path.join(taskDir(aiRoot, orgId, task.id), "repo");
		const present = fs.lstatSync(clone, { throwIfNoEntry: false });
		if (present && task.sviluppo?.base) return;
		if (present) fs.rmSync(clone, { recursive: true, force: true });
		const { base } = devRepo.prepareClone({ repoRoot, dest: clone });
		task.sviluppo = { base };
	}

	// In «Fatto» il ramo è nel repo vero: la copia, un repo git dell'agente
	// dentro il repo vero, non serve più. rmSync non segue i link. Se una
	// consegna fallisce la copia resta: Riprova lavora ancora lì.
	function removeClone(orgId, id) {
		try {
			fs.rmSync(path.join(taskDir(aiRoot, orgId, id), "repo"), {
				recursive: true,
				force: true
			});
		} catch (error) {
			console.error(`Task ${id}: copia non tolta (${error.message})`);
		}
	}

	// L'accensione, con un tempo massimo: scaduto, il giro fallisce e lo
	// spegnimento parte comunque, così il lucchetto si libera.
	async function startSite(copyDir) {
		let timer;
		const late = new Promise((resolve, reject) => {
			timer = setTimeout(() => reject(new Error(SITE_START_LATE)), siteStartTimeout);
		});
		try {
			await Promise.race([sito.start({ copyDir }), late]);
		} finally {
			clearTimeout(timer);
		}
	}

	// Lo spegnimento, con un tempo massimo: scaduto o fallito si scrive in
	// console e si va avanti (la 8093 la rispegne il giro dopo o la partenza
	// dopo). Non lancia mai.
	async function stopSite(when) {
		let timer;
		const late = new Promise(resolve => {
			timer = setTimeout(() => resolve(true), siteStopTimeout);
		});
		try {
			if (await Promise.race([sito.stop().then(() => false), late]))
				console.error(
					`Sito di prova: ${when} non si è spento entro ${Math.ceil(siteStopTimeout / 1000)} s`
				);
		} catch (error) {
			console.error(
				`Sito di prova: spegnimento ${when} non riuscito (${error.message ?? error})`
			);
		} finally {
			clearTimeout(timer);
		}
	}

	// La consegna dello sviluppatore con la 8093 accesa sul tema della sua
	// copia. Accensione e spegnimento sempre in fila nello stesso giro: lo
	// spegnimento parte quando l'accensione ha finito, riuscita o no, o quando
	// è scaduto il suo tempo.
	function onSite(orgId, clone, work) {
		const result = siteTurn.then(async () => {
			// Il programma si è chiuso mentre il giro aspettava la 8093: non si
			// accende più, resterebbe accesa dopo l'uscita.
			if (stopped)
				throw new Error("Interrotto: il programma si è chiuso prima della consegna");
			// L'azienda è andata in pausa mentre il giro aspettava la 8093.
			if (paused.has(orgId)) throw new Error(FERMATO_IN_PAUSA);
			const copyDir = copyDirOf(clone);
			try {
				await startSite(copyDir);
				return await work();
			} finally {
				await stopSite("a fine consegna");
			}
		});
		siteTurn = result.catch(() => {});
		return result;
	}

	// I giri in corso per organizzazione e id (ogni organizzazione conta i suoi
	// giri da 1): i passi contati, l'ultima voce e le scritture del diario in
	// fila, perché il giro si chiuda dopo l'ultima.
	const live = new Map();
	let late = Promise.resolve();

	const logDiary = (runId, error) =>
		console.error(`Diario del giro ${runId}: ${error.message ?? error}`);

	async function openRun(orgId, task, phase, session) {
		const runId = await repo.createRun(orgId, {
			taskId: task.id,
			agente: task.agente,
			phase,
			sessione: session.id,
			startedAt: Date.now()
		});
		live.set(key(orgId, runId), {
			orgId,
			taskId: task.id,
			steps: 0,
			last: "",
			writes: Promise.resolve()
		});
		return runId;
	}

	// Il giro si chiude anche se il task non si salva: un errore qui si annota
	// e non cambia l'esito del task.
	async function closeRun(orgId, runId, { ok, errore, costUsd }) {
		const entry = live.get(key(orgId, runId));
		await entry.writes;
		live.delete(key(orgId, runId));
		try {
			await repo.closeRun(orgId, runId, {
				endedAt: Date.now(),
				ok,
				errore,
				costUsd: costUsd ?? null,
				steps: entry.steps
			});
		} catch (error) {
			logDiary(runId, error);
		}
	}

	/**
	 * Una voce del diario (evento `ai.activity`): si conta subito, si scrive in
	 * fila alle altre del suo giro.
	 */
	function record(activity) {
		// Senza giro la voce non ha dove andare.
		if (!Number.isInteger(activity.runId)) return Promise.resolve();
		const entry = live.get(key(activity.orgId, activity.runId));
		if (!entry) {
			late = late
				.then(() => repo.addActivity(activity))
				.then(() => repo.recountSteps(activity.orgId, activity.runId))
				.catch(error => logDiary(activity.runId, error));
			return late;
		}
		entry.steps += 1;
		entry.last = activity.text;
		const steps = entry.steps;
		entry.writes = entry.writes
			.then(() => repo.addActivity(activity))
			.then(() => repo.setRunSteps(activity.orgId, activity.runId, steps))
			.catch(error => logDiary(activity.runId, error));
		return entry.writes;
	}

	// Il giro in corso del task: il suo diario si tiene in memoria.
	function liveRun(orgId, id) {
		for (const entry of live.values()) {
			if (entry.orgId === orgId && entry.taskId === id) return entry;
		}
		return null;
	}

	function lastStep(orgId, id) {
		return liveRun(orgId, id)?.last ?? "";
	}

	/**
	 * I task che l'agente propone ad altri agenti, letti da work/nuovi-task.json
	 * dopo un giro riuscito. Il file si toglie sempre. I task validi nascono con
	 * `creatoDa` e `propostoDa` = l'agente, nel Backlog (la direzione decide
	 * spostandoli in Da fare) o, se l'agente decide e ha l'interruttore, già in
	 * Da fare; ogni scarto è una voce `error` nel diario del giro, ogni task
	 * creato una voce `tool`. Non lancia mai: una proposta sbagliata non disfa il
	 * lavoro del giro. `puntoId` e `obiettivoId`: il punto della situazione da
	 * cui nascono e il suo obiettivo (quello del task di punto).
	 */
	async function delegate(
		orgId,
		taskId,
		agente,
		runId,
		{ puntoId = null, obiettivoId = "" } = {}
	) {
		const note = (kind, text) =>
			record({ runId, orgId, taskId, agente, at: Date.now(), kind, text });
		const file = path.join(taskDir(aiRoot, orgId, taskId), "work", NUOVI_TASK_FILE);
		let list;
		try {
			const text = readNuoviTask(file);
			if (text === null) return;
			list = parseNuoviTask(text);
		} catch (error) {
			await note("error", `${error.message}: nessun task creato`);
			return;
		} finally {
			try {
				fs.rmSync(file, { recursive: true, force: true });
			} catch (error) {
				console.error(`Task ${taskId}: ${NUOVI_TASK_FILE} non tolto (${error.message})`);
			}
		}
		if (list.length > NUOVI_TASK_MAX) {
			await note(
				"error",
				`${NUOVI_TASK_FILE} ha ${list.length} task, al più ${NUOVI_TASK_MAX}: nessuno creato`
			);
			return;
		}
		try {
			for (const { kind, text } of await proposeTasks(orgId, agente, list, {
				puntoId,
				obiettivoId
			}))
				await note(kind, text);
		} catch (error) {
			await note("error", `Task proposti non creati: ${error.message ?? error}`);
		}
	}

	/**
	 * La mappa corta del cervello per il prompt di un giro: gli argomenti con le
	 * note confermate e da rivedere, e le note fissate per intero. null se non
	 * c'è il cervello o non si legge: allora il giro parte senza lo strumento e
	 * con il prompt di prima (task aperti e indice dei documenti).
	 */
	async function mappaDelCervello(orgId) {
		if (!cervello?.argomenti || !cervello?.fissate) return null;
		try {
			const [elencoArgomenti, elencoFissate] = await Promise.all([
				cervello.argomenti(orgId),
				cervello.fissate(orgId)
			]);
			return {
				argomenti: elencoArgomenti.map(({ argomento, confermate, daRivedere }) => ({
					nome: argomento,
					confermate,
					daRivedere
				})),
				fissate: elencoFissate.map(({ titolo, testo }) => ({ titolo, testo }))
			};
		} catch (error) {
			console.error(`Org ${orgId}: mappa del cervello non letta (${error.message ?? error})`);
			return null;
		}
	}

	/**
	 * Le note che l'agente lascia al cervello, lette da work/cervello.json dopo
	 * un giro riuscito. Il file si toglie sempre. Gli avvisi (file illeggibile,
	 * note scartate) sono voci `error` nel diario del giro e le note create
	 * «Nel cervello N note da rivedere». Non lancia mai: una nota sbagliata non
	 * disfa il lavoro del giro.
	 */
	async function writeCervello(orgId, task, agente, runId) {
		const note = (kind, text) =>
			record({ runId, orgId, taskId: task.id, agente, at: Date.now(), kind, text });
		const file = path.join(taskDir(aiRoot, orgId, task.id), "work", CERVELLO_FILE);
		try {
			let testoFile;
			try {
				testoFile = readSmallFile(file, CERVELLO_BYTES, CERVELLO_FILE);
			} finally {
				try {
					fs.rmSync(file, { recursive: true, force: true });
				} catch (error) {
					console.error(`Task ${task.id}: ${CERVELLO_FILE} non tolto (${error.message})`);
				}
			}
			if (testoFile === null || !cervello) return;
			const { create, avvisi } = await cervello.importaDalGiro(orgId, {
				agente,
				task: { id: task.id, titolo: task.titolo },
				testoFile
			});
			for (const avviso of avvisi) await note("error", avviso);
			if (create > 0)
				await note(
					"text",
					create === 1
						? "Nel cervello 1 nota da rivedere"
						: `Nel cervello ${create} note da rivedere`
				);
		} catch (error) {
			await note("error", `Note per il cervello non scritte: ${error.message ?? error}`);
		}
	}

	// Dentro il turno delle azioni, come un task creato da Alessandro: due
	// creazioni insieme non prendono lo stesso id. L'organigramma si rilegge qui:
	// può essere cambiato durante il giro. A sé stesso e al proprio ramo; con
	// l'interruttore (e solo se decide) il task parte subito, approvato da chi
	// lo propone.
	const proposeTasks = guard(async (orgId, agente, list, origine = {}) => {
		const { puntoId = null, obiettivoId = "" } = origine;
		const agents = await repo.listAgents(orgId);
		const consentiti = aChiPuoProporre(agente, agents);
		const subito = avviaSubito(agente, agents);
		const voci = [];
		// Per le attese: i task che ci sono (e quelli che nascono da questo file),
		// e per ogni voce del file il task creato (null se scartata). Si leggono
		// solo se il file ha delle attese.
		const conAttese = list.some(
			item => item && typeof item === "object" && item.attese != null
		);
		const esistenti = conAttese ? await repo.listTasks(orgId) : [];
		const giri = conAttese ? await repo.taskRuns(orgId) : new Map();
		const taskIds = new Set(esistenti.map(t => t.id));
		const creati = [];
		for (const [i, item] of list.entries()) {
			creati.push(null);
			const scarto = text =>
				voci.push({ kind: "error", text: `Task ${i + 1} di ${NUOVI_TASK_FILE}: ${text}` });
			if (!item || typeof item !== "object" || Array.isArray(item)) {
				scarto("non valido");
				continue;
			}
			const { titolo, descrizione } = item;
			const nome = typeof item.agente === "string" ? item.agente.trim() : "";
			const target = consentiti.find(d => d.toLowerCase() === nome.toLowerCase());
			if (!nome) scarto("manca l'agente");
			else if (!target) scarto(`non puoi proporre task a ${shortText(nome, 40)}`);
			else if (
				descrizione !== undefined &&
				descrizione !== null &&
				typeof descrizione !== "string"
			)
				scarto("descrizione non valida");
			else if (
				typeof descrizione === "string" &&
				descrizione.trim().length > NUOVI_TASK_DESCRIZIONE_MAX
			)
				scarto(`la descrizione è lunga al massimo ${NUOVI_TASK_DESCRIZIONE_MAX} caratteri`);
			else {
				try {
					// Le attese si controllano una per una: quella sbagliata cade con la
					// sua voce nel diario, il task e le altre restano.
					const attese = attesePerProposta(item.attese, {
						i,
						list,
						creati,
						taskIds,
						scarto
					});
					// Con un'attesa non soddisfatta il task resta nel Backlog, anche se
					// l'agente può avviare da sé.
					const { pronto } = describeAttese(
						{ attese: cleanAttese(attese, { taskIds }) },
						{ tasks: mappaTask(esistenti, giri), now: clock() }
					);
					const parte = subito && pronto;
					// Titolo e agente con i controlli del modulo; la fase la decide
					// l'organigramma, qualunque cosa scriva l'agente.
					const task = await create(
						orgId,
						{
							titolo,
							agente: target,
							descrizione,
							attese,
							fase: parte ? "da-fare" : "backlog"
						},
						{
							propostoDa: agente,
							approvatoDa: parte ? agente : "",
							puntoId,
							obiettivoId: puntoId === null ? "" : obiettivoId
						}
					);
					creati[i] = task;
					taskIds.add(task.id);
					voci.push({
						kind: "tool",
						text: `Task proposto a ${task.agente}: «${task.titolo}»`
					});
				} catch (error) {
					if (!(error instanceof WorkflowError)) throw error;
					scarto(error.message);
				}
			}
		}
		return voci;
	});

	// Le attese di un task proposto, pronte per create: `proposta: N` (da 1,
	// una voce precedente dello stesso file) diventa il `taskId` del task
	// creato, o la condizione «dopo il task proposto «…» (non creato)» se
	// quello è stato scartato. Ognuna si valida da sola con cleanAttese (create
	// lo rifà sul risultato, che è già pulito); chi non passa si scarta con la
	// sua voce. Le buone oltre la quinta si scartano come le altre.
	function attesePerProposta(input, { i, list, creati, taskIds, scarto }) {
		if (input === undefined || input === null) return [];
		if (!Array.isArray(input)) {
			scarto("attese scartate (Attesa non valida)");
			return [];
		}
		const buone = [];
		for (const [j, voce] of input.entries()) {
			try {
				const attesa = traduciProposta(voce, { i, list, creati });
				cleanAttese([attesa], { taskIds });
				if (buone.length >= ATTESE_MAX)
					throw new WorkflowError(400, `Al più ${ATTESE_MAX} attese per task`);
				buone.push(attesa);
			} catch (error) {
				if (!(error instanceof WorkflowError)) throw error;
				scarto(`attesa ${j + 1} scartata (${error.message})`);
			}
		}
		return buone;
	}

	// `{ tipo: "task", proposta: N }` nel task creato per la voce N del file; le
	// altre attese passano come sono. Solo una voce precedente può essere aspettata.
	function traduciProposta(voce, { i, list, creati }) {
		if (!voce || typeof voce !== "object" || Array.isArray(voce) || voce.proposta === undefined)
			return voce;
		const n = voce.proposta;
		if (voce.tipo !== "task" || !Number.isInteger(n) || n < 1)
			throw new WorkflowError(400, "Attesa non valida");
		if (n > list.length) throw new WorkflowError(400, `il task ${n} non c'è nel file`);
		if (n > i) throw new WorkflowError(400, `il task ${n} non viene prima di questo`);
		const task = creati[n - 1];
		if (task) return { tipo: "task", taskId: task.id };
		const titolo = list[n - 1]?.titolo;
		return {
			tipo: "condizione",
			testo: `dopo il task proposto «${shortText(titolo ?? "", TITLE_MAX)}» (non creato)`
		};
	}

	// `folder` ({ porte }) se l'agente lavora nelle sue cartelle in scrittura.
	// `punto` ({ obiettivo, ultimo, agenti }) per il punto della situazione: un
	// giro solo, sempre con una sessione nuova.
	// `cartelle`: i percorsi delle cartelle dell'archivio, per il prompt di consegna.
	// `fornitore`: l'AI dell'agente ("claude", "codex"), per la sessione da
	// riprendere (sessioneDa) e i prompt.
	// `contestoPubblicazioni` ({ conInterruttore, prossime, collegate, delTask,
	// campagne }, contestoDelleUscite): le uscite social per il prompt, o null.
	function prepare(
		task,
		phase,
		orgId,
		developer,
		folder,
		punto = null,
		cartelle = [],
		fornitore = "claude",
		contestoPubblicazioni = null
	) {
		const dir = taskDir(aiRoot, orgId, task.id);
		if (punto) {
			// Il punto di un tentativo precedente non passa per quello nuovo.
			fs.rmSync(path.join(dir, "work", PUNTO_FILE), { recursive: true, force: true });
			return {
				prompt: puntoPrompt(task, { ...punto, agente: task.agente }),
				session: { id: randomUUID(), resume: false }
			};
		}
		// I documenti per l'archivio valgono solo per il giro che li scrive: quelli
		// di una consegna di prima non passano per questa.
		if (phase === "consegna") clearStaging(path.join(dir, "deliverables"));
		// Come salvare documenti nell'archivio: solo in consegna e solo se c'è l'archivio.
		// Per un dipendente GPT le immagini generate le copia il programma
		// (lib/fornitori/codex): il prompt lo dice.
		const salva =
			archivio && phase === "consegna"
				? {
						stagingDir: path.join(dir, "deliverables", STAGING_DIR),
						manifest: path.join(dir, "deliverables", MANIFEST_FILE),
						cartelle,
						...(fornitore === "codex" && { immagini: true })
					}
				: null;
		const ripresa = sessioneDa(task, fornitore);
		if (developer) return prepareDev(task, phase, dir, folder, salva, ripresa);
		// Le uscite social: in consegna solo con l'archivio, che le importa.
		const pubblicazioniTesto = pubblicazioniPrompt(contestoPubblicazioni, {
			consegna: phase === "consegna",
			pubblicazioniFile: path.join(dir, "deliverables", PUBBLICAZIONI_FILE),
			graficheFile: path.join(dir, "deliverables", GRAFICHE_FILE),
			stagingDir: archivio ? path.join(dir, "deliverables", STAGING_DIR) : "",
			immagini: fornitore === "codex"
		});
		if (phase === "consegna") {
			const files = task.documenti.filter(d => d.scelto).map(d => d.file);
			return {
				prompt: deliveryPrompt(
					task,
					files,
					path.join(dir, "deliverables"),
					Boolean(folder),
					salva,
					{ proposta: ripresa.nuova, pubblicazioni: pubblicazioniTesto }
				),
				session: ripresa.session
			};
		}
		fs.rmSync(path.join(dir, "work", PROPOSAL_FILE), { force: true });
		return task.sessione
			? {
					prompt: changesPrompt(task, {
						contesto: ripresa.nuova,
						pubblicazioni: pubblicazioniTesto
					}),
					session: ripresa.session
				}
			: {
					prompt: analysisPrompt(task, { pubblicazioni: pubblicazioniTesto }),
					session: { id: randomUUID(), resume: false }
				};
	}

	/**
	 * Le uscite social per il prompt di un agente (lib/prompts,
	 * pubblicazioniPrompt), lette prima del giro come le cartelle dell'archivio:
	 * le uscite del task (usciteDelTask) per tutti e, con l'interruttore
	 * Pubblicazioni, quelle dei prossimi 30 giorni, le non pubblicate delle
	 * campagne che il task collega o nomina e i nomi delle campagne. Solo
	 * letture: niente passa dalla fila delle scritture di lib/pubblicazioni.
	 */
	// Una lettura che non riesce non ferma il giro (una consegna confermata non
	// fallisce per l'elenco dei post): il contesto resta ridotto, con
	// `elencoNonLetto` se mancano le uscite dell'organizzazione, ed `errori`
	// finisce nel diario del giro.
	async function contestoDelleUscite(orgId, task, agent) {
		const conInterruttore = permessiOf(agent?.permessi).pubblicazioni;
		const contesto = {
			conInterruttore,
			prossime: [],
			collegate: [],
			delTask: [],
			campagne: [],
			elencoNonLetto: false,
			errori: []
		};
		try {
			contesto.delTask = await pubblicazioni.usciteDelTask(orgId, task);
		} catch (error) {
			contesto.errori.push(
				`Uscite del task non lette, il prompt non le ha: ${error.message ?? error}`
			);
		}
		if (!conInterruttore) return contesto;
		try {
			const [prossime, lista] = await Promise.all([
				pubblicazioni.prossime(orgId, USCITE_GIORNI),
				pubblicazioni.list(orgId)
			]);
			Object.assign(contesto, {
				prossime,
				collegate: usciteCollegate(orgId, task, lista),
				campagne: (lista.campagne ?? []).map(c => c.nome)
			});
		} catch (error) {
			contesto.elencoNonLetto = true;
			contesto.errori.push(
				`Uscite social non lette, il prompt non le ha: ${error.message ?? error}`
			);
		}
		return contesto;
	}

	/**
	 * La sessione del task da riprendere con l'agente di adesso, che usa
	 * `fornitore`. Si riprende solo con lo stesso fornitore: una sessione di un
	 * altro (il dipendente ha cambiato AI dopo l'analisi) non si riprende, se ne
	 * apre una nuova. I task di prima, senza fornitore, sono di Claude. Per
	 * Codex passa anche l'impronta del recinto: l'adattatore riprende solo con
	 * lo stesso recinto, e in consegna il recinto cambia sempre.
	 * `nuova`: il prompt deve portare con sé il task e la proposta, perché la
	 * conversazione può non essere quella dell'analisi.
	 */
	function sessioneDa(task, fornitore) {
		const della = task.sessioneFornitore || "claude";
		if (task.sessione && della !== fornitore)
			return { session: { id: randomUUID(), resume: false }, nuova: true };
		if (fornitore === "codex" && !task.sessione)
			return { session: { id: randomUUID(), resume: false }, nuova: true };
		if (fornitore === "codex")
			return {
				session: { id: task.sessione, resume: true, recinto: task.sessioneRecinto ?? "" },
				nuova: true
			};
		return { session: { id: task.sessione, resume: true }, nuova: false };
	}

	/**
	 * La sessione da salvare sul task a giro riuscito. Claude usa l'id scelto
	 * qui (--session-id); Codex sceglie lui il thread, che arriva con l'esito
	 * insieme all'impronta del recinto. Senza thread (non dovrebbe succedere)
	 * resta l'id del giro senza impronta: il giro dopo apre una sessione nuova.
	 */
	function sessioneDelGiro(fornitore, session, outcome) {
		if (fornitore !== "codex")
			return { sessione: session.id, sessioneFornitore: fornitore, sessioneRecinto: "" };
		return {
			sessione: outcome.sessionId || session.id,
			sessioneFornitore: fornitore,
			sessioneRecinto: (outcome.sessionId && outcome.sessioneRecinto) || ""
		};
	}

	// La cartella si toglie e non si rifà: l'agente la crea scrivendoci dentro.
	// Anche le pubblicazioni valgono solo per il giro che le scrive.
	function clearStaging(deliverables) {
		for (const name of [STAGING_DIR, MANIFEST_FILE, PUBBLICAZIONI_FILE, GRAFICHE_FILE])
			fs.rmSync(path.join(deliverables, name), { recursive: true, force: true });
	}

	/**
	 * A consegna riuscita i documenti del task passano nell'archivio. Avvisi ed
	 * errori diventano voci del diario del giro: la consegna è fatta e resta
	 * fatta.
	 */
	// `conInterruttore`: l'agente ha l'interruttore Pubblicazioni (permessiOf),
	// senza il suo pubblicazioni.json non entra.
	async function archiveDelivery(orgId, runId, task, agente, developer, conInterruttore = false) {
		const note = (kind, text) =>
			record({ runId, orgId, taskId: task.id, agente, at: Date.now(), kind, text });
		// I documenti della consegna per nome: le grafiche li agganciano.
		let perFile = new Map();
		try {
			const esito = await archivio.importDelivery(orgId, task, {
				agente,
				developer
			});
			const { importati, avvisi } = esito;
			if (esito.perFile instanceof Map) perFile = esito.perFile;
			for (const avviso of avvisi) await note("error", avviso);
			if (importati > 0)
				await note(
					"text",
					importati === 1 ? "Archiviato 1 documento" : `Archiviati ${importati} documenti`
				);
		} catch (error) {
			await note("error", `Documenti non archiviati: ${error.message ?? error}`);
		}
		if (pubblicazioni)
			await importPubblicazioni(orgId, task, agente, perFile, note, conInterruttore);
	}

	// Le uscite e poi le grafiche della consegna (lib/pubblicazioni-import): come
	// per i documenti, avvisi ed errori sono voci del diario, mai un fallimento.
	// Le uscite solo con l'interruttore: senza, un pubblicazioni.json lasciato
	// lì si ignora con un avviso. Le grafiche non ne hanno bisogno.
	async function importPubblicazioni(orgId, task, agente, perFile, note, conInterruttore) {
		if (conInterruttore) await importUscite(orgId, task, agente, perFile, note);
		else if (
			exists(path.join(taskDir(aiRoot, orgId, task.id), "deliverables", PUBBLICAZIONI_FILE))
		)
			await note(
				"error",
				`${PUBBLICAZIONI_FILE} ignorato: l'interruttore Pubblicazioni è spento`
			);
		try {
			const { agganciate, avvisi } = await pubblicazioni.importGrafiche(orgId, task, {
				agente,
				perFile
			});
			for (const avviso of avvisi) await note("error", avviso);
			if (agganciate > 0)
				await note(
					"text",
					agganciate === 1 ? "Agganciata 1 grafica" : `Agganciate ${agganciate} grafiche`
				);
		} catch (error) {
			await note("error", `Grafiche non agganciate: ${error.message ?? error}`);
		}
	}

	async function importUscite(orgId, task, agente, perFile, note) {
		try {
			const { create, aggiornate, avvisi } = await pubblicazioni.importUscite(orgId, task, {
				agente,
				perFile
			});
			for (const avviso of avvisi) await note("error", avviso);
			if (create > 0)
				await note("text", create === 1 ? "Creata 1 uscita" : `Create ${create} uscite`);
			if (aggiornate > 0)
				await note(
					"text",
					aggiornate === 1 ? "Aggiornata 1 uscita" : `Aggiornate ${aggiornate} uscite`
				);
		} catch (error) {
			await note("error", `Uscite non importate: ${error.message ?? error}`);
		}
	}

	function prepareDev(task, phase, dir, folder, salva, ripresa) {
		if (phase === "consegna") {
			const deliverables = path.join(dir, "deliverables");
			// Pacchetto e riassunto di un tentativo precedente non devono passare
			// per quelli nuovi se l'agente questa volta non li scrive.
			for (const name of [BUNDLE_FILE, SUMMARY_FILE])
				fs.rmSync(path.join(deliverables, name), { recursive: true, force: true });
			const riassunto = path.join(deliverables, SUMMARY_FILE);
			return {
				prompt: folder
					? folderDeliveryPrompt(task, {
							riassunto,
							porte: folder.porte,
							dallaCopia: folder.dallaCopia,
							applica: folder.applica,
							archivio: salva,
							proposta: ripresa.nuova
						})
					: devDeliveryPrompt(task, {
							bundle: path.join(deliverables, BUNDLE_FILE),
							riassunto,
							base: task.sviluppo.base,
							archivio: salva,
							proposta: ripresa.nuova
						}),
				session: ripresa.session
			};
		}
		fs.rmSync(path.join(dir, "work", PROPOSAL_FILE), { force: true });
		return task.sessione
			? {
					prompt: devChangesPrompt(task, folder, { contesto: ripresa.nuova }),
					session: ripresa.session
				}
			: { prompt: planPrompt(task, folder), session: { id: randomUUID(), resume: false } };
	}

	async function run({ orgId, id, phase, agente }, slot) {
		let runId = null;
		let costUsd = null;
		try {
			// Disattivato mentre il giro era in coda: aspetta senza errore.
			const agent = (await repo.listAgents(orgId)).find(a => a.nome === agente);
			if (stopped) return DROPPED;
			// Fermato mentre l'agente si rileggeva: non parte.
			if (halted.has(key(orgId, id))) {
				await fail(orgId, id, new Error(FERMATO_DA_TE));
				return DROPPED;
			}
			// In pausa, o disattivato, mentre il giro era in coda: aspetta.
			if (paused.has(orgId)) return HELD;
			if (agent && !agent.attivo) return HELD;
			// Un primo piano aspetta se l'agente ne ha già troppi da confermare;
			// le modifiche chieste da Alessandro (sessione già aperta) no, e il
			// punto della situazione nemmeno: non scrive un piano.
			if (phase === "analisi") {
				const { sessione, tipo } = await repo.getTask(orgId, id);
				if (
					!sessione &&
					tipo !== "punto" &&
					(await plansWaiting(orgId, agente)) >= plansWaitingMax
				)
					return PLANS;
			}
			Object.assign(slot, { since: new Date().toISOString(), started: true });

			const task = await repo.getTask(orgId, id);
			// Con le AI usabili dai suoi dipendenti: il runner ferma il giro di un
			// agente la cui AI l'organizzazione ha spento.
			const org = {
				...(await repo.getOrg(orgId)),
				fornitori: await repo.getFornitori(orgId)
			};
			// L'AI dell'agente: Claude per quelli di prima.
			const fornitore = agent?.fornitore ?? "claude";
			// Per il prompt di sistema: il runner non legge il database.
			const { missione, obiettivi } = await repo.readAzienda(orgId);
			// I task aperti, per le attese dei task che l'agente propone: i 30
			// più recenti, senza quelli in Fatto e senza questo (la fase si salva
			// dopo: qui sarebbe ancora «da-fare»; il job lo porta in taskCorrente).
			const taskAperti = (await repo.listTasks(orgId))
				.filter(t => FASI_APERTE.includes(t.fase) && t.id !== id)
				.sort((a, b) => String(b.creato).localeCompare(String(a.creato)))
				.slice(0, TASK_APERTI_MAX)
				.map(({ id: taskId, titolo, agente: nome, fase }) => ({
					id: taskId,
					titolo,
					agente: nome,
					fase
				}));
			// La mappa corta del cervello per il prompt (argomenti con i conteggi e
			// note fissate). Se non si legge, il giro parte senza lo strumento e con
			// il prompt di prima: una nota che non si legge non ferma il lavoro.
			const mappa = await mappaDelCervello(orgId);
			const agenti = (await repo.listAgents(orgId)).map(
				({ nome, ruolo, rispondeA, avviaDaSe, attivo }) => ({
					nome,
					ruolo,
					rispondeA,
					avviaDaSe,
					attivo
				})
			);
			ensureTaskDirs(aiRoot, orgId, id);
			// Il punto della situazione è un'analisi semplice anche per lo
			// sviluppatore: niente copia, niente cartelle da aprire sul ramo,
			// niente piano. Il runner gli dà le cartelle in sola lettura.
			const punto = task.tipo === "punto";
			// Lo sviluppatore lavora sulla sua copia del sito: piano, via, ramo.
			const developer = !punto && agent?.sviluppo === true;
			// La consegna segue l'analisi: un piano si consegna solo da
			// sviluppatore, dei documenti solo da agente normale. Il permesso può
			// essere cambiato in mezzo; allora né copia, né 8093, né agente.
			if (phase === "consegna" && Boolean(task.sviluppo) !== developer)
				throw new Error(
					developer
						? "Questo task non ha un piano dello sviluppatore: rifallo da capo"
						: "L'agente non ha più «Sviluppo sul sito»: il piano non si può consegnare"
				);
			// Con cartelle in scrittura niente copia: l'agente le legge e, in
			// consegna, le scrive. Devono essere sul ramo giusto già in analisi.
			const cartelle = punto ? [] : workFoldersOf(agent);
			for (const c of cartelle) openFolder(c.abs, c.ramo);
			const inCartelle = cartelle.length > 0;
			// Un piano scritto per le cartelle non si consegna dalla copia: non ha la
			// sua base. Uno scritto per la copia sì, nelle cartelle: gli stessi
			// file stanno lì, e la copia non serve più.
			if (developer && phase === "consegna" && task.sviluppo?.cartelle && !inCartelle)
				throw new Error(
					"L'agente non ha più cartelle in scrittura: il piano era per quelle, rifallo da capo"
				);
			const dallaCopia = developer && inCartelle && Boolean(task.sviluppo?.base);
			if (developer && !inCartelle) ensureClone(orgId, task);
			if (developer && inCartelle && !task.sviluppo?.cartelle) {
				task.sviluppo = { cartelle: cartelle.map(c => c.percorso) };
				removeClone(orgId, id);
			}
			const folder = inCartelle
				? {
						porte: permessiOf(agent.permessi).sitiLocali,
						dallaCopia,
						applica: cartelle.some(c => c.applica.length > 0)
					}
				: null;
			// Le proposte di task valgono solo per il giro che le scrive: quelle di
			// un giro fallito non passano al giro dopo.
			for (const nome of [NUOVI_TASK_FILE, CERVELLO_FILE])
				fs.rmSync(path.join(taskDir(aiRoot, orgId, id), "work", nome), {
					recursive: true,
					force: true
				});
			let perPunto = null;
			if (punto) {
				const obiettivo = obiettivi.find(o => o.id === task.obiettivoId);
				if (!obiettivo)
					throw new Error("L'obiettivo di questo punto non c'è più: elimina il task");
				perPunto = { obiettivo, ultimo: await repo.lastPunto(orgId, obiettivo.id), agenti };
			}
			// Le cartelle dell'archivio le vede il giro che salva documenti: la consegna.
			const cartelleArchivio =
				phase === "consegna" && !punto ? ((await archivio?.folderPaths(orgId)) ?? []) : [];
			// Le uscite social: mai nel punto della situazione, mai allo sviluppatore.
			const contestoPubblicazioni =
				pubblicazioni && !punto && !developer
					? await contestoDelleUscite(orgId, task, agent)
					: null;
			const { prompt, session } = prepare(
				task,
				phase,
				orgId,
				developer,
				folder,
				perPunto,
				cartelleArchivio,
				fornitore,
				contestoPubblicazioni
			);
			Object.assign(task, { fase: "in-lavorazione", lavoro: phase, errore: "", inCoda: "" });
			await repo.saveTask(orgId, task);

			runId = await openRun(orgId, task, phase, session);
			// Le letture delle uscite non riuscite (contestoDelleUscite), nel diario del giro.
			for (const text of contestoPubblicazioni?.errori ?? [])
				await record({
					runId,
					orgId,
					taskId: id,
					agente,
					at: Date.now(),
					kind: "error",
					text
				});
			const job = {
				org,
				agent,
				task,
				phase,
				prompt,
				session,
				runId,
				azienda: {
					missione,
					obiettivi,
					agenti,
					taskAperti,
					taskCorrente: id,
					...(mappa && { mappa })
				},
				// Il flusso lo chiede; il runner lo toglie se non ha un node per il
				// server dello strumento (e il prompt resta quello di prima).
				strumentoCervello: mappa !== null
			};
			// La pausa può arrivare mentre il giro si prepara: allora l'agente non
			// parte. Qui il controllo del flusso; il runner rifiuta comunque i giri
			// di un'organizzazione fermata da stopOrg (finché releaseOrg), anche se
			// la chiamata gli arriva dopo stopOrg.
			const work = () => {
				if (paused.has(orgId)) throw new Error(FERMATO_IN_PAUSA);
				if (halted.has(key(orgId, id))) throw new Error(FERMATO_DA_TE);
				return execute(job);
			};
			// Il punto salvato a giro riuscito: le sue proposte portano il suo id.
			let puntoId = null;
			// L'esito del giro, controllato, e il task com'è a giro riuscito.
			const settle = async outcome => {
				costUsd = outcome.costUsd ?? null;
				const replaced = ensureTaskDirs(aiRoot, orgId, id);
				if (replaced.length)
					throw new Error(
						`Cartella del task sostituita da un link: ${replaced.join(", ")}`
					);
				if (!outcome.ok) throw new Error(outcome.error ?? "Esecuzione non riuscita");
				if (punto) {
					const finished = await finishPunto(orgId, id, agente, runId);
					puntoId = finished.punto.id;
					return finished.task;
				}
				if (phase !== "consegna") {
					const sessione = sessioneDelGiro(fornitore, session, outcome);
					return developer
						? finishPlan(orgId, id, sessione)
						: finishAnalysis(orgId, id, sessione);
				}
				if (inCartelle && developer) return finishFolderDevDelivery(orgId, id);
				return developer ? finishDevDelivery(orgId, id, agente) : finishDelivery(orgId, id);
			};
			let done;
			if (inCartelle && phase === "consegna") {
				// Dal controllo che le cartelle siano pulite ai commit, un giro alla
				// volta per repository. Se il giro fallisce le modifiche restano lì.
				const tops = cartelle.map(c => openFolder(c.abs, c.ramo).top);
				done = await onFolders(tops, async () => {
					const folders = cartelle.map(c => openFolder(c.abs, c.ramo, { clean: true }));
					// I file che i comandi per applicare usano, com'erano prima del giro.
					const prima = cartelle.map(c => impronta(c.abs, protectedFiles(c.applica)));
					const finished = await settle(await work());
					finished.cartelle = folders.map((opened, i) => ({
						cartella: cartelle[i].percorso,
						ramo: cartelle[i].ramo,
						...commitFolder(opened, { nome: agente, titolo: task.titolo, id })
					}));
					// Dopo il commit i comandi per applicare, anche se l'agente li ha
					// già lanciati: quello che è nel commit è anche sul sito. Un
					// comando che non riesce non toglie il commit, lo dice il task.
					for (const [i, c] of cartelle.entries()) {
						const result = finished.cartelle[i];
						if (!c.applica.length || result.file.length === 0) continue;
						const esito = await applyFolder({
							dir: c.abs,
							comandi: c.applica,
							prima: prima[i]
						});
						// Nel task basta la coda dell'uscita.
						const esiti = esito.esiti.map(e => ({
							...e,
							uscita: e.uscita.slice(-4000)
						}));
						result.applicazione = { ...esito, esiti };
					}
					return finished;
				});
			} else {
				const outcome =
					developer && phase === "consegna"
						? await onSite(orgId, path.join(taskDir(aiRoot, orgId, id), "repo"), work)
						: await work();
				done = await settle(outcome);
			}
			// Prima di chiudere il giro: le righe sui task proposti entrano nel suo
			// diario e nei suoi passi.
			await delegate(orgId, id, agente, runId, {
				puntoId,
				obiettivoId: puntoId === null ? "" : task.obiettivoId
			});
			// Le note per il cervello, nello stesso diario.
			await writeCervello(orgId, task, agente, runId);
			// Anche l'archiviazione dei documenti scrive nel diario del giro.
			if (archivio && phase === "consegna" && !punto)
				await archiveDelivery(
					orgId,
					runId,
					done,
					agente,
					developer,
					permessiOf(agent?.permessi).pubblicazioni
				);
			const closing = runId;
			runId = null;
			await closeRun(orgId, closing, { ok: true, errore: "", costUsd });
			await repo.saveTask(orgId, done);
			if (developer && phase === "consegna") removeClone(orgId, id);
		} catch (error) {
			// L'esito del giro è quello del task: anche una proposta mancante dopo
			// un'esecuzione riuscita lo fa fallire.
			if (runId !== null) {
				await closeRun(orgId, runId, {
					ok: false,
					errore: String(error.message ?? error)
						.replace(/\s*\n\s*/g, " ")
						.trim(),
					costUsd
				});
			}
			await fail(orgId, id, error);
		}
	}

	/**
	 * Il task con `attesa` (il motivo per cui un giro in coda non parte, se il
	 * suo agente è disattivato), `costo` (la somma dei giri, null se nessuno ha
	 * un costo) e `ultimo` (l'ultima voce del diario del giro in corso).
	 */
	async function getTask(orgId, id) {
		const task = await repo.getTask(orgId, id);
		let attesa = "";
		// Anche un posto preso ma non partito: il giro sta rileggendo l'agente e,
		// se è disattivato, torna in coda.
		const waiting =
			queue.some(job => job.orgId === orgId && job.id === id) ||
			[...slots.values()].some(s => !s.started && s.orgId === orgId && s.taskId === id);
		if (waiting) {
			const agent = (await repo.listAgents(orgId)).find(a => a.nome === task.agente);
			if (agent && !agent.attivo)
				attesa = `L'agente ${agent.nome} è disattivato: il task partirà quando lo riattivi`;
			else if (paused.has(orgId)) attesa = ATTESA_PAUSA;
			else if (heldForPlans(orgId, id)) {
				const piani = await plansWaiting(orgId, task.agente);
				// Parte quando i piani in attesa scendono sotto il limite.
				const daConfermare = Math.max(1, piani - plansWaitingMax + 1);
				attesa = `${task.agente} ha già ${piani} piani che aspettano te: questo parte quando ne confermi ${daConfermare === 1 ? "uno" : daConfermare}`;
			}
		}
		const costo = await repo.taskCost(orgId, id);
		// Solo chi aspetta un altro task ha bisogno di leggere gli altri.
		const aspetta = task.attese.some(a => a.tipo === "task");
		const [tutti, giri] = aspetta
			? await Promise.all([repo.listTasks(orgId), repo.taskRuns(orgId)])
			: [[], new Map()];
		return {
			...task,
			...describeAttese(task, { tasks: mappaTask(tutti, giri), now: clock() }),
			attesa,
			costo,
			ultimo: lastStep(orgId, id)
		};
	}

	// Titolo, fase e fine dell'ultimo giro di ogni task, per le attese di chi
	// aspetta un altro task.
	function mappaTask(tasks, giri) {
		return new Map(
			tasks.map(t => {
				const fine = (giri.get(t.id) ?? []).map(giro => giro.a).filter(Number.isFinite);
				return [
					t.id,
					{
						titolo: t.titolo,
						fase: t.fase,
						fineUltimoGiro: fine.length ? Math.max(...fine) : null
					}
				];
			})
		);
	}

	/**
	 * I task dell'organizzazione per le schede della bacheca: ognuno con `passi`
	 * e `ultimo` del giro in corso (0 e vuoto se non lavora), `numeroDocumenti`
	 * e `costo` (come in getTask), `aspettaPiani` se il suo giro aspetta che
	 * Alessandro decida sui piani dell'agente, e `giri` (fase, inizio e fine di
	 * ogni giro, per il Gantt), poi `attese`, `pronto` e `prontoDa` (lib/attese).
	 * Niente letture per task: il giro in corso e la
	 * coda sono in memoria, costi e giri arrivano con una lettura ciascuno.
	 */
	async function listTasks(orgId) {
		const [tasks, costs, giri] = await Promise.all([
			repo.listTasks(orgId),
			repo.taskCosts(orgId),
			repo.taskRuns(orgId)
		]);
		const altri = mappaTask(tasks, giri);
		const now = clock();
		return tasks.map(task => {
			const run = liveRun(orgId, task.id);
			return {
				...task,
				...describeAttese(task, { tasks: altri, now }),
				passi: run?.steps ?? 0,
				ultimo: run?.last ?? "",
				numeroDocumenti: task.documenti.length,
				costo: costs.get(task.id) ?? null,
				giri: giri.get(task.id) ?? [],
				aspettaPiani: heldForPlans(orgId, task.id)
			};
		});
	}

	// Il giro del task è in coda solo perché il suo agente ha troppi piani da
	// confermare: aspetta una decisione di Alessandro, non il turno.
	function heldForPlans(orgId, id) {
		return queue.some(job => job.orgId === orgId && job.id === id && job.held && job.plans);
	}

	/** I giri del task con il loro diario. */
	async function listRuns(orgId, id) {
		await repo.getTask(orgId, id);
		return repo.listRuns(orgId, id);
	}

	/** I piani o le proposte dell'agente che aspettano una decisione di Alessandro. */
	async function plansWaiting(orgId, agente) {
		const tasks = await repo.listTasks(orgId);
		return tasks.filter(
			t => t.agente === agente && t.fase === "da-confermare" && !t.inCoda && !t.errore
		).length;
	}

	async function load(orgId, id) {
		const task = await repo.getTask(orgId, id);
		if (busy.has(key(orgId, id))) throw new WorkflowError(409, "Il task è già in lavorazione");
		return task;
	}

	function requireText(value, message) {
		if (typeof value !== "string" || !value.trim()) throw new WorkflowError(400, message);
		return value.trim();
	}

	function optionalText(value, field) {
		if (value === undefined || value === null) return "";
		if (typeof value !== "string") throw new WorkflowError(400, `${field} non valido`);
		return value.trim();
	}

	// Titolo, agente scelto e descrizione in markdown, come li manda il modulo.
	// L'agente va scelto per nome: un @ nella descrizione è solo testo.
	async function taskFields(orgId, fields) {
		if (!fields || typeof fields !== "object" || Array.isArray(fields))
			throw new WorkflowError(400, "Scrivi il titolo");
		const titolo = requireText(fields.titolo, "Scrivi il titolo").replace(/\s+/g, " ");
		if (titolo.length > TITLE_MAX)
			throw new WorkflowError(400, `Il titolo è lungo al massimo ${TITLE_MAX} caratteri`);
		const descrizione = optionalText(fields.descrizione, "Descrizione");
		const nome = optionalText(fields.agente, "Agente");
		let agente = "";
		if (nome) {
			const agents = await repo.listAgents(orgId);
			const agent = agents.find(a => a.nome.toLowerCase() === nome.toLowerCase());
			if (!agent) throw new WorkflowError(400, `L'agente ${nome} non esiste`);
			if (!agent.attivo) throw new WorkflowError(400, `L'agente ${agent.nome} è disattivato`);
			agente = agent.nome;
		}
		return { titolo, richiesta: descrizione, agente, avviso: "" };
	}

	// Dove nasce un task: nel Backlog (non parte finché Alessandro non lo
	// sposta) o in Da fare. Senza indicazione Da fare, come prima del Backlog.
	function startPhase(fase) {
		if (fase === undefined || fase === null || fase === "") return "da-fare";
		if (fase === "backlog" || fase === "da-fare") return fase;
		throw new WorkflowError(400, "Fase non valida");
	}

	// Le attese che arrivano da una persona, validate (lib/attese). I task che
	// si possono aspettare sono quelli dell'organizzazione e quelli già nelle
	// attese del task: uno eliminato nel frattempo resta visibile, e chi lo
	// rimanda uguale non riceve un errore. `esistenti` e `selfId` solo per un
	// task che c'è già.
	async function attesePulite(orgId, input, { selfId, esistenti = [] } = {}) {
		if (input === undefined || input === null) return [];
		const taskIds = new Set((await repo.listTasks(orgId)).map(t => t.id));
		for (const attesa of esistenti) if (attesa.taskId) taskIds.add(attesa.taskId);
		return cleanAttese(input, { selfId, existing: esistenti, taskIds });
	}

	// A aspetta B e B aspetta A: errore con i titoli, se `attese` di `task` chiude
	// un giro con un altro task.
	async function rifiutaGiro(orgId, task, attese) {
		const tutti = await repo.listTasks(orgId);
		const attesePer = new Map(tutti.map(t => [t.id, t.attese]));
		if (!hasCycle(task.id, attese, attesePer)) return;
		const altro = tutti.find(
			t =>
				attese.some(a => a.tipo === "task" && a.taskId === t.id) &&
				t.attese.some(a => a.tipo === "task" && a.taskId === task.id)
		);
		throw new WorkflowError(
			400,
			`Le attese formano un giro: «${task.titolo}» aspetta «${altro.titolo}» e «${altro.titolo}» aspetta «${task.titolo}»`
		);
	}

	// `propostoDa` e `creatoDa` non vengono dal modulo del task: li passano i
	// task proposti da un agente e il servizio (il nome dell'utente della
	// richiesta). Un task proposto ha l'agente anche come
	// autore (`creatoDa`, quello che mostra la bacheca); senza autore vale il
	// predefinito di lib/repo. `approvatoDa`: chi ha già approvato il task che
	// nasce in Da fare (l'agente che decide, con l'interruttore). `puntoId` e
	// `obiettivoId`: il punto della situazione da cui nasce e il suo obiettivo
	// (il tipo resta vuoto: non è un punto aperto).
	async function create(
		orgId,
		fields,
		{ propostoDa = "", creatoDa = "", approvatoDa = "", puntoId = null, obiettivoId = "" } = {}
	) {
		await repo.getOrg(orgId);
		const fase = startPhase(fields?.fase);
		const value = await taskFields(orgId, fields);
		// Un task che nasce non può chiudere un giro: nessuno lo aspetta ancora.
		const attese = await attesePulite(orgId, fields?.attese);
		const starts = fase === "da-fare" && Boolean(value.agente);
		const task = await repo.createTask(orgId, {
			...value,
			attese,
			fase,
			inCoda: starts ? "analisi" : "",
			creatoDa: propostoDa || creatoDa || undefined,
			propostoDa,
			approvatoDa,
			puntoId,
			obiettivoId
		});
		// L'id di un task eliminato torna libero (stesso titolo, stesso giorno):
		// chi lo aspettava non deve ritrovarsi ad aspettare il nuovo. Qui, nel turno
		// delle azioni, con l'id appena assegnato; dopo, nessuna attesa punta più
		// a un task che non c'è, quindi non nasce nemmeno un giro diretto.
		await sciogliAtteseOrfane(orgId, task.id);
		if (starts) enqueue(orgId, task, "analisi");
		return getTask(orgId, task.id);
	}

	// Le attese degli altri task su `id`, appena riusato da un task nuovo, sono
	// rimaste da quando quel task era stato eliminato: diventano condizioni a
	// parole. L'`id` dell'attesa e la `fatta` restano; il titolo del task
	// eliminato non si sa più, nel testo c'è il suo id.
	async function sciogliAtteseOrfane(orgId, id) {
		for (const altro of await repo.listTasks(orgId)) {
			if (altro.id === id) continue;
			let cambiato = false;
			const attese = altro.attese.map(attesa => {
				if (attesa.tipo !== "task" || attesa.taskId !== id) return attesa;
				cambiato = true;
				return {
					id: attesa.id,
					tipo: "condizione",
					testo: shortText(`dopo «${id}» (task eliminato)`, TESTO_MAX),
					fatta: attesa.fatta ?? null
				};
			});
			if (!cambiato) continue;
			altro.attese = attese;
			await repo.saveTask(orgId, altro);
		}
	}

	/**
	 * Il punto della situazione dell'obiettivo `obiettivoId`: un task di tipo
	 * «punto» per il suo responsabile, in Da fare e subito in coda. Non ne
	 * nasce un secondo finché il primo non è in Fatto (o eliminato). `creatoDa`:
	 * il programma (la cadenza) o chi ha premuto il pulsante; `urgent` passa
	 * davanti ai primi piani, come le decisioni di una persona.
	 */
	async function startPunto(orgId, obiettivoId, { creatoDa = "Programma", urgent = false } = {}) {
		const { obiettivi } = await repo.readAzienda(orgId);
		const obiettivo = obiettivi.find(o => o.id === obiettivoId);
		if (!obiettivo) throw new WorkflowError(404, "Obiettivo non trovato");
		if (obiettivo.stato !== "attivo") throw new WorkflowError(400, "L'obiettivo non è attivo");
		const aperto = (await repo.listTasks(orgId)).some(
			t => t.tipo === "punto" && t.obiettivoId === obiettivoId && t.fase !== "fatto"
		);
		if (aperto) throw new WorkflowError(409, "C'è già un punto aperto per questo obiettivo");
		const nome = String(obiettivo.responsabile ?? "")
			.trim()
			.toLowerCase();
		const agent = nome
			? (await repo.listAgents(orgId)).find(a => a.nome.toLowerCase() === nome)
			: null;
		if (!agent) throw new WorkflowError(400, "L'obiettivo non ha un responsabile");
		if (!agent.attivo) throw new WorkflowError(400, `${agent.nome} è disattivato`);
		if (senzaPlugin(agent)) throw new WorkflowError(400, `${agent.nome} non ha plugin`);
		const task = await repo.createTask(orgId, {
			titolo: shortText(`Punto: ${obiettivo.titolo}`, TITLE_MAX),
			agente: agent.nome,
			richiesta: "",
			fase: "da-fare",
			inCoda: "analisi",
			tipo: "punto",
			obiettivoId,
			creatoDa
		});
		// Prima della coda: la cadenza vede il tentativo anche se il giro parte subito.
		// Se non si scrive, il task è già nato: va in coda lo stesso (il punto aperto
		// ferma comunque la cadenza), invece di restare aperto senza giro.
		try {
			await segnaTentativo(orgId, obiettivoId, new Date().toISOString());
		} catch (error) {
			console.error(
				`Obiettivo ${obiettivoId}: ultimo tentativo non scritto (${error?.message ?? error})`
			);
		}
		enqueue(orgId, task, "analisi", false, urgent);
		return getTask(orgId, task.id);
	}

	/**
	 * La cadenza: all'istante `now`, un punto per ogni obiettivo che lo deve
	 * fare (lib/cadenza), creato dal Programma. Niente se l'azienda è in pausa.
	 * Nel turno delle azioni: due controlli insieme non creano due punti.
	 * Restituisce gli id dei task creati.
	 */
	async function checkPunti(orgId, now = Date.now()) {
		const { obiettivi, pausa } = await repo.readAzienda(orgId);
		if (pausa || paused.has(orgId)) return [];
		const tasks = await repo.listTasks(orgId);
		const agents = await repo.listAgents(orgId);
		const created = [];
		for (const obiettivo of obiettivi) {
			const aperto = tasks.some(
				t => t.tipo === "punto" && t.obiettivoId === obiettivo.id && t.fase !== "fatto"
			);
			const nome = String(obiettivo.responsabile ?? "")
				.trim()
				.toLowerCase();
			const agent = agents.find(a => a.nome.toLowerCase() === nome);
			const agenteOk = Boolean(agent?.attivo) && !senzaPlugin(agent);
			if (!puntoDovuto({ obiettivo, aperto, agenteOk, now })) continue;
			const task = await startPunto(orgId, obiettivo.id, { creatoDa: "Programma" });
			created.push(task.id);
		}
		return created;
	}

	async function updateRequest(orgId, id, fields) {
		const task = await load(orgId, id);
		const backlog = task.fase === "backlog";
		if (!backlog && (task.fase !== "da-fare" || task.agente))
			throw new WorkflowError(409, "Questo task non si può più modificare");
		// Senza `attese` nella richiesta le attese restano com'erano.
		const cambia = fields?.attese !== undefined;
		if (cambia && !backlog) throw new WorkflowError(409, ATTESE_SOLO_BACKLOG);
		// Solo le attese (il riquadro del dettaglio): titolo, agente, descrizione
		// e avviso restano come sono, anche con l'agente disattivato nel frattempo.
		const soloAttese =
			cambia &&
			fields.titolo === undefined &&
			fields.agente === undefined &&
			fields.descrizione === undefined;
		const value = soloAttese ? {} : await taskFields(orgId, fields);
		let attese;
		if (cambia) {
			attese = await attesePulite(orgId, fields.attese, {
				selfId: id,
				esistenti: task.attese
			});
			await rifiutaGiro(orgId, task, attese);
		}
		Object.assign(task, value);
		if (cambia) task.attese = attese;
		if (task.agente && !backlog) await saveAndQueue(orgId, task, "analisi");
		else await repo.saveTask(orgId, task);
		return getTask(orgId, id);
	}

	/**
	 * Fra Backlog e Da fare, nei due sensi. In Da fare con un agente il piano
	 * entra in coda; tornando nel Backlog esce dalla coda, se non è già partito.
	 * Chi lo sposta in Da fare (`da`) l'ha approvato: il prompt di un task
	 * proposto da un agente lo dice.
	 */
	async function move(orgId, id, fase, { da = "" } = {}) {
		if (fase !== "backlog" && fase !== "da-fare")
			throw new WorkflowError(400, "Si sposta solo fra Backlog e Da fare");
		const task = await repo.getTask(orgId, id);
		if (fase === "da-fare") {
			if (task.fase !== "backlog") throw new WorkflowError(409, "Il task non è nel Backlog");
			task.fase = "da-fare";
			task.approvatoDa = da;
			if (task.agente) await saveAndQueue(orgId, task, "analisi");
			else await repo.saveTask(orgId, task);
			return getTask(orgId, id);
		}
		if (task.fase !== "da-fare")
			throw new WorkflowError(409, "Nel Backlog torna solo un task da fare");
		const at = queue.findIndex(job => job.orgId === orgId && job.id === id);
		const started = [...slots.values()].some(s => s.orgId === orgId && s.taskId === id);
		if (started) throw new WorkflowError(409, "Il task è già in lavorazione");
		if (at >= 0) queue.splice(at, 1);
		busy.delete(key(orgId, id));
		Object.assign(task, { fase: "backlog", inCoda: "", errore: "" });
		await repo.saveTask(orgId, task);
		pump();
		return getTask(orgId, id);
	}

	/**
	 * «È pronto»: la persona (`da`) segna un'attesa del task, una condizione o
	 * un task che non arriverà in Fatto (eliminato, fermo in errore). Solo in
	 * Backlog, come tutte le attese; una data non si segna, si toglie. Un'attesa
	 * già segnata, o già soddisfatta, resta com'è.
	 */
	async function segnaPronta(orgId, id, attesaId, { da = "" } = {}) {
		const task = await load(orgId, id);
		if (task.fase !== "backlog") throw new WorkflowError(409, ATTESE_SOLO_BACKLOG);
		const attesa = task.attese.find(a => a.id === attesaId);
		if (!attesa) throw new WorkflowError(404, "Attesa non trovata");
		if (attesa.tipo === "data") throw new WorkflowError(400, "Una data non si segna: toglila");
		const visto = await getTask(orgId, id);
		if (visto.attese.find(a => a.id === attesaId).soddisfatta) return visto;
		attesa.fatta = { da, il: clock() };
		await repo.saveTask(orgId, task);
		return getTask(orgId, id);
	}

	/**
	 * «Ferma» su un task che lavora: se è in coda ne esce, se il giro è partito
	 * il runner lo chiude. Il task resta in lavorazione con l'errore
	 * FERMATO_DA_TE: da lì Riprova o Elimina.
	 */
	async function halt(orgId, id) {
		await repo.getTask(orgId, id);
		const at = queue.findIndex(job => job.orgId === orgId && job.id === id);
		if (at >= 0) {
			queue.splice(at, 1);
			busy.delete(key(orgId, id));
			await fail(orgId, id, new Error(FERMATO_DA_TE));
			pump();
			return getTask(orgId, id);
		}
		const slot = [...slots.values()].find(s => s.orgId === orgId && s.taskId === id);
		if (!slot) throw new WorkflowError(409, "Il task non sta lavorando");
		halted.add(key(orgId, id));
		if (slot.started) await stopTask(orgId, id);
		return getTask(orgId, id);
	}

	/**
	 * Elimina un task. Se è in coda ne esce; se un giro lo sta lavorando prima
	 * lo ferma e aspetta che sia chiuso, così l'esito del giro non lo riscrive.
	 */
	async function remove(orgId, id) {
		await repo.getTask(orgId, id);
		const slot = [...slots.values()].find(s => s.orgId === orgId && s.taskId === id);
		if (slot) {
			halted.add(key(orgId, id));
			if (slot.started) await stopTask(orgId, id);
			const end = Date.now() + haltWait;
			while ([...slots.values()].includes(slot)) {
				if (Date.now() > end)
					throw new WorkflowError(
						409,
						"Il task si sta ancora fermando: riprova fra poco"
					);
				await new Promise(resolve => setTimeout(resolve, 20));
			}
		}
		const at = queue.findIndex(job => job.orgId === orgId && job.id === id);
		if (at >= 0) queue.splice(at, 1);
		busy.delete(key(orgId, id));
		await repo.removeTask(orgId, id);
		pump();
		return { id };
	}

	async function confirm(orgId, id, files) {
		const task = await load(orgId, id);
		if (task.fase !== "da-confermare")
			throw new WorkflowError(409, "Questo task non è da confermare");
		const proposed = task.documenti.map(d => d.file);
		if (!Array.isArray(files)) throw new WorkflowError(400, "Scegli almeno un documento");
		// Il piano dello sviluppatore non ha documenti: il via è una conferma
		// vuota, se l'agente ha ancora «Sviluppo sul sito».
		if (files.length === 0) {
			const agent = task.sviluppo
				? (await repo.listAgents(orgId)).find(a => a.nome === task.agente)
				: null;
			if (agent?.sviluppo !== true)
				throw new WorkflowError(400, "Scegli almeno un documento");
		}
		if (!files.every(file => proposed.includes(file)))
			throw new WorkflowError(400, "Documento non proposto");
		task.documenti = task.documenti.map(d => ({ ...d, scelto: files.includes(d.file) }));
		await saveAndQueue(orgId, task, "consegna", true);
		// Un piano in meno da confermare: un primo piano in attesa può partire.
		resume(orgId, task.agente);
		return getTask(orgId, id);
	}

	// `da` chiede le modifiche: il prompt dice il suo nome.
	async function requestChanges(orgId, id, note, { da = "" } = {}) {
		const task = await load(orgId, id);
		if (task.fase !== "da-confermare")
			throw new WorkflowError(409, "Questo task non è da confermare");
		task.note = requireText(note, "Scrivi le modifiche da fare");
		task.modificheDa = da;
		await saveAndQueue(orgId, task, "analisi", true);
		return getTask(orgId, id);
	}

	async function retry(orgId, id) {
		const task = await load(orgId, id);
		if (!task.errore) throw new WorkflowError(409, "Non c'è nulla da riprovare");
		task.errore = "";
		await saveAndQueue(orgId, task, task.lavoro || "analisi", true);
		return getTask(orgId, id);
	}

	/**
	 * Ferma l'azienda: la pausa si salva, i giri in coda dell'organizzazione
	 * aspettano senza errore e quelli in corso si interrompono (il runner li
	 * chiude con FERMATO_IN_PAUSA). Torna quando i processi sono chiusi; il
	 * resto del giro (diario, task in errore, spegnimento della 8093) segue.
	 */
	async function pause(orgId) {
		await repo.setPausa(orgId, true);
		paused.add(orgId);
		for (const job of queue) if (job.orgId === orgId) job.held = true;
		await stopOrg(orgId);
		return { pausa: true };
	}

	/**
	 * Riprende l'azienda: la coda riparte. Con `rilancia` anche i task fermati
	 * dalla pausa tornano in coda, davanti ai piani nuovi, come con Riprova.
	 */
	async function unpause(orgId, { rilancia = false } = {}) {
		// Prima il runner: se non libera l'organizzazione, la pausa resta tutta
		// (salvata e in memoria) invece di una coda che riparte e giri rifiutati.
		await releaseOrg(orgId);
		await repo.setPausa(orgId, false);
		paused.delete(orgId);
		try {
			if (rilancia) {
				for (const task of await repo.listTasks(orgId)) {
					if (task.errore !== FERMATO_IN_PAUSA || busy.has(key(orgId, task.id))) continue;
					task.errore = "";
					await saveAndQueue(orgId, task, task.lavoro || "analisi", true);
				}
			}
		} finally {
			// Anche se una scrittura salta a metà la pausa è già tolta: la coda
			// non deve restare trattenuta (i rilanciati sono già in coda, prima).
			unhold(job => job.orgId === orgId);
		}
		return { pausa: false };
	}

	/**
	 * Vero quando nessun giro dell'organizzazione ha più un posto (il suo esito
	 * è già scritto), falso se dopo `ms` ce n'è ancora uno. Fuori dal turno
	 * delle azioni: la fine di un giro può aspettarlo (i task proposti).
	 */
	function orgIdle(orgId, ms) {
		if (!orgBusy(orgId)) return Promise.resolve(true);
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				orgWaiters = orgWaiters.filter(waiter => waiter !== entry);
				resolve(false);
			}, ms);
			const entry = {
				orgId,
				resolve: value => {
					clearTimeout(timer);
					resolve(value);
				}
			};
			orgWaiters.push(entry);
		});
	}

	/**
	 * L'organizzazione è nel cestino: i suoi giri in coda se ne vanno e la
	 * pausa in memoria si toglie, così un'organizzazione nuova con lo stesso id
	 * parte libera.
	 */
	async function forgetOrg(orgId) {
		for (let i = queue.length - 1; i >= 0; i--)
			if (queue[i].orgId === orgId) queue.splice(i, 1);
		const prefix = key(orgId, "");
		for (const set of [busy, halted])
			for (const item of [...set]) if (item.startsWith(prefix)) set.delete(item);
		paused.delete(orgId);
		pump();
	}

	// I giri scritti in coda e mai partiti (una conferma, «Chiedi modifiche»,
	// Riprova, un task taggato) tornano in coda con la loro fase: ripartono se
	// l'agente è attivo, aspettano senza errore se è disattivato. Un giro già
	// partito (inCoda vuoto, in lavorazione) è stato interrotto e lo dice. In
	// un'azienda in pausa i giri in coda aspettano ancora.
	async function recover() {
		// Si chiama solo alla partenza: nessun giro di questo processo è aperto.
		// Una consegna interrotta può aver lasciato accesa la 8093; se non si
		// spegne (o non finisce in tempo) lo si scrive, e i task si riprendono
		// lo stesso.
		await stopSite("alla partenza");
		await repo.closeOpenRuns();
		// Un'organizzazione senza la sua cartella si salta con un avviso.
		await repo.eachOrg(async orgId => {
			if (await repo.isPaused(orgId)) paused.add(orgId);
			const agents = await repo.listAgents(orgId);
			for (const task of await repo.listTasks(orgId)) {
				const agent = agents.find(a => a.nome === task.agente);
				if (task.inCoda && !task.errore && agent) {
					// Una consegna o delle modifiche in coda vengono da una sua decisione.
					const urgent = task.inCoda === "consegna" || Boolean(task.sessione);
					enqueue(orgId, task, task.inCoda, !agent.attivo, urgent);
					continue;
				}
				const queued = task.inCoda;
				task.inCoda = "";
				if (task.errore) {
					if (queued) await repo.saveTask(orgId, task);
					continue;
				}
				if (task.fase === "in-lavorazione") {
					task.errore = "Interrotto: il programma è stato spento durante il lavoro";
				} else if (task.fase === "da-fare" && task.agente) {
					task.errore = "Attesa interrotta: il programma è stato spento";
				} else if (!queued) {
					continue;
				}
				await repo.saveTask(orgId, task);
			}
		}, "Ripresa dei task alla partenza");
	}

	function stop() {
		stopped = true;
		queue.length = 0;
	}

	// Non contano i giri in attesa di un agente disattivato: possono aspettare
	// per sempre, e chi chiama idle() (i test, la chiusura del database con
	// waitBeforeClose) resterebbe appeso. Dopo stop() la coda è comunque vuota.
	function idle() {
		if (settled()) return Promise.resolve();
		return new Promise(resolve => waiters.push(resolve));
	}

	// Un posto preso ma non ancora partito (controllo dell'agente in corso) è
	// ancora in coda: il task nel database è com'era.
	function queueState() {
		const all = [...slots.values()];
		return {
			running: all
				.filter(slot => slot.started)
				.map(({ orgId, agente, taskId, phase, since }) => ({
					orgId,
					agente,
					taskId,
					phase,
					since
				})),
			queued: [
				...all
					.filter(slot => !slot.started)
					.map(({ orgId, agente, taskId }) => ({ orgId, agente, taskId })),
				// `piani`: fermo finché Alessandro non decide su un piano.
				...queue.map(({ orgId, agente, id, held, plans }) =>
					held && plans
						? { orgId, agente, taskId: id, piani: true }
						: { orgId, agente, taskId: id }
				)
			]
		};
	}

	return {
		create: guard(create),
		startPunto: guard(startPunto),
		checkPunti: guard(checkPunti),
		updateRequest: guard(updateRequest),
		move: guard(move),
		segnaPronta: guard(segnaPronta),
		halt: guard(halt),
		remove: guard(remove),
		confirm: guard(confirm),
		requestChanges: guard(requestChanges),
		retry: guard(retry),
		pause: guard(pause),
		unpause: guard(unpause),
		forgetOrg: guard(forgetOrg),
		recover: guard(recover),
		orgIdle,
		delegate,
		getTask,
		listTasks,
		listRuns,
		record,
		resume,
		stop,
		idle,
		queueState
	};
}

module.exports = { createWorkflow, WorkflowError, MAX_PARALLEL };
