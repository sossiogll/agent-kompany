import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useOutletContext } from "react-router";

// Tutto ciò che arriva dai task è scritto dall'agente, che legge pagine web non
// fidate: le pagine lo mostrano solo come testo di React, mai come HTML.

export type Fase = "backlog" | "da-fare" | "in-lavorazione" | "da-confermare" | "fatto";

export const COLUMNS: [Fase, string][] = [
	["backlog", "Backlog"],
	["da-fare", "Da fare"],
	["in-lavorazione", "In lavorazione"],
	["da-confermare", "Da confermare"],
	["fatto", "Fatto"]
];

export const phaseLabel = (fase: Fase) => COLUMNS.find(([f]) => f === fase)?.[1] ?? fase;

/**
 * Dove può andare un task con un clic o trascinandolo: fra Backlog e Da fare,
 * nei due sensi. Le altre colonne le muovono gli agenti.
 */
export const moveTarget = (task: Pick<Task, "fase">): Fase | null =>
	task.fase === "backlog" ? "da-fare" : task.fase === "da-fare" ? "backlog" : null;

export const MOVE_LABELS: Partial<Record<Fase, string>> = {
	"da-fare": "Sposta in Da fare",
	backlog: "Rimetti nel Backlog"
};

/**
 * Aspetta una decisione di Alessandro: da confermare, senza un giro già in
 * coda (confermato o con modifiche chieste) e senza errore.
 */
export const awaitsYou = (task: Pick<Task, "fase" | "inCoda" | "errore">) =>
	task.fase === "da-confermare" && !task.inCoda && !task.errore;

export interface Org {
	id: string;
	name: string;
}

/**
 * Che cosa leggono gli agenti di un'organizzazione. Le credenziali sono
 * percorsi. Il plugin non c'è: è di ogni agente.
 */
export interface Permissions {
	read: string[];
	domains: string[];
	credentials: string[];
}

export interface OrgDetail extends Org, Permissions {}

/** La risposta di `…/permissions/diff`: niente si salva finché non si conferma. */
export interface PermissionsDiff {
	aggiunti: Permissions;
	tolti: Permissions;
	errors?: string[];
}

export interface Plugin {
	id: string;
	skills: string[];
}

/** Il guscio dell'app passa alle pagine come ricaricare le organizzazioni. */
export interface LayoutContext {
	reloadOrgs: () => Promise<void>;
}

export const useReloadOrgs = () => useOutletContext<LayoutContext>().reloadOrgs;

/** Il lavoro di un agente sviluppatore su un task: i campi arrivano man mano. */
export interface DevInfo {
	// Il commit (SHA) del ramo «website» da cui parte la copia; con la
	// cartella di lavoro, quello prima del commit del programma.
	base?: string;
	// Il ramo consegnato, «agenti/<nome>/<id-task>»; con la cartella di lavoro
	// il suo ramo, dove il programma ha fatto il commit.
	ramo?: string;
	// La cartella in scrittura, relativa al repository, dove il programma ha
	// fatto il commit.
	cartella?: string;
	// Lo sviluppatore che lavora nelle sue cartelle: quali erano al piano.
	cartelle?: string[];
	commits?: { sha: string; titolo: string }[];
	file?: { path: string; aggiunte: number; tolte: number }[];
	avvisi?: string[];
	riassunto?: string;
	// Con i comandi per applicare della cartella: come sono andati dopo il commit.
	applicazione?: FolderApply;
}

/** Un giro di un task: fase, inizio e fine in millisecondi (fine e esito null finché gira). */
export interface Giro {
	fase: string;
	da: number;
	a: number | null;
	ok: boolean | null;
}

export interface Task {
	id: string;
	titolo: string;
	agente: string;
	fase: Fase;
	errore: string;
	avviso: string;
	attesa?: string;
	creato: string;
	// Chi ha creato il task: «Alessandro», o il nome dell'agente che lo ha proposto.
	creatoDa: string;
	// L'agente che ha proposto il task, "" se l'ha creato una persona. Lo scrive
	// solo la strada delle proposte (nuovi-task.json): un agente chiamato come
	// Alessandro non lo cambia.
	propostoDa: string;
	// «punto» per i task nati da un punto della situazione, altrimenti vuoto.
	tipo: "" | "punto";
	// L'obiettivo del punto (anche per i task proposti durante un punto) e il
	// punto da cui nasce un task proposto.
	obiettivoId: string;
	puntoId: number | null;
	// Solo per i task di un agente sviluppatore.
	sviluppo: DevInfo | null;
	// I commit del programma nelle cartelle in scrittura dell'agente, uno per cartella.
	cartelle?: DevInfo[];
	richiesta: string;
	trovato: string;
	documenti: { file: string; titolo: string; scelto: boolean }[];
	note: string;
	consegnati: string[];
	// Già passato per l'archivio dei documenti: i suoi documenti si leggono da
	// lì, mai da `consegnati` (un documento eliminato non deve tornare).
	archiviato?: boolean;
	// I .md confermati che l'archivio non ha importato: restano in deliverables/
	// e si leggono da lì, come «Non archiviati».
	consegnatiFuori?: string[];
	costo?: number | null;
	ultimo?: string;
	// Solo nella lista: la fase del giro («analisi», «consegna»), i passi del
	// giro in corso (0 se non lavora) e quanti documenti ha proposto.
	lavoro?: string;
	passi?: number;
	numeroDocumenti?: number;
	// La fase del giro che aspetta il suo turno, vuoto se nessuno.
	inCoda?: string;
	// Solo nella lista: il giro è fermo finché non decidi sui piani dell'agente.
	aspettaPiani?: boolean;
	// Solo nella lista: i giri del task, in ordine (l'ultimo giro nell'Elenco e nel Calendario).
	giri?: Giro[];
	// Ciò che deve succedere prima di partire (da non confondere con `attesa`,
	// il motivo per cui un giro in coda non parte). `pronto`: tutte soddisfatte,
	// vero anche senza attese; `prontoDa`: da quando, null senza attese o se
	// una manca (0: pronto da sempre).
	attese: AttesaVista[];
	pronto: boolean;
	prontoDa: number | null;
}

export type TipoAttesa = "data" | "task" | "condizione";

/**
 * Un'attesa come la manda una persona: una data «AAAA-MM-GG», un altro task o
 * una condizione a parole. Senza `id` è nuova: `id` e `fatta` li mette il
 * server; rimandata con il suo `id` e uguale tiene la sua «È pronto».
 */
export interface Attesa {
	id?: string;
	tipo: TipoAttesa;
	data?: string;
	taskId?: string;
	testo?: string;
}

/** Un'attesa come la legge la bacheca: con lo stato e, per un task, titolo e fase. */
export interface AttesaVista extends Attesa {
	id: string;
	// Chi l'ha segnata con «È pronto» e quando (millisecondi).
	fatta: { da: string; il: number } | null;
	soddisfatta: boolean;
	titolo?: string;
	fase?: Fase;
	eliminato?: true;
}

/** Le attese del task che mancano ancora. */
export const pendingAttese = (task: Pick<Task, "attese">) =>
	(task.attese ?? []).filter(attesa => !attesa.soddisfatta);

/**
 * Pronto da avviare: nel Backlog, con attese e tutte soddisfatte. Solo per la
 * seconda riga della striscia «Aspetta te»: `awaitsYou` resta com'è.
 */
export const readyToStart = (task: Pick<Task, "fase" | "prontoDa">) =>
	task.fase === "backlog" && task.prontoDa !== null && task.prontoDa !== undefined;

/** Un'attesa da rimandare al server: senza lo stato, che si calcola a ogni lettura. */
export const attesaInput = ({ id, tipo, data, taskId, testo }: Attesa): Attesa => ({
	id,
	tipo,
	data,
	taskId,
	testo
});

// Il giorno a Roma, come «2026-11-17»: le attese con una data scattano alla
// mezzanotte di Roma, qualunque sia il fuso del Mac.
const ROME_DAY = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
});

export function romeDay(time: number): string {
	const parts = Object.fromEntries(
		ROME_DAY.formatToParts(new Date(time)).map(part => [part.type, part.value])
	);
	return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * La prossima mezzanotte di Roma, in millisecondi. Il cambio d'ora è alle 2 di
 * notte: la mezzanotte è sempre a UTC+1 o UTC+2 (come app/lib/attese.js).
 */
export function nextRomeMidnight(now: number): number {
	const [y, m, d] = romeDay(now).split("-").map(Number);
	const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
	const utc = Date.UTC(y, m - 1, d + 1);
	for (const offset of [2 * 3_600_000, 3_600_000]) {
		const candidate = utc - offset;
		if (romeDay(candidate) === tomorrow && romeDay(candidate - 1) !== tomorrow) return candidate;
	}
	// Non succede: per prudenza fra un'ora.
	return now + 3_600_000;
}

/**
 * Rilegge quando in Roma è cambiato il giorno: alla mezzanotte (timer) e, se il
 * Mac era in stop e il timer è scattato tardi o mai, appena la finestra torna
 * visibile o riprende il fuoco. `load` è la ricarica della pagina; il giorno
 * dell'ultima lettura si tiene qui, quindi una ricarica già fatta non si ripete.
 */
export function useReloadOnNewDay(load: () => unknown) {
	useEffect(() => {
		let timer = 0;
		let day = romeDay(Date.now());
		const reload = () => {
			day = romeDay(Date.now());
			load();
		};
		const schedule = () => {
			const wait = nextRomeMidnight(Date.now()) - Date.now() + 2000;
			timer = window.setTimeout(() => {
				if (romeDay(Date.now()) !== day) reload();
				schedule();
			}, wait);
		};
		const check = () => {
			if (document.visibilityState === "hidden") return;
			if (romeDay(Date.now()) !== day) {
				reload();
				// Il timer in attesa è quello di prima dello stop: si rifà.
				window.clearTimeout(timer);
				schedule();
			}
		};
		schedule();
		document.addEventListener("visibilitychange", check);
		window.addEventListener("focus", check);
		return () => {
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("focus", check);
		};
	}, [load]);
}

/**
 * Rilegge ogni `ms` finché la pagina è visibile: per ciò che cambia con
 * l'orologio senza nessun evento (un'uscita delle 10:30 alle 10:31 è in
 * ritardo). Con la finestra nascosta si ferma; quando torna visibile rilegge
 * subito e riparte. `load` è la ricarica della pagina.
 */
export function useRefreshEvery(load: () => unknown, ms = 60_000) {
	useEffect(() => {
		let timer = 0;
		const start = () => {
			window.clearInterval(timer);
			timer = window.setInterval(load, ms);
		};
		const onVisibility = () => {
			if (document.visibilityState === "hidden") window.clearInterval(timer);
			else {
				load();
				start();
			}
		};
		if (document.visibilityState !== "hidden") start();
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [load, ms]);
}

export type AgentState =
	| "al-lavoro"
	| "in-coda"
	| "aspetta-te"
	| "libero"
	| "disattivato"
	| "in-pausa";

export const STATE_LABELS: Record<AgentState, string> = {
	"al-lavoro": "Al lavoro",
	"in-coda": "In coda",
	"aspetta-te": "Aspetta te",
	libero: "Libero",
	disattivato: "Disattivato",
	"in-pausa": "In pausa"
};

/** Che cosa può fare un agente oltre a leggere il repo (spec §4). */
export interface AgentPermissions {
	ricerca: boolean;
	letturaWeb: boolean;
	// Domini in più per la shell, oltre a quelli dell'organizzazione.
	domini: string[];
	// Chrome del Mac: solo lettura e foto, solo questi siti e i sottodomini.
	browser: { attivo: boolean; siti: string[] };
	// Le cartelle del repository a cui ha accesso: in lettura le legge, in
	// scrittura le modifica in consegna (sul ramo indicato, con il commit fatto
	// dal programma a fine giro).
	cartelle: AgentFolder[];
	// I siti locali che legge con lo strumento `pagina`: le porte su questo Mac.
	// Nel modulo anche come scritte («localhost:8090»): le legge il server.
	sitiLocali: Array<number | string>;
	// File di credenziali sotto ~/.config, in lettura.
	credenziali: string[];
	// In consegna crea le uscite social (pubblicazioni.json). Spento di base.
	pubblicazioni: boolean;
}

export type FolderPermission = "lettura" | "scrittura";

export interface AgentFolder {
	percorso: string;
	permesso: FolderPermission;
	// Solo in scrittura.
	ramo: string;
	// Solo in scrittura: i comandi che portano sul sito le modifiche dei file,
	// lanciati dal programma (lo strumento `applica` e dopo il commit).
	applica?: string[];
}

// L'esito dei comandi per applicare lanciati dopo il commit.
export interface FolderApply {
	ok: boolean;
	errore: string;
	esiti: { comando: string; codice: number | null; uscita: string }[];
}

export interface Agent {
	nome: string;
	ruolo: string;
	// L'AI con cui lavora: «claude» (anche gli agenti di prima) o «codex» (GPT).
	fornitore: FornitoreId;
	plugins: string[];
	// Nella forma `plugin:skill`.
	skill: string[];
	// Per Claude l'id per `claude --model`, vuoto: il predefinito di Claude
	// Code. Per GPT il modello di Codex, sempre scelto.
	modello: string;
	// Può lavorare sul tema del sito in una copia sua e consegnare un ramo.
	sviluppo: boolean;
	// A chi risponde: il nome di un altro agente, vuoto = la direzione.
	rispondeA: string;
	// Può avviare subito i task che propone (solo se ha sottoposti).
	avviaDaSe: boolean;
	// Ha almeno un sottoposto diretto.
	decide: boolean;
	// I nomi di chi risponde a lui, in ordine.
	sottoposti: string[];
	permessi: AgentPermissions;
	attivo: boolean;
	stato: AgentState;
	lavoro: { taskId: string; titolo: string; phase: string; since: string } | null;
	// La somma dei giri di questo mese, in dollari.
	spesoMese: number;
}

export interface AgentDetail extends Agent {
	istruzioni: string;
	tasks: { id: string; titolo: string; fase: Fase }[];
}

/** Una voce del diario: `at` in millisecondi. */
export interface Voce {
	at: number;
	kind: string;
	text: string;
}

export interface Activity extends Voce {
	runId: number;
	orgId: string;
	taskId: string;
	agente: string;
}

/** Un giro del task. `endedAt` vuoto non basta a dire che è in corso. */
export interface Run {
	id: number;
	phase: string;
	startedAt: number | null;
	endedAt: number | null;
	ok: boolean | null;
	errore: string;
	costUsd: number | null;
	steps: number;
	voci: Voce[];
}

export type ServerEvent =
	| { type: "task"; data: { orgId: string; id: string } }
	| { type: "activity"; data: Activity }
	| { type: "agent"; data: { orgId: string; nome: string } }
	| { type: "org"; data: { id: string } }
	| { type: "documenti"; data: { orgId: string } }
	// Una nota del cervello creata, cambiata o eliminata (anche dal giro di un dipendente).
	| { type: "cervello"; data: { orgId: string } }
	// Un'uscita, una grafica o una campagna cambiata (anche da una consegna).
	| { type: "pubblicazioni"; data: { orgId: string } }
	// Un'organizzazione che accende o spegne un'AI (`orgId`), o la verifica del
	// recinto di Codex finita (`verifica`, solo al proprietario).
	| { type: "fornitori"; data: { orgId?: string; verifica?: VerificaFinita } }
	| { type: "reconnect" };

export class ApiError extends Error {
	status: number;

	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

// Senza una sessione valida l'API risponde 401: l'app porta ad «Accedi», e da
// lì si torna alla pagina di prima. Le rotte dell'accesso rispondono 401 anche
// per una password sbagliata: quelle no.
let unauthorized = false;
const unauthorizedListeners = new Set<() => void>();

function setUnauthorized(value: boolean) {
	if (unauthorized === value) return;
	unauthorized = value;
	for (const listener of unauthorizedListeners) listener();
}

/** Vero quando la sessione non vale più; `clearUnauthorized` lo azzera. */
export function useUnauthorized(): boolean {
	return useSyncExternalStore(
		listener => {
			unauthorizedListeners.add(listener);
			return () => unauthorizedListeners.delete(listener);
		},
		() => unauthorized
	);
}

export const clearUnauthorized = () => setUnauthorized(false);

const isAccessUrl = (url: string) => url.startsWith("/api/accesso/");

/** Una chiamata all'API: JSON o testo; un errore `{ error }` diventa un'eccezione. */
export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
	const response = await fetch(url, {
		method,
		headers: method === "GET" ? {} : { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	return answer<T>(url, response);
}

/**
 * Un modulo con un file (i documenti): come `api`, ma il corpo è il modulo e
 * il `Content-Type` con il suo separatore lo scrive il browser.
 */
export async function apiForm<T>(method: "POST" | "PUT", url: string, form: FormData): Promise<T> {
	const response = await fetch(url, { method, body: form });
	return answer<T>(url, response);
}

// La risposta dell'API: i dati, o l'errore `{ error }` come eccezione.
async function answer<T>(url: string, response: Response): Promise<T> {
	if (response.status === 401 && !isAccessUrl(url)) {
		forgetMe();
		setUnauthorized(true);
	}
	// Un 403 vuol dire che il ruolo è cambiato: si rilegge, e i comandi che non
	// valgono più spariscono.
	if (response.status === 403 && !isAccessUrl(url)) reloadMe();
	if (response.ok)
		return (
			response.headers.get("content-type")?.startsWith("text/plain")
				? response.text()
				: response.json()
		) as Promise<T>;
	const data = await response.json().catch(() => ({}));
	throw new ApiError(data.error ?? "Qualcosa non ha funzionato", response.status);
}

// --- Chi sei: utente e ruoli ---

/** I ruoli in un'organizzazione, dal più basso. */
export type Ruolo = "lettore" | "membro" | "amministratore";

export const RUOLI: [Ruolo, string][] = [
	["lettore", "Lettore"],
	["membro", "Membro"],
	["amministratore", "Amministratore"]
];

export const ruoloLabel = (ruolo: Ruolo) => RUOLI.find(([r]) => r === ruolo)?.[1] ?? ruolo;

export interface Utente {
	id: string;
	nome: string;
	email: string;
	proprietario: boolean;
}

export interface Me {
	utente: Utente;
	// orgId → ruolo; il proprietario è amministratore anche dove non c'è.
	ruoli: Record<string, Ruolo>;
}

const ORDINE = RUOLI.map(([r]) => r);

/** Il ruolo arriva almeno a `livello`: un lettore non è un membro. */
export function canDo(ruolo: Ruolo | null | undefined, livello: Ruolo): boolean {
	return Boolean(ruolo) && ORDINE.indexOf(ruolo!) >= ORDINE.indexOf(livello);
}

/** Il ruolo dell'utente nell'organizzazione: null se non ne fa parte. */
export function roleIn(me: Me | null, orgId: string): Ruolo | null {
	if (!me || !orgId) return null;
	if (me.utente.proprietario) return "amministratore";
	return Object.hasOwn(me.ruoli, orgId) ? me.ruoli[orgId] : null;
}

let me: Me | null = null;
let meRequest: Promise<Me | null> | null = null;
const meListeners = new Set<() => void>();

function setMe(next: Me | null) {
	me = next;
	for (const listener of meListeners) listener();
}

function forgetMe() {
	if (me) setMe(null);
}

/** Rilegge utente e ruoli; una richiesta per volta. */
export function reloadMe(): Promise<Me | null> {
	meRequest ??= api<Me>("GET", "/api/me")
		.then(
			next => {
				setMe(next);
				return next;
			},
			() => me
		)
		.finally(() => {
			meRequest = null;
		});
	return meRequest;
}

/** Il nome nuovo, appena salvato da Account. */
export function renamed(utente: Utente) {
	if (me) setMe({ ...me, utente });
}

/**
 * L'utente della sessione e i suoi ruoli: null finché non arrivano. Si
 * rileggono a ogni riapertura dello stream degli eventi.
 */
export function useMe(): Me | null {
	const value = useSyncExternalStore(
		listener => {
			meListeners.add(listener);
			return () => meListeners.delete(listener);
		},
		() => me
	);
	useEffect(() => {
		if (!me) reloadMe();
	}, []);
	useEvents(event => {
		if (event.type === "reconnect") reloadMe();
	});
	return value;
}

/** Il ruolo dell'utente nell'organizzazione aperta. */
export const useRole = (orgId: string) => roleIn(useMe(), orgId);

/** «Esci»: la sessione si chiude anche se il server non risponde. */
export async function logout() {
	try {
		await api("POST", "/api/accesso/esci");
	} catch {
		// il cookie resta solo se il server è giù: la prossima chiamata lo dirà
	}
	closeStream();
	forgetMe();
}

/** Dopo un accesso: niente più 401 in sospeso, utente e ruoli nuovi. */
export async function signedIn(): Promise<Me | null> {
	clearUnauthorized();
	closeStream();
	if (listeners.size > 0) source = openSource(true);
	forgetMe();
	return reloadMe();
}

/** Un percorso dell'app dove tornare dopo l'accesso: solo dentro l'app. */
export function safeNext(value: string | null): string {
	if (!value || !value.startsWith("/")) return "/";
	// Lo legge il parser degli URL, come farebbe il browser: «//x», «/\x» o
	// «/<tab>/x» portano fuori e tornano «/».
	let url: URL;
	try {
		url = new URL(value, window.location.origin);
	} catch {
		return "/";
	}
	if (url.origin !== window.location.origin) return "/";
	const next = url.pathname + url.search + url.hash;
	// «/..//x» resta sulla bacheca, ma il percorso che ne esce («//x») no.
	return /^\/(?![/\\])/.test(next) ? next : "/";
}

export const orgUrl = (orgId: string) => `/api/orgs/${encodeURIComponent(orgId)}`;

export const tasksUrl = (orgId: string, id?: string) =>
	`${orgUrl(orgId)}/tasks${id ? `/${encodeURIComponent(id)}` : ""}`;

/** «È pronto» su un'attesa del task (POST, membro). */
export const segnaProntaUrl = (orgId: string, id: string, attesaId: string) =>
	`${tasksUrl(orgId, id)}/attese/${encodeURIComponent(attesaId)}/pronta`;

export const agentsUrl = (orgId: string, nome?: string) =>
	`${orgUrl(orgId)}/agents${nome ? `/${encodeURIComponent(nome)}` : ""}`;

/** Rinomina un dipendente (amministratore): risponde con lui sotto il nome nuovo. */
export const rinominaAgente = (orgId: string, nome: string, nuovo: string) =>
	api<AgentDetail>("POST", `${agentsUrl(orgId, nome)}/rinomina`, { nuovo });

export const organigrammaUrl = (orgId: string) => `${orgUrl(orgId)}/organigramma`;

/** La direzione (i nomi del proprietario e degli amministratori) e gli agenti con chi risponde a chi. */
export interface Organigramma {
	direzione: string[];
	agenti: Agent[];
}

export const dashboardUrl = (orgId: string) => `${orgUrl(orgId)}/dashboard`;

export const aziendaUrl = (orgId: string) => `${orgUrl(orgId)}/azienda`;

export type StatoObiettivo = "attivo" | "in-pausa" | "raggiunto";
export type Cadenza = "manuale" | "settimanale";
export const GIORNI = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"] as const;
export type Giorno = (typeof GIORNI)[number];

/** Un obiettivo dell'azienda; `scadenza` è vuota o `AAAA-MM-GG`. */
export interface Obiettivo {
	id: string;
	titolo: string;
	descrizione: string;
	stato: StatoObiettivo;
	scadenza: string;
	// Vuoto: tutti gli agenti.
	destinatari: string[];
	// Chi misura e propone i task; vuoto: nessuno.
	responsabile: string;
	traguardo: number | null;
	cadenza: Cadenza;
	giorno: Giorno;
}

/** Un task proposto da un punto della situazione. */
export interface PuntoProposto {
	id: string;
	titolo: string;
	agente: string;
	fase: Fase | "";
}

/** Il resoconto di un punto della situazione di un obiettivo. */
export interface Punto {
	id: number;
	at: string;
	agente: string;
	valore: number | null;
	resoconto: string;
	esito: "ok" | "senza-resoconto";
	taskId: string;
	proposti: PuntoProposto[];
}

/** Un obiettivo come lo legge la pagina Azienda: con misura, punti e prossimo punto. */
export interface ObiettivoVista extends Obiettivo {
	ultimo: { valore: number; at: string } | null;
	// Dal più recente, fino a 20.
	punti: Punto[];
	// Il task del punto in corso, se c'è.
	aperto: { id: string; fase: Fase | ""; errore: string } | null;
	// Quando parte il prossimo punto (ISO), vuoto se non è previsto.
	prossimo: string;
	avviso: string;
}

/** Ferma o riprende l'azienda; `rilancia` (solo alla ripresa) rimette in coda i task fermati dalla pausa. */
export const setPausa = (orgId: string, pausa: boolean, rilancia = false) =>
	api<{ pausa: boolean }>("POST", `${orgUrl(orgId)}/pausa`, pausa ? { pausa } : { pausa, rilancia });

/** Missione, obiettivi (con i loro punti) e pausa di un'organizzazione. */
export interface Azienda {
	missione: string;
	obiettivi: ObiettivoVista[];
	pausa: boolean;
}

const NUMERO = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });

/** «31», «1.250», «0,5»: un valore misurato o un traguardo. */
export const formatNumero = (n: number) => NUMERO.format(n);

/** «31 / 50», o il solo valore se l'obiettivo non ha un traguardo. */
export const valoreLabel = (valore: number, traguardo: number | null) =>
	traguardo === null ? formatNumero(valore) : `${formatNumero(valore)} / ${formatNumero(traguardo)}`;

/** L'ultimo punto fra tutti gli obiettivi, con l'obiettivo a cui appartiene. */
export function ultimoPunto(azienda: Azienda): { obiettivo: ObiettivoVista; punto: Punto } | null {
	let best: { obiettivo: ObiettivoVista; punto: Punto } | null = null;
	for (const obiettivo of azienda.obiettivi)
		for (const punto of obiettivo.punti)
			if (!best || Date.parse(punto.at) > Date.parse(best.punto.at)) best = { obiettivo, punto };
	return best;
}

/** «Fai il punto ora»: crea il task del punto dell'obiettivo `id`. */
export const faiIlPunto = (orgId: string, id: string) =>
	api<Task>("POST", `${orgUrl(orgId)}/obiettivi/${encodeURIComponent(id)}/punto`);

/** Un modello fra cui scegliere per un agente: «claude-opus-5-5», «Opus 5.5». */
export interface ModelChoice {
	id: string;
	label: string;
}

let modelsRequest: Promise<ModelChoice[]> | null = null;

/** I modelli ammessi, chiesti una volta sola; vuoto finché non arrivano. */
export function useModels(): ModelChoice[] {
	const [models, setModels] = useState<ModelChoice[]>([]);
	useEffect(() => {
		let gone = false;
		modelsRequest ??= api<ModelChoice[]>("GET", "/api/models").catch(failure => {
			modelsRequest = null;
			throw failure;
		});
		modelsRequest.then(
			list => {
				if (!gone) setModels(list);
			},
			() => {}
		);
		return () => {
			gone = true;
		};
	}, []);
	return models;
}

/** «Opus 5.5», o l'id se non è fra quelli noti. */
export const modelLabel = (models: ModelChoice[], id: string) =>
	models.find(model => model.id === id)?.label ?? id;

// --- Le AI collegate (Impostazioni → AI collegate) ---

/** I fornitori di AI dei dipendenti: Claude (Claude Code) e GPT (Codex). */
export type FornitoreId = "claude" | "codex";

export const FORNITORI: [FornitoreId, string][] = [
	["claude", "Claude"],
	["codex", "GPT"]
];

/** «Claude», «GPT», o l'id se non è fra quelli noti. */
export const fornitoreLabel = (id: string) => FORNITORI.find(([f]) => f === id)?.[1] ?? id;

/** I programmi dietro le AI, per i testi: «Claude Code», «Codex». */
export const PROGRAMMI: Record<FornitoreId, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * I nomi dei permessi come nel modulo del dipendente (come NOMI_PERMESSI del
 * server): per dire quali il recinto di Codex non applica.
 */
export const NOMI_PERMESSI: Record<string, string> = {
	ricerca: "Ricerca sul web",
	letturaWeb: "Lettura di pagine web",
	domini: "Siti web",
	browser: "Browser",
	cartelle: "Cartelle",
	sitiLocali: "Siti locali",
	credenziali: "Credenziali",
	applica: "Comandi per applicare",
	pubblicazioni: "Pubblicazioni"
};

/** Quelli che il recinto di Codex non applica, se l'esito della verifica non si legge. */
export const NON_APPLICATI_DI_BASE = ["ricerca", "letturaWeb"];

/** Com'è finita l'ultima verifica del recinto lanciata dalla bacheca. */
export interface VerificaFinita {
	esito: "passata" | "non passata" | "non conclusa" | string;
	versione: string | null;
	data: string | null;
	messaggio: string;
}

/**
 * L'esito della verifica del recinto di Codex: `ok` se vale per il Codex
 * installato (solo allora i dipendenti GPT partono), altrimenti `motivo`.
 */
export interface RecintoCodex {
	esito: "passata" | "non passata" | null;
	versione: string | null;
	data: string | null;
	ok: boolean;
	motivo: string;
	permessiNonApplicati: string[];
	inCorso: boolean;
	ultima: VerificaFinita | null;
}

/**
 * Un'AI collegata come la descrive il server: il programma trovato (null se
 * non c'è), versione, accesso (null se non si legge), i modelli e se i
 * dipendenti dell'organizzazione la possono usare. `recinto` solo per GPT.
 */
export interface Fornitore {
	id: FornitoreId;
	nome: string;
	programma: string | null;
	// La variabile con cui l'app per Mac indica il programma: CLAUDE_BIN, CODEX_BIN.
	variabile: string;
	installato: boolean;
	versione: string | null;
	accesso: boolean | null;
	dettaglio: string;
	modelli: { id: string; nome: string }[];
	usabile: boolean;
	recinto?: RecintoCodex;
}

export const fornitoriUrl = (orgId: string, id?: string) =>
	`${orgUrl(orgId)}/fornitori${id ? `/${encodeURIComponent(id)}` : ""}`;

/**
 * «Verifica il recinto» (solo il proprietario): risponde subito, l'esito
 * arriva con l'evento `fornitori`.
 */
export const verificaRecinto = () =>
	api<{ avviata: true }>("POST", "/api/fornitori/codex/verifica-recinto");

/**
 * Le AI collegate di un'organizzazione, per chi amministra (agli altri il
 * server risponde 403: con `enabled` falso non si chiedono). null finché non
 * arrivano; `error` se non si leggono. Si rileggono quando un'organizzazione
 * cambia le sue AI e a ogni riapertura dello stream.
 */
export function useFornitori(orgId: string, enabled = true) {
	const [fornitori, setFornitori] = useState<Fornitore[] | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);

	const reload = useCallback(async () => {
		const turn = ++latest.current;
		if (!orgId || !enabled) return;
		try {
			const next = await api<Fornitore[]>("GET", fornitoriUrl(orgId));
			if (turn !== latest.current) return;
			setFornitori(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			setError((failure as Error).message || "La bacheca non risponde: il programma è acceso?");
		}
	}, [orgId, enabled]);

	useEffect(() => {
		setFornitori(null);
		setError("");
		reload();
	}, [reload]);

	useEvents(event => {
		if (!enabled) return;
		if (event.type === "reconnect") reload();
		else if (event.type === "fornitori" && (event.data.orgId === orgId || event.data.verifica))
			reload();
	});

	return { fornitori, error, reload };
}

/**
 * Perché i giri di un dipendente con questa AI non partirebbero: spenta
 * dall'organizzazione, programma mancante, recinto di Codex non verificato.
 */
export function avvisiAi(f: Fornitore | undefined): string[] {
	if (!f) return [];
	const programma = PROGRAMMI[f.id] ?? f.nome;
	const fermo = "i giri di questo dipendente non partono";
	return [
		f.usabile
			? ""
			: `${f.nome} non è attivo per questa organizzazione: ${fermo}. Riattivalo in Impostazioni → AI collegate o scegli un'altra AI.`,
		!f.programma
			? `${programma} non è installato su questo Mac: ${fermo} finché non lo installi o non ne indichi il percorso nelle impostazioni dell'app per Mac (${f.variabile}).`
			: !f.installato
				? `${f.dettaglio}: ${fermo}.`
				: "",
		f.recinto && f.installato && !f.recinto.ok
			? `Il recinto di Codex non è verificato per questa versione: ${fermo} finché non rifai la verifica in Impostazioni → AI collegate.`
			: ""
	].filter(Boolean);
}

/**
 * Il comando da lanciare nel Terminale per l'accesso, se il dettaglio ne cita
 * uno: per Codex quello scritto dal server dopo «lancia» (con il programma
 * trovato e i valori fra apici), per Claude quello fra backtick.
 */
export function comandoAccesso(dettaglio: string): string {
	const codex = /apri Terminale e lancia (CODEX_HOME=[\s\S]+ login)$/.exec(dettaglio);
	if (codex) return codex[1];
	return /`([^`]+)`/.exec(dettaglio)?.[1] ?? "";
}

/** I numeri della Dashboard: 14 giorni (fuso di Roma, dal più vecchio) e il mese. */
export interface DashboardStats {
	giorni: { giorno: string; costo: number; giri: number }[];
	mese: {
		costo: number;
		giri: number;
		errori: number;
		passi: number;
		// Media dei giri chiusi, in millisecondi; null se nessuno.
		durataMedia: number | null;
	};
}

/** Le pagine dell'app, per i link. */
export const taskPage = (orgId: string, id: string) =>
	`/o/${encodeURIComponent(orgId)}/tasks/${encodeURIComponent(id)}`;

/** La pagina Azienda; con `obiettivo`, scorre fino a quell'obiettivo. */
export const aziendaPage = (orgId: string, obiettivo?: string) =>
	`/o/${encodeURIComponent(orgId)}/azienda${obiettivo ? `#obiettivo-${encodeURIComponent(obiettivo)}` : ""}`;

export const agentPage = (orgId: string, nome: string) =>
	`/o/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(nome)}`;

// --- I documenti dell'archivio ---

/** Un documento dell'archivio; le date in millisecondi. */
export interface Documento {
	id: number;
	titolo: string;
	// Il nome del file, con l'estensione.
	file: string;
	// L'estensione in minuscolo: «md», «pdf», «png»…
	formato: string;
	// In byte.
	dimensione: number;
	// null: «Senza cartella».
	cartellaId: number | null;
	tag: string[];
	// Il dipendente che l'ha consegnato o la persona che l'ha caricato.
	autore: string;
	autoreTipo: "dipendente" | "persona";
	// Il task d'origine; il titolo resta anche se il task non c'è più.
	taskId: string | null;
	taskTitolo: string | null;
	// Il `creato` del task d'origine: un task eliminato e rifatto con lo stesso
	// id ne ha un altro, e non è più quello del documento.
	taskCreato?: string | null;
	creato: number;
	modificato: number;
	modificatoDa: string;
}

/** Una cartella; `padreId` null: in cima. */
export interface Cartella {
	id: number;
	nome: string;
	padreId: number | null;
}

/** La risposta di `GET documenti`. */
export interface Archivio {
	documenti: Documento[];
	cartelle: Cartella[];
}

/** I formati che si riscrivono come testo nella bacheca. */
export const TEXT_FORMATS = ["md", "txt", "csv", "json"] as const;

export const isTextFormat = (formato: string) =>
	(TEXT_FORMATS as readonly string[]).includes(formato);

export const documentiUrl = (orgId: string, id?: number) =>
	`${orgUrl(orgId)}/documenti${id === undefined ? "" : `/${id}`}`;

export const cartelleUrl = (orgId: string, id?: number) =>
	`${orgUrl(orgId)}/cartelle${id === undefined ? "" : `/${id}`}`;

/** Il file del documento: da mostrare o, con `scarica`, da salvare. */
export const documentoFileUrl = (orgId: string, id: number, scarica = false) =>
	`${documentiUrl(orgId, id)}/file${scarica ? "?scarica=1" : ""}`;

/** I filtri della pagina Documenti, nell'indirizzo. */
export interface DocumentiFiltri {
	cartella?: number | "senza";
	autore?: string;
	tag?: string[];
	q?: string;
}

/** `/o/<org>/documenti?cartella=<id|senza>&autore=<nome>&tag=a,b&q=…` */
export function documentiPage(orgId: string, filtri: DocumentiFiltri = {}) {
	const parts: string[] = [];
	if (filtri.cartella !== undefined) parts.push(`cartella=${encodeURIComponent(filtri.cartella)}`);
	if (filtri.autore) parts.push(`autore=${encodeURIComponent(filtri.autore)}`);
	if (filtri.tag?.length) parts.push(`tag=${filtri.tag.map(encodeURIComponent).join(",")}`);
	if (filtri.q) parts.push(`q=${encodeURIComponent(filtri.q)}`);
	return `/o/${encodeURIComponent(orgId)}/documenti${parts.length ? `?${parts.join("&")}` : ""}`;
}

export const documentoPage = (orgId: string, id: number) =>
	`/o/${encodeURIComponent(orgId)}/documenti/${id}`;

// --- Le pubblicazioni: campagne, uscite e grafiche ---

export type Canale = "linkedin" | "facebook" | "instagram" | "youtube" | "tiktok" | "altro";

export const CANALI: [Canale, string][] = [
	["linkedin", "LinkedIn"],
	["facebook", "Facebook"],
	["instagram", "Instagram"],
	["youtube", "YouTube"],
	["tiktok", "TikTok"],
	["altro", "Altro"]
];

export const canaleLabel = (canale: string) => CANALI.find(([c]) => c === canale)?.[1] ?? canale;

export type FormatoUscita = "post" | "carosello" | "storia" | "video" | "altro";

export const FORMATI_USCITA: [FormatoUscita, string][] = [
	["post", "Post"],
	["carosello", "Carosello"],
	["storia", "Storia"],
	["video", "Video"],
	["altro", "Altro"]
];

export const formatoUscitaLabel = (formato: string) =>
	FORMATI_USCITA.find(([f]) => f === formato)?.[1] ?? formato;

/** Calcolato dal server a ogni lettura, mai scritto a mano. */
export type StatoUscita = "pubblicato" | "in-ritardo" | "manca-grafica" | "manca-video" | "pronto";

export const STATI_USCITA: Record<StatoUscita, string> = {
	pubblicato: "Pubblicato",
	"in-ritardo": "In ritardo",
	"manca-grafica": "Manca la grafica",
	"manca-video": "Manca il video",
	pronto: "Pronto"
};

/** Gli stessi limiti del server: il modulo li mostra prima di mandare. */
export const CAMPAGNA_NOME_MAX = 80;
export const ACCOUNT_MAX = 80;
export const USCITA_TESTO_MAX = 5000;
export const PRIMO_COMMENTO_MAX = 1000;
export const AVVERTENZE_MAX = 10;
export const AVVERTENZA_MAX = 300;
export const GRAFICHE_MAX = 20;
export const GRAFICA_TESTO_MAX = 1000;
export const LINK_MAX = 2000;

/** Una campagna: un gruppo di uscite, con la sua cartella dell'archivio (`Social/<nome>`). */
export interface Campagna {
	id: number;
	orgId: string;
	nome: string;
	// Il link dell'articolo, se c'è.
	link: string | null;
	cartellaId: number | null;
	creato: number;
	creatoDa: string;
}

/** Un posto da riempire in un'uscita, in ordine. */
export interface Grafica {
	id: number;
	orgId: string;
	uscitaId: number;
	posizione: number;
	tipo: "immagine" | "video";
	// Cosa deve mostrare (il testo della slide).
	descrizione: string;
	alt: string;
	documentoId: number | null;
	// L'id di un'altra grafica di cui usa il documento.
	stessaDi: number | null;
	agganciataDa: string | null;
	agganciataTipo: "dipendente" | "persona" | null;
	agganciata: number | null;
	// Il documento che riempie il posto (anche per `stessaDi`); null: vuoto.
	documento: { id: number; titolo: string; file: string; formato: string } | null;
}

/** Un'uscita come la manda l'elenco: un post su un account, in un momento. Date in ms. */
export interface Uscita {
	id: number;
	orgId: string;
	campagnaId: number;
	canale: Canale;
	account: string;
	formato: FormatoUscita;
	// Ora di Roma: «AAAA-MM-GG» e «HH:MM», null se mancano.
	data: string | null;
	ora: string | null;
	testo: string;
	variante: string;
	primoCommento: string;
	link: string | null;
	avvertenze: string[];
	taskId: string | null;
	autore: string;
	autoreTipo: "dipendente" | "persona";
	modificatoDaPersona: boolean;
	pubblicato: number | null;
	pubblicatoDa: string | null;
	linkPubblicato: string | null;
	creato: number;
	modificato: number;
	grafiche: Grafica[];
	stato: StatoUscita;
	senzaData: boolean;
	mancaGrafica: boolean;
}

/** La scheda: l'uscita con la sua campagna. */
export interface UscitaDettaglio extends Uscita {
	campagna: Campagna | null;
}

/** La risposta di `GET pubblicazioni`: campagne per nome, uscite per data e ora (senza data in fondo). */
export interface Pubblicazioni {
	campagne: Campagna[];
	uscite: Uscita[];
}

/** Una grafica come la manda il modulo: senza `id` nasce, quelle non nominate escono. */
export interface GraficaInput {
	id?: number;
	tipo: "immagine" | "video";
	descrizione: string;
	alt: string;
	documentoId: number | null;
	stessaDi: number | null;
}

/** I campi del modulo: la campagna per id o, nuova, per nome. */
export interface UscitaInput {
	campagnaId?: number;
	campagna?: { nome: string; link?: string };
	canale: Canale;
	account: string;
	formato: FormatoUscita;
	data: string | null;
	ora: string | null;
	testo: string;
	variante: string;
	primoCommento: string;
	link: string | null;
	avvertenze: string[];
	// In una modifica, solo se sono cambiate: senza, restano come sono.
	grafiche?: GraficaInput[];
}

export const pubblicazioniUrl = (orgId: string, id?: number) =>
	`${orgUrl(orgId)}/pubblicazioni${id === undefined ? "" : `/${id}`}`;

export const campagneUrl = (orgId: string, id: number) => `${orgUrl(orgId)}/campagne/${id}`;

/** «Scarica tutte»: lo zip delle grafiche, con i file numerati `01-…`. */
export const uscitaZipUrl = (orgId: string, id: number) =>
	`${pubblicazioniUrl(orgId, id)}/grafiche.zip`;

/**
 * `/o/<org>/pubblicazioni?filtro=tutte` (l'elenco per campagna, di partenza
 * «Da fare») o `/o/<org>/pubblicazioni/calendario`.
 */
export function pubblicazioniPage(
	orgId: string,
	{ vista, filtro }: { vista?: "campagne" | "calendario"; filtro?: "da-fare" | "tutte" } = {}
) {
	const base = `/o/${encodeURIComponent(orgId)}/pubblicazioni${vista === "calendario" ? "/calendario" : ""}`;
	return filtro === "tutte" ? `${base}?filtro=tutte` : base;
}

export const uscitaPage = (orgId: string, id: number) =>
	`/o/${encodeURIComponent(orgId)}/pubblicazioni/${id}`;

/** Un'uscita che aspetta te: di oggi (Roma) e non pubblicata, o in ritardo. */
export interface DaPubblicare {
	id: number;
	campagna: string;
	canale: Canale;
	account: string;
	data: string | null;
	ora: string | null;
	inRitardo: boolean;
}

/** Le uscite di oggi non pubblicate e quelle in ritardo, per data e ora (come le manda il server). */
export function daPubblicareDi(pubblicazioni: Pubblicazioni, now: number): DaPubblicare[] {
	const oggi = romeDay(now);
	const nomi = new Map(pubblicazioni.campagne.map(c => [c.id, c.nome]));
	return pubblicazioni.uscite
		.filter(u => u.stato === "in-ritardo" || (u.data === oggi && u.stato !== "pubblicato"))
		.map(u => ({
			id: u.id,
			campagna: nomi.get(u.campagnaId) ?? "",
			canale: u.canale,
			account: u.account,
			data: u.data,
			ora: u.ora,
			inRitardo: u.stato === "in-ritardo"
		}));
}

// --- Il cervello: le note dell'azienda ---

export type TipoNota = "fatto" | "decisione" | "lezione" | "riferimento";

export const TIPI_NOTA: [TipoNota, string][] = [
	["fatto", "Fatto"],
	["decisione", "Decisione"],
	["lezione", "Lezione"],
	["riferimento", "Riferimento"]
];

export const tipoNotaLabel = (tipo: string) => TIPI_NOTA.find(([t]) => t === tipo)?.[1] ?? tipo;

export type StatoNota = "da-rivedere" | "confermata" | "scartata";

export const STATI_NOTA: [StatoNota, string][] = [
	["da-rivedere", "Da rivedere"],
	["confermata", "Confermata"],
	["scartata", "Scartata"]
];

export const statoNotaLabel = (stato: string) =>
	STATI_NOTA.find(([s]) => s === stato)?.[1] ?? stato;

/** Gli stessi limiti del server: il modulo li mostra prima di mandare. */
export const NOTA_TITOLO_MAX = 120;
export const NOTA_ARGOMENTO_MAX = 60;
export const NOTA_TESTO_MAX = 4000;

/** Chi ha scritto la nota: un dipendente in un task, o una persona dalla bacheca. */
export interface FonteNota {
	tipo: "dipendente" | "persona";
	nome: string;
	taskId?: string;
	taskTitolo?: string;
}

/** Una nota come la mandano gli elenchi: senza testo, con le prime lettere. Date in ms. */
export interface NotaBreve {
	id: number;
	orgId: string;
	titolo: string;
	argomento: string;
	tipo: TipoNota;
	stato: StatoNota;
	// Sempre nel prompt dei dipendenti: solo le confermate.
	fissata: boolean;
	fonte: FonteNota;
	creato: number | null;
	modificato: number | null;
	modificatoDa: string;
	// L'id della confermata che questa contraddice.
	contrasto: number | null;
	// Una proposta di aggiornamento: l'id della nota che vuole cambiare.
	sostituisce: number | null;
	anteprima?: string;
}

/** Una nota citata o che cita: quanto basta per il link. */
export interface NotaRiassunto {
	id: number;
	titolo: string;
	argomento: string;
	stato: StatoNota;
}

/**
 * Una nota intera: i `[[…]]` risolti (`collegate`), quelli che non portano a
 * nessuna nota (`nonTrovati`) e le note che la citano.
 */
export interface Nota extends NotaBreve {
	testo: string;
	collegate: NotaRiassunto[];
	nonTrovati: string[];
	citataDa: NotaRiassunto[];
}

/** Un argomento con le sue note confermate e da rivedere. */
export interface ArgomentoNote {
	argomento: string;
	confermate: number;
	daRivedere: number;
}

/** La risposta di `GET cervello/mappa`: le note vive e i `[[…]]` risolti, da → a. */
export interface MappaCervello {
	nodi: {
		id: number;
		titolo: string;
		argomento: string;
		tipo: TipoNota;
		stato: StatoNota;
		fissata: boolean;
	}[];
	archi: { da: number; a: number }[];
}

/** I filtri dell'elenco delle note, come li legge il server. */
export interface NoteFiltri {
	argomento?: string;
	stato?: StatoNota;
	q?: string;
}

export const cervelloUrl = (orgId: string) => `${orgUrl(orgId)}/cervello`;

export function noteUrl(orgId: string, id?: number, filtri: NoteFiltri = {}) {
	if (id !== undefined) return `${cervelloUrl(orgId)}/note/${id}`;
	const params = new URLSearchParams();
	if (filtri.argomento) params.set("argomento", filtri.argomento);
	if (filtri.stato) params.set("stato", filtri.stato);
	if (filtri.q?.trim()) params.set("q", filtri.q.trim());
	const query = params.toString();
	return `${cervelloUrl(orgId)}/note${query ? `?${query}` : ""}`;
}

/** Le viste della pagina Cervello, nell'indirizzo come ?vista=…: di partenza gli argomenti. */
export type CervelloVista = "argomenti" | "da-rivedere" | "mappa";

/** `/o/<org>/cervello?vista=<da-rivedere|mappa>&argomento=<nome>&q=…` */
export function cervelloPage(
	orgId: string,
	filtri: { vista?: CervelloVista; argomento?: string; q?: string } = {}
) {
	const params = new URLSearchParams();
	if (filtri.vista && filtri.vista !== "argomenti") params.set("vista", filtri.vista);
	if (filtri.argomento) params.set("argomento", filtri.argomento);
	if (filtri.q) params.set("q", filtri.q);
	const query = params.toString();
	return `/o/${encodeURIComponent(orgId)}/cervello${query ? `?${query}` : ""}`;
}

export const notaPage = (orgId: string, id: number) =>
	`/o/${encodeURIComponent(orgId)}/cervello/${id}`;

/** Gli errori del server, uno per riga (i permessi li mandano così). */
export const errorLines = (failure: unknown) =>
	((failure as Error).message || "Qualcosa non ha funzionato").split("\n").filter(Boolean);

// Un solo stream per tutta l'app, aperto finché qualcuno lo ascolta.
type Listener = (event: ServerEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 1000;
const MAX_RETRY_DELAY = 10_000;

function emit(event: ServerEvent) {
	for (const listener of [...listeners]) listener(event);
}

function openSource(replacing: boolean) {
	const stream = new EventSource("/api/events");
	// Il browser riapre da solo uno stream caduto; ciò che è successo nel
	// frattempo è perso, quindi a ogni riapertura le pagine ricaricano.
	let reopening = replacing;
	stream.onopen = () => {
		if (reopening) emit({ type: "reconnect" });
		reopening = true;
		retryDelay = 1000;
	};
	// Una risposta che non è 200 (503 o 401 durante un riavvio) chiude lo
	// stream per sempre: lo si riapre da qui, aspettando sempre di più.
	stream.onerror = () => {
		if (stream.readyState !== EventSource.CLOSED || source !== stream) return;
		source = null;
		retry = setTimeout(() => {
			retry = null;
			if (listeners.size === 0) return;
			// Uno stream chiuso da «Esci da tutti i dispositivi» o dal cambio di
			// password risponde 401: lo dice /api/me, e l'app porta ad «Accedi».
			if (me) reloadMe();
			source = openSource(true);
		}, retryDelay);
		retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY);
	};
	const types = [
		"task",
		"activity",
		"agent",
		"org",
		"documenti",
		"cervello",
		"pubblicazioni",
		"fornitori"
	] as const;
	for (const type of types) {
		stream.addEventListener(type, message => {
			let data;
			try {
				data = JSON.parse((message as MessageEvent<string>).data);
			} catch {
				return;
			}
			emit({ type, data } as ServerEvent);
		});
	}
	return stream;
}

// Chiuso al cambio di sessione: chi ascolta ancora lo riapre col cookie nuovo.
function closeStream() {
	source?.close();
	source = null;
	if (retry) clearTimeout(retry);
	retry = null;
	retryDelay = 1000;
}

/**
 * Gli aggiornamenti dal vivo: `task`, `activity`, `agent`, `org`, `documenti`,
 * `cervello`, `pubblicazioni`, `fornitori` e `reconnect`.
 */
export function useEvents(onEvent: Listener) {
	const handler = useRef(onEvent);
	useEffect(() => {
		handler.current = onEvent;
	});
	useEffect(() => {
		const listener: Listener = event => handler.current(event);
		listeners.add(listener);
		if (!source && !retry) source = openSource(false);
		return () => {
			listeners.delete(listener);
			if (listeners.size === 0) {
				source?.close();
				source = null;
				if (retry) clearTimeout(retry);
				retry = null;
				retryDelay = 1000;
			}
		};
	}, []);
}

/**
 * Missione, obiettivi, pausa e punti di un'organizzazione. `azienda` è
 * null finché non arriva la prima risposta. Si ricarica sugli eventi `org`
 * (pausa, missione, obiettivi) e a ogni riapertura dello stream; `reload`
 * lo fa a comando, per chi ha appena scritto.
 */
export function useAzienda(orgId: string) {
	const [azienda, setAzienda] = useState<Azienda | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);

	const reload = useCallback(async () => {
		const turn = ++latest.current;
		if (!orgId) return;
		try {
			const next = await api<Azienda>("GET", aziendaUrl(orgId));
			if (turn !== latest.current) return;
			setAzienda(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			// Il server giù non toglie ciò che c'era: la pagina mostra l'errore.
			setError((failure as Error).message || "La bacheca non risponde: il programma è acceso?");
		}
	}, [orgId]);

	useEffect(() => {
		setAzienda(null);
		setError("");
		reload();
	}, [reload]);

	useEvents(event => {
		if (event.type === "reconnect") reload();
		else if (event.type === "org" && event.data.id === orgId) reload();
	});

	return { azienda, error, reload };
}

/**
 * Campagne e uscite di un'organizzazione: null finché non arrivano (o con
 * `enabled` falso, quando non servono). Si rileggono sugli eventi
 * `pubblicazioni` e `documenti` (un documento eliminato lascia vuoto il suo
 * posto), a ogni riapertura dello stream, alla mezzanotte di Roma e ogni
 * minuto a pagina visibile: un'uscita passa in ritardo alla sua ora, senza
 * nessun evento.
 */
export function usePubblicazioni(orgId: string, enabled = true) {
	const [pubblicazioni, setPubblicazioni] = useState<Pubblicazioni | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);

	const reload = useCallback(async () => {
		const turn = ++latest.current;
		if (!orgId || !enabled) return;
		try {
			const next = await api<Pubblicazioni>("GET", pubblicazioniUrl(orgId));
			if (turn !== latest.current) return;
			setPubblicazioni(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(
				status === 404
					? (failure as Error).message
					: "La bacheca non risponde: il programma è acceso?"
			);
		}
	}, [orgId, enabled]);

	useEffect(() => {
		setPubblicazioni(null);
		setError("");
		reload();
	}, [reload]);

	useEvents(event => {
		if (!enabled) return;
		if (event.type === "reconnect") reload();
		else if (
			(event.type === "pubblicazioni" || event.type === "documenti") &&
			event.data.orgId === orgId
		)
			reload();
	});

	useReloadOnNewDay(reload);
	// Lo stato si calcola con l'orologio: ogni minuto, a pagina visibile.
	useRefreshEvery(reload);

	return { pubblicazioni, error, reload };
}

/** Un orologio per «da quanto»: si aggiorna ogni `ms`. */
export function useNow(ms = 1000): number {
	const now = useSyncExternalStore(
		listener => {
			const timer = setInterval(listener, ms);
			return () => clearInterval(timer);
		},
		() => Math.floor(Date.now() / ms) * ms
	);
	return now;
}

export function since(iso: string | undefined, now: number): string {
	if (!iso) return "";
	const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
	if (seconds < 60) return `da ${seconds} s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `da ${minutes} min`;
	return `da ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** «da quanto» a minuti, per lo stato degli agenti: «12 min». */
export function minutesSince(iso: string | undefined, now: number): string {
	if (!iso) return "";
	const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
	if (minutes < 1) return "meno di 1 min";
	if (minutes < 60) return `${minutes} min`;
	return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const COST = new Intl.NumberFormat("it-IT", {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

/** «1,54 $» */
export const formatCost = (usd: number) => `${COST.format(usd)} $`;

const TIME = new Intl.DateTimeFormat("it-IT", {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit"
});

const DATE_TIME = new Intl.DateTimeFormat("it-IT", {
	day: "numeric",
	month: "short",
	hour: "2-digit",
	minute: "2-digit"
});

export const formatTime = (ms: number) => TIME.format(ms);
export const formatDateTime = (ms: number) => DATE_TIME.format(ms);

const PHASES: Record<string, string> = { analisi: "Analisi", consegna: "Consegna" };
export const runPhaseLabel = (phase: string) => PHASES[phase] ?? (phase || "Giro");

/** Da quando lavora ogni agente al lavoro, per task. */
export async function workingSince(orgId: string): Promise<Record<string, string>> {
	const agents = await api<Agent[]>("GET", agentsUrl(orgId));
	return Object.fromEntries(
		agents.filter(a => a.lavoro).map(a => [a.lavoro!.taskId, a.lavoro!.since])
	);
}

const LAST_ORG = "ai-company:org";

export function rememberOrg(orgId: string) {
	try {
		localStorage.setItem(LAST_ORG, orgId);
	} catch {
		// memoria del browser non disponibile: si riparte dalla prima
	}
}

export function lastOrg(): string | null {
	try {
		return localStorage.getItem(LAST_ORG);
	} catch {
		return null;
	}
}
