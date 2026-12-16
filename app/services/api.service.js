"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Transform, pipeline } = require("node:stream");
const Busboy = require("@fastify/busboy");
const ApiGateway = require("moleculer-web");

const { ACCEDI, PERMESSI, SESSIONE_MAX_INATTIVA, atLeast } = require("../lib/accesso");
const {
	MAX_BYTES,
	MAX_VIDEO_BYTES,
	VIDEO_FORMATS,
	formatOf,
	nuovoCaricamento
} = require("../lib/archivio");
const { ORGS_DIR } = require("../lib/paths");
const { ORG_MISSING, ORG_NOT_FOUND } = require("../lib/db");
const { WorkflowError } = require("../lib/workflow");
const { writeZip } = require("../lib/zip");

const SECURITY_HEADERS = {
	"Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff"
};

// Il cookie della sessione: il token, che nel database c'è solo come hash
// (lib/accesso). Dura quanto una sessione senza uso.
const COOKIE = "ai_company_sessione";
const COOKIE_MAX_AGE = SESSIONE_MAX_INATTIVA / 1000;
// 32 byte in base64url: un cookie di un'altra forma non si cerca nemmeno.
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
// Più cookie con lo stesso nome (un browser ne può mandare un paio): al più
// questi si provano.
const COOKIE_TENTATIVI = 3;
// Gli eventi che uno stream trattiene mentre la sua sessione si ricontrolla:
// oltre, lo stream si chiude e il browser, ricollegandosi, rilegge tutto.
const ATTESA_MAX = 500;
// Eliminare un'organizzazione ferma i suoi giri e aspetta che scrivano il loro
// esito (tasks.fermaOrg, al più 30 s): più dell'attesa delle altre chiamate.
const ELIMINA_ATTESA = 60 * 1000;

// Le rotte che rispondono senza sessione, scritte per intero: tutto il resto
// sotto /api la chiede prima di arrivare a moleculer-web.
const PUBBLICI = /^\/api\/accesso\/(?:stato|proprietario|entra|esci|invito\/[A-Za-z0-9_-]+)$/;

const LOCALI = ["127.0.0.1", "localhost"];

/**
 * Chi può chiamare ogni rotta, accanto agli alias (stesse chiavi):
 * - `pubblico`: senza sessione (entrare, uscire, il proprietario, un invito);
 * - `sessione`: chiunque abbia una sessione valida;
 * - `lettore`, `membro`, `amministratore`: almeno quel ruolo nell'organizzazione
 *   `:orgId` del percorso (il proprietario è amministratore di tutte);
 * - `proprietario`: solo lui.
 * Un alias senza livello si rifiuta con 403 (onBeforeCall), e una prova
 * controlla che le due tabelle abbiano le stesse chiavi.
 */
const LIVELLI = Object.freeze({
	"GET accesso/stato": "pubblico",
	"POST accesso/proprietario": "pubblico",
	"POST accesso/entra": "pubblico",
	"POST accesso/esci": "pubblico",
	"GET accesso/invito/:token": "pubblico",
	"POST accesso/invito/:token": "pubblico",

	"GET me": "sessione",
	"POST me/esci-ovunque": "sessione",
	"PUT me/nome": "sessione",
	"PUT me/password": "sessione",
	"GET events": "sessione",
	"GET orgs": "sessione",
	"GET riepilogo": "sessione",
	"GET plugins": "sessione",
	"GET models": "sessione",

	"POST orgs": "proprietario",
	"DELETE orgs/:orgId": "proprietario",
	"POST fornitori/codex/verifica-recinto": "proprietario",
	"POST utenti/:utenteId/link-password": "proprietario",

	"GET orgs/:orgId": "lettore",
	"GET orgs/:orgId/azienda": "lettore",
	"GET orgs/:orgId/dashboard": "lettore",
	"GET orgs/:orgId/tasks": "lettore",
	"GET orgs/:orgId/tasks/:id": "lettore",
	"GET orgs/:orgId/tasks/:id/runs": "lettore",
	"GET orgs/:orgId/tasks/:id/deliverables/:file": "lettore",
	"GET orgs/:orgId/agents": "lettore",
	"GET orgs/:orgId/agents/:nome": "lettore",
	"GET orgs/:orgId/organigramma": "lettore",
	"GET orgs/:orgId/documenti": "lettore",
	"GET orgs/:orgId/documenti/:id": "lettore",
	"GET orgs/:orgId/documenti/:id/file": "lettore",
	"GET orgs/:orgId/pubblicazioni": "lettore",
	"GET orgs/:orgId/pubblicazioni/:id": "lettore",
	"GET orgs/:orgId/pubblicazioni/:id/grafiche.zip": "lettore",
	"GET orgs/:orgId/cervello": "lettore",
	"GET orgs/:orgId/cervello/note": "lettore",
	"GET orgs/:orgId/cervello/note/:id": "lettore",
	"GET orgs/:orgId/cervello/mappa": "lettore",

	"POST orgs/:orgId/tasks": "membro",
	"PATCH orgs/:orgId/tasks/:id": "membro",
	"DELETE orgs/:orgId/tasks/:id": "membro",
	"POST orgs/:orgId/tasks/:id/move": "membro",
	"POST orgs/:orgId/tasks/:id/attese/:attesaId/pronta": "membro",
	"POST orgs/:orgId/tasks/:id/confirm": "membro",
	"POST orgs/:orgId/tasks/:id/changes": "membro",
	"POST orgs/:orgId/tasks/:id/retry": "membro",
	"POST orgs/:orgId/tasks/:id/stop": "membro",
	"POST orgs/:orgId/documenti": "membro",
	"PATCH orgs/:orgId/documenti/:id": "membro",
	"PUT orgs/:orgId/documenti/:id/testo": "membro",
	"PUT orgs/:orgId/documenti/:id/file": "membro",
	"DELETE orgs/:orgId/documenti/:id": "membro",
	"POST orgs/:orgId/cartelle": "membro",
	"PATCH orgs/:orgId/cartelle/:id": "membro",
	"DELETE orgs/:orgId/cartelle/:id": "membro",
	"POST orgs/:orgId/pubblicazioni": "membro",
	"PATCH orgs/:orgId/pubblicazioni/:id": "membro",
	"PUT orgs/:orgId/pubblicazioni/:id/grafiche": "membro",
	"POST orgs/:orgId/pubblicazioni/:id/pubblicato": "membro",
	"DELETE orgs/:orgId/pubblicazioni/:id/pubblicato": "membro",
	"POST orgs/:orgId/pubblicazioni/:id/chiedi-grafica": "membro",
	"DELETE orgs/:orgId/pubblicazioni/:id": "membro",
	"PATCH orgs/:orgId/campagne/:id": "membro",
	"DELETE orgs/:orgId/campagne/:id": "membro",
	"POST orgs/:orgId/cervello/note": "membro",
	"PATCH orgs/:orgId/cervello/note/:id": "membro",
	"POST orgs/:orgId/cervello/note/:id/applica": "membro",
	"DELETE orgs/:orgId/cervello/note/:id": "membro",

	"PUT orgs/:orgId": "amministratore",
	"POST orgs/:orgId/permissions/diff": "amministratore",
	"PUT orgs/:orgId/azienda": "amministratore",
	"POST orgs/:orgId/obiettivi/:id/punto": "amministratore",
	"POST orgs/:orgId/pausa": "amministratore",
	"POST orgs/:orgId/agents": "amministratore",
	"PUT orgs/:orgId/agents/:nome": "amministratore",
	"DELETE orgs/:orgId/agents/:nome": "amministratore",
	"POST orgs/:orgId/agents/:nome/rinomina": "amministratore",
	"GET orgs/:orgId/persone": "amministratore",
	"GET orgs/:orgId/fornitori": "amministratore",
	"PUT orgs/:orgId/fornitori/:id": "amministratore",
	"PUT orgs/:orgId/persone/:utenteId": "amministratore",
	"DELETE orgs/:orgId/persone/:utenteId": "amministratore",
	"POST orgs/:orgId/inviti": "amministratore",
	"DELETE orgs/:orgId/inviti/:id": "amministratore"
});

const RUOLI_ORG = ["lettore", "membro", "amministratore"];

// Gli host ammessi oltre a quelli locali: AI_COMPANY_HOSTS, separati da virgola.
function hostsFrom(text) {
	return String(text ?? "")
		.split(",")
		.map(host => host.trim().toLowerCase())
		.filter(Boolean);
}

// Le sole rotte che ricevono un file (multipart/form-data): caricare un
// documento e sostituirne il file. Il percorso deve combaciare così com'è e
// come lo leggerebbe chiunque dopo (normalizedPath).
const MULTIPART = [
	["POST", /^\/api\/orgs\/[^/]+\/documenti$/],
	["PUT", /^\/api\/orgs\/[^/]+\/documenti\/[^/]+\/file$/]
];

// Il nuovo testo di un documento (PUT documenti/:id/testo): JSON fino ai 2 MB
// di testo dell'archivio (TEXT_MAX), con un limite del corpo tutto suo.
// 6 MB: virgolette, barre, a capo e tabulazioni nel JSON raddoppiano, quindi
// 2 MB di testo arrivano al più a 4 MB, più il margine per l'involucro.
// Solo gli altri caratteri di controllo valgono 6 byte, e in un documento di
// testo non ci sono. Tutte le altre rotte restano a 1 MB.
const TESTO_ROUTE = ["PUT", /^\/api\/orgs\/[^/]+\/documenti\/[^/]+\/testo$/];
const TESTO_JSON_MAX = "6MB";
const JSON_MAX = "1MB";

// La richiesta va a questa rotta: il metodo, e il percorso così com'è e come lo
// leggerebbe chiunque dopo (normalizedPath). Dentro la rotta moleculer-web
// accorcia req.url: vale originalUrl.
function routeIs(req, [method, route]) {
	const url = req.originalUrl ?? req.url;
	return req.method === method && route.test(pathOf(url)) && route.test(normalizedPath(url));
}

function multipartAllowed(req) {
	return MULTIPART.some(route => routeIs(req, route));
}

// Un corpo JSON, come il tipo di base del parser (application/json, con o senza
// parametri); il limite largo solo per il testo dei documenti.
const isJson = req => /^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "");
const isTestoJson = req => isJson(req) && routeIs(req, TESTO_ROUTE);

// Il server ascolta solo in locale, ma una pagina aperta nel browser può comunque
// chiamarlo: Host ferma il rebinding DNS, Origin e Content-Type le richieste da
// altri siti, che farebbero partire un agente. Oltre a 127.0.0.1 e localhost
// sulla porta del server, gli host di AI_COMPANY_HOSTS (dietro un proxy in
// HTTPS: l'origine è https://<host>). Il corpo è JSON, salvo il multipart dei
// caricamenti sulle loro due rotte.
function requestProblem(req, hosts) {
	const port = req.socket.localPort;
	const local = LOCALI.map(name => `${name}:${port}`);
	if (![...local, ...hosts].includes(String(req.headers.host ?? "").toLowerCase()))
		return "Host non ammesso";
	if (req.method === "GET") return null;
	const origins = [
		...local.map(host => `http://${host}`),
		...hosts.map(host => `https://${host}`)
	];
	if (!origins.includes(req.headers.origin)) return "Origine non ammessa";
	const type = req.headers["content-type"] ?? "";
	if (/^application\/json\b/.test(type)) return null;
	if (/^multipart\/form-data\b/.test(type) && multipartAllowed(req)) return null;
	return "Formato non ammesso";
}

// Fuori da 127.0.0.1 e localhost (un host di AI_COMPANY_HOSTS) il cookie viaggia
// solo in HTTPS.
function isSecure(req) {
	const host = String(req.headers.host ?? "").toLowerCase();
	return !LOCALI.some(name => host === name || host.startsWith(`${name}:`));
}

// Il cookie della sessione `token`, o quello che la toglie dal browser (null).
function sessionCookie(req, token) {
	const secure = isSecure(req) ? "; Secure" : "";
	const value = token === null ? "" : token;
	const maxAge = token === null ? 0 : COOKIE_MAX_AGE;
	return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

// Gli errori arrivano da quattro parti: il flusso del task, i servizi dati di
// un'organizzazione, il body parser e moleculer-web. La bacheca li vuole tutti
// come { error } con il codice di sempre.
function describeError(err) {
	if (err instanceof WorkflowError) return [err.status, err.message];
	if (err.type === ORG_MISSING || err.type === ORG_NOT_FOUND) return [err.code, err.message];
	if (err.code === "ENOTFOUND") return [404, err.message];
	if (err.type === "entity.too.large") return [413, "Richiesta troppo grande"];
	if (err.type === "entity.parse.failed") return [400, "JSON non valido"];
	if (err.type === ApiGateway.Errors.ERR_UNABLE_DECODE_PARAM) return [400, "Percorso non valido"];
	if (err.code === 404) return [404, "Non trovato"];
	return [500, "Errore interno"];
}

// Il percorso come lo legge moleculer-web per scegliere la rotta: la query
// comincia dal primo `?` dopo il primo carattere.
function pathOf(url) {
	const query = url.indexOf("?", 1);
	return query === -1 ? url : url.slice(0, query);
}

// Il percorso come potrebbe intenderlo chiunque lo legga dopo: decodificato,
// senza barre doppie, `.` e `..`, in minuscolo.
function normalizedPath(url) {
	let text = pathOf(url);
	for (let round = 0; round < 3; round++) {
		let next;
		try {
			next = decodeURIComponent(text);
		} catch {
			break;
		}
		if (next === text) break;
		text = next;
	}
	return path.posix.normalize(`/${text.replace(/\\/g, "/")}`).toLowerCase();
}

// Ogni scelta sul prefisso /api ignora maiuscole e codifiche: meglio chiedere la
// sessione a un indirizzo in più che lasciarne passare uno verso un'azione.
function isApiPath(url) {
	return pathOf(url).toLowerCase().startsWith("/api") || normalizedPath(url).startsWith("/api");
}

function cookiesOf(req, name) {
	return (req.headers.cookie ?? "")
		.split(";")
		.map(part => part.trim())
		.filter(part => part.startsWith(`${name}=`))
		.map(part => part.slice(name.length + 1));
}

function sendJson(res, status, data) {
	if (res.headersSent) return res.end();
	res.writeHead(status, {
		...SECURITY_HEADERS,
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store"
	});
	res.end(JSON.stringify(data));
}

const sendProblem = (res, status, message) => sendJson(res, status, { error: message });

// Il corpo JSON di una richiesta, se è un oggetto: i campi si prendono uno per uno.
function bodyOf(req) {
	const { body } = req;
	return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

/**
 * Una rotta che risponde da qui e non con un'azione: il metodo `name` del
 * servizio riceve (req, res) e dà i dati della risposta, con lo stato
 * `status`. Un errore va a onError come quelli delle azioni. Il gestore non
 * chiama next() quando riesce: la risposta è già scritta.
 */
function own(name, status = 200) {
	return function ownRoute(req, res, next) {
		Promise.resolve()
			.then(() => this[name](req, res))
			.then(data => sendJson(res, status, data ?? { ok: true }))
			.catch(next);
	};
}

// --- I file dei documenti ---

// I campi di testo del modulo di caricamento; gli altri si ignorano.
const CAMPI_CARICAMENTO = ["titolo", "cartellaId", "tag"];
const LIMITI_CARICAMENTO = {
	// Il limite più largo (i video); un file che non è un video oltre 25 MB si
	// rifiuta alla fine, quando si conosce il nome.
	fileSize: MAX_VIDEO_BYTES,
	fields: 10,
	fieldSize: 64 * 1024,
	parts: 20,
	headerPairs: 20
};

/**
 * Il modulo di un caricamento (multipart/form-data), letto mentre arriva: un
 * solo file, nel campo `file`, al più 25 MB (500 MB un video), e i campi di
 * CAMPI_CARICAMENTO. Il file non si tiene in memoria: si scrive a pezzi in un
 * file temporaneo nella cartella dei documenti di `orgId` (lib/archivio), che
 * da qui si toglie sempre: a errore, a limite superato, a connessione chiusa
 * (e chi chiama lo toglie a lavoro finito, `scarta`). Oltre il limite, o al
 * secondo file, si smette di raccogliere e il resto del corpo si scarta.
 * Restituisce { nomeFile, sorgente, campi } (sorgente = il percorso del temporaneo).
 */
function readUpload(req, orgId) {
	return new Promise((resolve, reject) => {
		if (!/^multipart\/form-data\b/.test(req.headers["content-type"] ?? ""))
			return reject(new WorkflowError(400, "Il file va caricato come multipart/form-data"));
		let busboy;
		try {
			busboy = new Busboy({ headers: req.headers, limits: LIMITI_CARICAMENTO });
		} catch {
			return reject(new WorkflowError(400, "Caricamento non valido"));
		}
		const campi = {};
		let files = 0;
		let caricato = null;
		let temporaneo = null;
		let uscita = null;
		let scrittura = null;
		let finito = false;
		const fail = error => {
			if (finito) return;
			finito = true;
			req.unpipe(busboy);
			req.resume();
			uscita?.destroy();
			scarta(temporaneo);
			reject(error);
		};
		busboy.on("file", (field, stream, filename) => {
			// Un modulo tronco arriva come errore del file: senza ascolto farebbe
			// cadere il programma.
			stream.on("error", () => fail(new WorkflowError(400, "Caricamento non valido")));
			files++;
			if (files > 1) {
				stream.resume();
				return fail(new WorkflowError(400, "Un file per volta"));
			}
			if (field !== "file") return stream.resume();
			const video = VIDEO_FORMATS.includes(formatOf(filename));
			const max = video ? MAX_VIDEO_BYTES : MAX_BYTES;
			const troppo = () =>
				new WorkflowError(
					413,
					video
						? "File troppo grande: al più 500 MB per un video"
						: "File troppo grande: al più 25 MB"
				);
			let aperto;
			try {
				aperto = nuovoCaricamento(ORGS_DIR, orgId);
			} catch (error) {
				stream.resume();
				return fail(error);
			}
			temporaneo = aperto.percorso;
			let totale = 0;
			// Un file che non è un video si ferma ai 25 MB, senza scriverne di più.
			const conta = new Transform({
				transform(chunk, _encoding, done) {
					totale += chunk.length;
					return done(totale > max ? troppo() : null, chunk);
				}
			});
			stream.on("limit", () => fail(troppo()));
			uscita = fs.createWriteStream(null, { fd: aperto.fd });
			scrittura = new Promise(fatto =>
				pipeline(stream, conta, uscita, error => {
					if (error) fail(error instanceof WorkflowError ? error : badUpload());
					else caricato = { nomeFile: filename, sorgente: aperto.percorso };
					fatto();
				})
			);
			return undefined;
		});
		busboy.on("field", (name, value) => {
			if (CAMPI_CARICAMENTO.includes(name)) campi[name] = value;
		});
		busboy.on("error", () => fail(badUpload()));
		busboy.on("finish", () => {
			if (finito) return;
			// Il file può non essere ancora tutto sul disco: si aspetta la scrittura.
			Promise.resolve(scrittura).then(() => {
				if (finito) return;
				if (!caricato) return fail(new WorkflowError(400, "Manca il file"));
				finito = true;
				return resolve({ ...caricato, campi });
			});
		});
		// Un caricamento interrotto: busboy non finirebbe mai.
		req.on("close", () => {
			if (!req.complete) fail(new WorkflowError(400, "Caricamento interrotto"));
		});
		req.pipe(busboy);
	});
}

const badUpload = () => new WorkflowError(400, "Caricamento non valido");

// Toglie il file temporaneo di un caricamento (se c'è): mai un errore.
function scarta(percorso) {
	if (percorso) fs.rmSync(percorso, { force: true });
}

const TESTO = "text/plain; charset=utf-8";
// Solo questi formati si aprono nel browser, con questo tipo; tutto il resto
// (HTML, SVG, script…) si scarica soltanto, come application/octet-stream.
const ANTEPRIME = Object.freeze({
	md: TESTO,
	txt: TESTO,
	csv: TESTO,
	json: TESTO,
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	pdf: "application/pdf",
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm"
});
// Il file di un documento non carica nulla e si incornicia solo nella bacheca
// stessa (l'anteprima del PDF): solo qui, al posto di quella generale.
const CSP_FILE = "default-src 'none'; frame-ancestors 'self'";

// Il nome per Content-Disposition (RFC 5987): anche ' ( ) * codificati.
function encodeFileName(name) {
	return encodeURIComponent(name).replace(
		/['()*]/g,
		char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
	);
}

// ?scarica=1 (o qualunque valore che non sia 0): il file si scarica.
function wantsDownload(value) {
	return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

/**
 * L'intervallo di un `Range: bytes=a-b` su un file di `size` byte: { start, end }
 * (estremi compresi), "fuori" se non cade nel file (416), o null se l'intestazione
 * non c'è o non si capisce (un solo intervallo si serve: altrimenti tutto il file).
 */
function rangeOf(header, size) {
	const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
	if (!match || (!match[1] && !match[2])) return null;
	// `bytes=-N`: gli ultimi N byte.
	if (!match[1]) {
		const ultimi = Number(match[2]);
		if (ultimi === 0 || size === 0) return "fuori";
		return { start: Math.max(0, size - ultimi), end: size - 1 };
	}
	const start = Number(match[1]);
	// Un estremo finale prima dell'iniziale non è un intervallo: si ignora.
	if (match[2] && Number(match[2]) < start) return null;
	if (start >= size) return "fuori";
	return { start, end: match[2] ? Math.min(Number(match[2]), size - 1) : size - 1 };
}

// Il file di un documento, aperto senza seguire link: deve essere un file vero.
async function openDocumentFile(file) {
	let handle;
	try {
		handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		const stat = await handle.stat();
		if (!stat.isFile()) throw new Error("non è un file");
		return { handle, size: stat.size };
	} catch {
		await handle?.close().catch(() => {});
		throw new WorkflowError(404, "Documento non trovato");
	}
}

// Quali campi di ogni evento del broker arrivano alla bacheca, e di quale
// organizzazione è l'evento: lo riceve solo chi ci sta.
const STREAMED = {
	"ai.task.changed": ["task", ["orgId", "id"], "orgId"],
	"ai.activity": [
		"activity",
		["runId", "orgId", "taskId", "agente", "at", "kind", "text"],
		"orgId"
	],
	"ai.agent.changed": ["agent", ["orgId", "nome"], "orgId"],
	"ai.org.changed": ["org", ["id"], "id"],
	"ai.documenti.changed": ["documenti", ["orgId"], "orgId"],
	"ai.pubblicazioni.changed": ["pubblicazioni", ["orgId"], "orgId"],
	"ai.cervello.changed": ["cervello", ["orgId"], "orgId"],
	// Le AI collegate: un'organizzazione che ne accende o spegne una, o la
	// verifica del recinto di Codex finita (senza organizzazione: la vede il
	// proprietario, che l'ha lanciata).
	"ai.fornitori.changed": ["fornitori", ["orgId", "verifica"], "orgId"]
};

function onError(req, res, err) {
	const [status, message] = describeError(err);
	if (status === 500) this.logger.error(err);
	sendProblem(res, status, message);
}

// Il controllo di ogni rotta: il livello della tabella, la sessione, il ruolo
// nell'organizzazione del percorso. L'orgId controllato è quello che arriva
// all'azione: moleculer-web mette i parametri del percorso sopra corpo e query.
async function onBeforeCall(ctx, route, req, res, alias) {
	const key = `${alias.method} ${alias.path}`;
	const livelli = route.opts.livelli ?? {};
	const livello = Object.hasOwn(livelli, key) ? livelli[key] : undefined;
	if (livello === undefined) throw new WorkflowError(403, PERMESSI);
	if (livello === "pubblico") return;
	const sessione = await this.sessionOf(req);
	if (!sessione) throw new WorkflowError(401, ACCEDI);
	const { utente } = sessione;
	ctx.meta.utente = { id: utente.id, nome: utente.nome, proprietario: utente.proprietario };
	if (!allowed(livello, sessione, req.$params?.orgId)) throw new WorkflowError(403, PERMESSI);
}

function allowed(livello, { utente, ruoli }, orgId) {
	if (livello === "sessione") return true;
	if (utente.proprietario) return livello === "proprietario" || RUOLI_ORG.includes(livello);
	if (!RUOLI_ORG.includes(livello)) return false;
	return (
		typeof orgId === "string" && Object.hasOwn(ruoli, orgId) && atLeast(ruoli[orgId], livello)
	);
}

module.exports = {
	name: "api",
	mixins: [ApiGateway],

	// Il server apre la porta solo quando le azioni che inoltra esistono: prima,
	// una richiesta all'avvio darebbe «Non trovato». Nessuno di loro aspetta l'api.
	dependencies: ["tasks", "orgs", "agents", "accesso", "documenti", "pubblicazioni", "cervello"],

	settings: {
		port: Number(process.env.AI_COMPANY_PORT ?? 4700),
		ip: "127.0.0.1",
		// Ogni quanti ms lo stream degli aggiornamenti riceve un commento `: ping`
		// e ricontrolla la sessione di ogni stream aperto.
		pingMs: 25 * 1000,
		// Gli host ammessi oltre a quelli locali; null: AI_COMPANY_HOSTS.
		hosts: null,

		routes: [
			{
				path: "/api",
				// path-to-regexp di base ignora le maiuscole: /API/orgs arriverebbe
				// alle azioni. Le rotte rispondono solo al percorso scritto così.
				pathToRegexpOptions: { sensitive: true },
				mappingPolicy: "restrict",
				autoAliases: false,
				livelli: LIVELLI,
				aliases: {
					"GET accesso/stato": own("statoAccesso"),
					"POST accesso/proprietario": own("creaProprietario", 201),
					"POST accesso/entra": own("entra"),
					"POST accesso/esci": own("esci"),
					"GET accesso/invito/:token": own("invito"),
					"POST accesso/invito/:token": own("accetta"),

					"GET me": own("me"),
					"POST me/esci-ovunque": own("esciOvunque"),
					"PUT me/nome": own("cambiaNome"),
					"PUT me/password": own("cambiaPassword"),
					"GET events": function openEventStream(req, res, next) {
						this.openStream(req, res).catch(next);
					},
					"GET orgs": own("listOrgs"),
					"GET riepilogo": own("riepilogo"),
					"GET plugins": "orgs.plugins",
					"GET models": "agents.models",

					"POST orgs": "orgs.create",
					"DELETE orgs/:orgId": own("eliminaOrg"),
					// Consuma la quota ChatGPT e dura minuti: 202, poi l'evento.
					"POST fornitori/codex/verifica-recinto": "fornitori.verificaRecinto",
					"POST utenti/:utenteId/link-password": own("linkPassword", 201),

					"GET orgs/:orgId": "orgs.get",
					"GET orgs/:orgId/azienda": "orgs.azienda",
					"GET orgs/:orgId/dashboard": "tasks.dashboard",
					"GET orgs/:orgId/tasks": "tasks.list",
					"GET orgs/:orgId/tasks/:id": "tasks.get",
					"GET orgs/:orgId/tasks/:id/runs": "tasks.runs",
					"GET orgs/:orgId/tasks/:id/deliverables/:file": "tasks.deliverable",
					"GET orgs/:orgId/agents": "agents.list",
					"GET orgs/:orgId/agents/:nome": "agents.get",
					"GET orgs/:orgId/organigramma": "agents.organigramma",
					"GET orgs/:orgId/documenti": "documenti.list",
					"GET orgs/:orgId/documenti/:id": "documenti.get",
					"GET orgs/:orgId/documenti/:id/file": function serveFile(req, res, next) {
						this.serveDocumento(req, res).catch(next);
					},
					"GET orgs/:orgId/pubblicazioni": "pubblicazioni.list",
					"GET orgs/:orgId/pubblicazioni/:id": "pubblicazioni.get",
					"GET orgs/:orgId/pubblicazioni/:id/grafiche.zip": function serveZip(
						req,
						res,
						next
					) {
						this.servePubblicazioneZip(req, res).catch(next);
					},
					"GET orgs/:orgId/cervello": "cervello.argomenti",
					"GET orgs/:orgId/cervello/note": "cervello.elenco",
					"GET orgs/:orgId/cervello/note/:id": "cervello.get",
					"GET orgs/:orgId/cervello/mappa": "cervello.mappa",

					"POST orgs/:orgId/tasks": "tasks.create",
					"PATCH orgs/:orgId/tasks/:id": "tasks.update",
					"DELETE orgs/:orgId/tasks/:id": "tasks.remove",
					"POST orgs/:orgId/tasks/:id/move": "tasks.move",
					"POST orgs/:orgId/tasks/:id/attese/:attesaId/pronta": "tasks.pronta",
					"POST orgs/:orgId/tasks/:id/confirm": "tasks.confirm",
					"POST orgs/:orgId/tasks/:id/changes": "tasks.changes",
					"POST orgs/:orgId/tasks/:id/retry": "tasks.retry",
					"POST orgs/:orgId/tasks/:id/stop": "tasks.stop",
					"POST orgs/:orgId/documenti": own("caricaDocumento", 201),
					"PATCH orgs/:orgId/documenti/:id": "documenti.update",
					"PUT orgs/:orgId/documenti/:id/testo": "documenti.writeText",
					"PUT orgs/:orgId/documenti/:id/file": own("sostituisciDocumento"),
					"DELETE orgs/:orgId/documenti/:id": "documenti.remove",
					"POST orgs/:orgId/cartelle": "documenti.createFolder",
					"PATCH orgs/:orgId/cartelle/:id": "documenti.updateFolder",
					"DELETE orgs/:orgId/cartelle/:id": "documenti.removeFolder",
					"POST orgs/:orgId/pubblicazioni": "pubblicazioni.create",
					"PATCH orgs/:orgId/pubblicazioni/:id": "pubblicazioni.update",
					"PUT orgs/:orgId/pubblicazioni/:id/grafiche": "pubblicazioni.setGrafiche",
					"POST orgs/:orgId/pubblicazioni/:id/pubblicato":
						"pubblicazioni.segnaPubblicato",
					"DELETE orgs/:orgId/pubblicazioni/:id/pubblicato":
						"pubblicazioni.annullaPubblicato",
					"POST orgs/:orgId/pubblicazioni/:id/chiedi-grafica":
						"pubblicazioni.chiediGrafica",
					"DELETE orgs/:orgId/pubblicazioni/:id": "pubblicazioni.remove",
					"PATCH orgs/:orgId/campagne/:id": "pubblicazioni.renameCampagna",
					"DELETE orgs/:orgId/campagne/:id": "pubblicazioni.removeCampagna",
					"POST orgs/:orgId/cervello/note": "cervello.create",
					"PATCH orgs/:orgId/cervello/note/:id": "cervello.update",
					"POST orgs/:orgId/cervello/note/:id/applica": "cervello.applica",
					"DELETE orgs/:orgId/cervello/note/:id": "cervello.remove",

					"PUT orgs/:orgId": "orgs.update",
					"POST orgs/:orgId/permissions/diff": "orgs.diff",
					"PUT orgs/:orgId/azienda": "orgs.saveAzienda",
					"POST orgs/:orgId/obiettivi/:id/punto": "tasks.punto",
					"POST orgs/:orgId/pausa": "tasks.pausa",
					"POST orgs/:orgId/agents": "agents.create",
					"PUT orgs/:orgId/agents/:nome": "agents.update",
					"DELETE orgs/:orgId/agents/:nome": "agents.remove",
					"POST orgs/:orgId/agents/:nome/rinomina": "agents.rinomina",
					"GET orgs/:orgId/persone": own("persone"),
					"GET orgs/:orgId/fornitori": "fornitori.list",
					"PUT orgs/:orgId/fornitori/:id": "fornitori.update",
					"PUT orgs/:orgId/persone/:utenteId": own("cambiaRuolo"),
					"DELETE orgs/:orgId/persone/:utenteId": own("togli"),
					"POST orgs/:orgId/inviti": own("invita", 201),
					"DELETE orgs/:orgId/inviti/:id": own("annullaInvito")
				},
				onBeforeCall,
				bodyParsers: {
					json: {
						strict: false,
						limit: JSON_MAX,
						type: req => !isTestoJson(req) && isJson(req)
					}
				},
				// Il testo dei documenti, con il suo limite: le due condizioni non si
				// sovrappongono, e un corpo già letto non si rilegge.
				use: [
					ApiGateway.bodyParser.json({
						strict: false,
						limit: TESTO_JSON_MAX,
						type: isTestoJson
					})
				],
				onError,
				// La bacheca chiede lo stato ogni 3 s: una riga per richiesta
				// coprirebbe gli errori veri.
				logging: false
			}
		],

		onError,
		log4XXResponses: false,

		// Il build dell'app React (web/): `npm start` lo rifà ogni volta.
		assets: {
			folder: path.join(__dirname, "..", "..", "web", "dist"),
			options: {}
		}
	},

	events: {
		...Object.fromEntries(
			Object.entries(STREAMED).map(([name, [event, fields, orgField]]) => [
				name,
				function broadcastChange(ctx) {
					this.broadcast(
						event,
						Object.fromEntries(fields.map(key => [key, ctx.params[key]])),
						ctx.params[orgField]
					);
				}
			])
		),

		// Sessioni chiuse o iscrizioni cambiate (servizio accesso): gli stream di
		// quell'utente trattengono gli eventi finché la sessione non si è riletta,
		// poi mandano quelli che può ancora vedere, o si chiudono. Chi è stato
		// tolto da un'organizzazione non ne riceve più nulla nemmeno nel frattempo.
		"ai.accesso.changed"(ctx) {
			const { utenteId, orgId } = ctx.params ?? {};
			const mine = stream => !utenteId || stream.utente.id === utenteId;
			for (const stream of this.streams.values()) {
				if (!mine(stream)) continue;
				stream.attesa ??= [];
				if (typeof orgId === "string") delete stream.ruoli[orgId];
			}
			return this.refreshStreams(mine);
		}
	},

	created() {
		// Ogni stream aperto: la risposta → { token, utente, ruoli, versione,
		// attesa, perse }; `attesa` (gli eventi trattenuti) è null se lo stream manda.
		this.streams = new Map();
		this.hosts = this.settings.hosts ?? hostsFrom(process.env.AI_COMPANY_HOSTS);
	},

	async started() {
		const { port } = this.server.address();

		// Un commento ogni tanto: tiene vivo lo stream dove un proxy o il browser
		// chiuderebbero una connessione muta, e fa scoprire presto quelle cadute.
		// Intanto ogni stream ricontrolla la sua sessione.
		this.pingTimer = setInterval(() => {
			this.writeToStreams(": ping\n\n");
			this.refreshStreams(() => true);
		}, this.settings.pingMs);
		this.pingTimer.unref();

		// Finché non c'è un utente, il link per creare il proprietario. Il codice
		// lo tiene il servizio accesso; nessuna rotta lo dà.
		await this.waitForServices(["accesso"], 0, 10);
		const codice = await this.broker.call("accesso.codiceAvvio");
		if (codice)
			this.logger.info(
				`Crea il proprietario: http://127.0.0.1:${port}/crea-proprietario?codice=${codice}`
			);
	},

	// I gestori di `stopped` girano in ordine inverso: questo prima di quello del
	// gateway, il cui server.close() aspetterebbe per sempre una connessione aperta.
	stopped() {
		clearInterval(this.pingTimer);
		for (const res of this.streams.keys()) res.destroy();
		this.streams.clear();
		// Anche le connessioni a riposo (il browser ne tiene di scorta, mai usate):
		// server.close() le aspetta per un minuto, e intanto un browser che le
		// riusa dopo un riavvio parla con il vecchio server, che non manda più
		// eventi, invece che con quello nuovo.
		this.server?.closeAllConnections?.();
	},

	methods: {
		/**
		 * La sessione del cookie, una volta per richiesta: { utente, ruoli } o
		 * null. Il token valido resta in `req.$token`, per «Esci», il cambio di
		 * password e lo stream.
		 */
		sessionOf(req) {
			req.$sessione ??= this.resolveSession(req);
			return req.$sessione;
		},

		async resolveSession(req) {
			const tokens = cookiesOf(req, COOKIE)
				.filter(value => TOKEN.test(value))
				.slice(0, COOKIE_TENTATIVI);
			req.$token = tokens[0] ?? null;
			for (const token of tokens) {
				const sessione = await this.broker.call("accesso.sessione", { token });
				if (sessione) {
					req.$token = token;
					req.$rinnova = sessione.rinnovata === true;
					return sessione;
				}
			}
			return null;
		},

		// La sessione si è appena usata (usataAt è andato avanti): il cookie
		// riparte con la sua vita intera, altrimenti il browser lo butterebbe 30
		// giorni dopo l'accesso anche a chi entra ogni giorno. Solo prima che
		// partano gli header: lo stream lo riceve quando si apre, mai dopo.
		renewCookie(req, res) {
			if (req.$rinnova && req.$token && !res.headersSent)
				res.setHeader("Set-Cookie", sessionCookie(req, req.$token));
		},

		// L'utente della sessione verificata: le azioni per conto di qualcuno
		// (chi invita, chi chiede un link) lo prendono da qui, mai dal corpo.
		async utenteOf(req) {
			const sessione = await this.sessionOf(req);
			if (!sessione) throw new WorkflowError(401, ACCEDI);
			return sessione.utente;
		},

		// --- Accesso, senza sessione ---

		async statoAccesso(req, res) {
			const { proprietario } = await this.broker.call("accesso.stato");
			const sessione = await this.sessionOf(req);
			this.renewCookie(req, res);
			return { proprietario, utente: sessione?.utente ?? null };
		},

		async creaProprietario(req, res) {
			const { codice, nome, email, password } = bodyOf(req);
			const { token, utente } = await this.broker.call("accesso.creaProprietario", {
				codice,
				nome,
				email,
				password
			});
			res.setHeader("Set-Cookie", sessionCookie(req, token));
			return { utente };
		},

		async entra(req, res) {
			const { email, password } = bodyOf(req);
			const { token, utente } = await this.broker.call("accesso.entra", { email, password });
			res.setHeader("Set-Cookie", sessionCookie(req, token));
			return { utente };
		},

		async esci(req, res) {
			await this.sessionOf(req);
			if (req.$token) await this.broker.call("accesso.esci", { token: req.$token });
			res.setHeader("Set-Cookie", sessionCookie(req, null));
			return { ok: true };
		},

		invito(req) {
			return this.broker.call("accesso.invito", { token: req.$params.token });
		},

		// Chi ha già una sessione dello stesso account entra con quella: allora il
		// token è null e il cookie resta. `sessioneUtenteId` viene solo dal cookie.
		async accetta(req, res) {
			const { nome, password } = bodyOf(req);
			const sessione = await this.sessionOf(req);
			const { token, utente } = await this.broker.call("accesso.accetta", {
				token: req.$params.token,
				nome,
				password,
				sessioneUtenteId: sessione ? sessione.utente.id : null
			});
			if (token) res.setHeader("Set-Cookie", sessionCookie(req, token));
			return { utente };
		},

		// --- L'utente della sessione ---

		async me(req) {
			const { utente, ruoli } = await this.sessionOf(req);
			return { utente, ruoli };
		},

		async esciOvunque(req, res) {
			const utente = await this.utenteOf(req);
			await this.broker.call("accesso.esciOvunque", { utenteId: utente.id });
			res.setHeader("Set-Cookie", sessionCookie(req, null));
			return { ok: true };
		},

		async cambiaNome(req) {
			const utente = await this.utenteOf(req);
			const { nome } = bodyOf(req);
			return {
				utente: await this.broker.call("accesso.cambiaNome", { utenteId: utente.id, nome })
			};
		},

		// La sessione da cui si cambia la password resta aperta: tutte le altre no.
		async cambiaPassword(req) {
			const utente = await this.utenteOf(req);
			const { attuale, nuova } = bodyOf(req);
			await this.broker.call("accesso.cambiaPassword", {
				utenteId: utente.id,
				attuale,
				nuova,
				tokenCorrente: req.$token
			});
			return { ok: true };
		},

		// Le organizzazioni dell'utente; il proprietario le vede tutte.
		async listOrgs(req) {
			const { utente, ruoli } = await this.sessionOf(req);
			const orgs = await req.$ctx.call("tasks.listOrgs");
			return utente.proprietario ? orgs : orgs.filter(org => Object.hasOwn(ruoli, org.id));
		},

		// Per la barra dei menu e le notifiche dell'app del Mac: di ogni
		// organizzazione dell'utente (il proprietario: tutte, da amministratore)
		// cosa aspetta una decisione, cosa è in errore, quanti giri sono partiti.
		async riepilogo(req) {
			const { utente, ruoli } = await this.sessionOf(req);
			const orgs = await req.$ctx.call("tasks.riepilogo", {
				orgIds: utente.proprietario ? null : Object.keys(ruoli)
			});
			return {
				orgs: orgs.map(({ id, nome, ...resto }) => ({
					id,
					nome,
					ruolo: utente.proprietario ? "amministratore" : ruoli[id],
					...resto
				}))
			};
		},

		// --- Eliminare un'organizzazione (proprietario) ---

		// Come un'azione, ma con l'attesa lunga: l'utente passa nel meta, come
		// lo mette onBeforeCall.
		async eliminaOrg(req) {
			const { id, nome, proprietario } = await this.utenteOf(req);
			const { conferma } = bodyOf(req);
			return this.broker.call(
				"orgs.remove",
				{ orgId: req.$params.orgId, conferma },
				{ timeout: ELIMINA_ATTESA, meta: { utente: { id, nome, proprietario } } }
			);
		},

		// --- Persone (amministratore) e link della password (proprietario) ---

		persone(req) {
			return this.broker.call("accesso.persone", { orgId: req.$params.orgId });
		},

		async invita(req) {
			const utente = await this.utenteOf(req);
			const { email, ruolo } = bodyOf(req);
			return this.broker.call("accesso.invita", {
				orgId: req.$params.orgId,
				email,
				ruolo,
				daUtenteId: utente.id
			});
		},

		annullaInvito(req) {
			const { orgId, id } = req.$params;
			return this.broker.call("accesso.annullaInvito", { orgId, id });
		},

		cambiaRuolo(req) {
			const { orgId, utenteId } = req.$params;
			const { ruolo } = bodyOf(req);
			return this.broker.call("accesso.cambiaRuolo", { orgId, utenteId, ruolo });
		},

		togli(req) {
			const { orgId, utenteId } = req.$params;
			return this.broker.call("accesso.togli", { orgId, utenteId });
		},

		async linkPassword(req) {
			const utente = await this.utenteOf(req);
			return this.broker.call("accesso.linkPassword", {
				utenteId: req.$params.utenteId,
				daUtenteId: utente.id
			});
		},

		// --- I documenti: il file, il caricamento, la sostituzione ---

		// Il file in stream, con il tipo e la disposizione decisi dal formato
		// (ANTEPRIME): il percorso lo dà il servizio documenti, mai la richiesta.
		// Prima degli header un errore va a onError; dopo, la risposta si chiude.
		async serveDocumento(req, res) {
			const { orgId, id, scarica } = req.$params;
			const { documento, percorso } = await req.$ctx.call("documenti.file", { orgId, id });
			const { handle, size } = await openDocumentFile(percorso);
			const tipo = Object.hasOwn(ANTEPRIME, documento.formato)
				? ANTEPRIME[documento.formato]
				: null;
			const disposizione = tipo && !wantsDownload(scarica) ? "inline" : "attachment";
			// Il player di un video chiede il file a intervalli (Range).
			const video = VIDEO_FORMATS.includes(documento.formato);
			const headers = {
				...SECURITY_HEADERS,
				"Content-Security-Policy": CSP_FILE,
				"X-Content-Type-Options": "nosniff",
				"Content-Type": tipo ?? "application/octet-stream",
				"Content-Disposition": `${disposizione}; filename*=UTF-8''${encodeFileName(documento.file)}`,
				"Cache-Control": "no-store",
				...(video ? { "Accept-Ranges": "bytes" } : {})
			};
			const range = video ? rangeOf(req.headers?.range, size) : null;
			if (range === "fuori") {
				await handle.close().catch(() => {});
				res.writeHead(416, {
					...headers,
					"Content-Range": `bytes */${size}`,
					"Content-Length": 0
				});
				return res.end();
			}
			if (range) {
				res.writeHead(206, {
					...headers,
					"Content-Range": `bytes ${range.start}-${range.end}/${size}`,
					"Content-Length": range.end - range.start + 1
				});
				return pipeline(handle.createReadStream(range), res, () => {});
			}
			res.writeHead(200, { ...headers, "Content-Length": size });
			return pipeline(handle.createReadStream(), res, () => {});
		},

		// POST documenti: il file del modulo, a nome dell'utente della sessione
		// (lo prende il servizio da ctx.meta.utente, messo da onBeforeCall).
		async caricaDocumento(req) {
			const { nomeFile, sorgente, campi } = await readUpload(req, req.$params.orgId);
			try {
				// Copiare e calcolare l'impronta di 500 MB può durare più di
				// requestTimeout: senza limite, l'utente non vede un errore per un
				// documento che poi nasce lo stesso.
				return await req.$ctx.call(
					"documenti.create",
					{
						orgId: req.$params.orgId,
						nomeFile,
						sorgente,
						titolo: campi.titolo,
						cartellaId: campi.cartellaId,
						tag: campi.tag
					},
					{ timeout: 0 }
				);
			} finally {
				scarta(sorgente);
			}
		},

		// PUT documenti/:id/file: il file nuovo al posto di quello di prima.
		async sostituisciDocumento(req) {
			const { orgId, id } = req.$params;
			const { nomeFile, sorgente } = await readUpload(req, orgId);
			try {
				return await req.$ctx.call(
					"documenti.replaceFile",
					{ orgId, id, nomeFile, sorgente },
					{ timeout: 0 }
				);
			} finally {
				scarta(sorgente);
			}
		},

		// --- Le pubblicazioni: lo zip delle grafiche ---

		// «Scarica tutte»: le grafiche dell'uscita in uno zip senza compressione,
		// scritto a pezzi mentre si legge (lib/zip), con i file numerati per
		// posizione; i file li sceglie il servizio pubblicazioni, mai la
		// richiesta. Nessuna azione resta aperta mentre lo zip si scrive: venti
		// video non hanno il limite di requestTimeout. Prima degli header un errore
		// va a onError; dopo, la risposta si chiude soltanto (anche quando il
		// browser interrompe lo scaricamento).
		async servePubblicazioneZip(req, res) {
			const { orgId, id } = req.$params;
			const { nome, voci } = await req.$ctx.call("pubblicazioni.zip", { orgId, id });
			try {
				await writeZip(res, voci, {
					prima: dimensione =>
						res.writeHead(200, {
							...SECURITY_HEADERS,
							"Content-Security-Policy": CSP_FILE,
							"Content-Type": "application/zip",
							"Content-Disposition": `attachment; filename*=UTF-8''${encodeFileName(nome)}`,
							"Content-Length": dimensione,
							"Cache-Control": "no-store"
						})
				});
			} catch (error) {
				if (!res.headersSent) throw error;
				res.destroy();
			}
		},

		// --- Lo stream degli aggiornamenti ---

		// Lo stream resta aperto: la risposta la scrive questa funzione e il gateway
		// non la chiude (la promessa dell'alias non si risolve mai, di proposito).
		// Tiene la sessione da cui è nato: manda solo gli eventi delle
		// organizzazioni dell'utente, e si chiude quando la sessione non vale più.
		async openStream(req, res) {
			const { utente, ruoli } = await this.sessionOf(req);
			// Nessun timeout del server deve tagliare uno stream muto.
			req.socket.setTimeout(0);
			req.socket.setNoDelay(true);
			res.writeHead(200, {
				...SECURITY_HEADERS,
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache",
				Connection: "keep-alive"
			});
			res.flushHeaders();
			// Fra la sessione letta qui sopra e questo punto può essere arrivato un
			// ai.accesso.changed (un'organizzazione tolta, la sessione chiusa) che
			// lo stream non ha visto: nasce in attesa e rilegge subito la sessione.
			const stream = {
				token: req.$token,
				utente,
				ruoli: { ...ruoli },
				versione: 0,
				attesa: [],
				perse: false
			};
			this.streams.set(res, stream);
			res.on("error", () => {});
			res.on("close", () => this.streams.delete(res));
			await this.refreshStream(res, stream);
		},

		// Il proprietario vede ogni organizzazione, anche una nata dopo lo stream.
		canSee(stream, orgId) {
			if (stream.utente.proprietario) return true;
			return typeof orgId === "string" && Object.hasOwn(stream.ruoli, orgId);
		},

		// L'evento di un'organizzazione: a chi la vede, o in attesa negli stream
		// che si stanno ricontrollando.
		broadcast(event, data, orgId) {
			const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
			for (const [res, stream] of this.open()) {
				if (stream.attesa) {
					if (stream.attesa.length < ATTESA_MAX) stream.attesa.push({ text, orgId });
					else stream.perse = true;
				} else if (this.canSee(stream, orgId)) res.write(text);
			}
		},

		// Il ping: a tutti gli stream, anche a quelli in attesa.
		writeToStreams(text) {
			for (const [res] of this.open()) res.write(text);
		},

		// Gli stream ancora aperti; quelli chiusi escono dall'elenco.
		*open() {
			for (const [res, stream] of this.streams) {
				if (res.writableEnded || res.destroyed) this.streams.delete(res);
				else yield [res, stream];
			}
		},

		// Rilegge la sessione degli stream scelti: chi non ce l'ha più si chiude,
		// gli altri prendono i ruoli di adesso. Vale solo la lettura più recente
		// di ogni stream; un errore chiude lo stream (il browser si ricollega).
		refreshStreams(which) {
			return Promise.all(
				[...this.streams]
					.filter(([, stream]) => which(stream))
					.map(([res, stream]) => this.refreshStream(res, stream))
			);
		},

		async refreshStream(res, stream) {
			const versione = ++stream.versione;
			let sessione;
			try {
				sessione = await this.broker.call("accesso.sessione", { token: stream.token });
			} catch (err) {
				this.logger.warn(`Stream chiuso: sessione non verificata (${err.message})`);
				sessione = null;
			}
			if (versione !== stream.versione) return;
			if (!sessione || stream.perse) {
				this.streams.delete(res);
				res.end();
				return;
			}
			stream.utente = sessione.utente;
			stream.ruoli = { ...sessione.ruoli };
			const attesa = stream.attesa ?? [];
			stream.attesa = null;
			for (const { text, orgId } of attesa) if (this.canSee(stream, orgId)) res.write(text);
		},

		// Né una rotta né un file: gli indirizzi dell'app (/o/qrevely/tasks/…)
		// danno la pagina, che sceglie da sé cosa mostrare. Un file che manca
		// (ha un'estensione) resta un 404, come ogni altro metodo.
		notRouted(req, res, err) {
			if (err) return onError.call(this, req, res, err);
			const url = pathOf(req.originalUrl ?? req.url);
			const page =
				["GET", "HEAD"].includes(req.method) &&
				!isApiPath(url) &&
				!path.posix.basename(url).includes(".");
			if (!page) return sendProblem(res, 404, "Non trovato");
			req.url = "/index.html";
			return this.serve(req, res, () => sendProblem(res, 404, "Non trovato"));
		},

		// Ogni richiesta passa di qui, anche i file statici, che non attraversano
		// i middleware delle rotte. Prima Host, Origin e Content-Type, poi la
		// sessione per tutto ciò che moleculer-web manderebbe alla rotta /api,
		// salvo le rotte pubbliche dell'accesso. Il ruolo lo controlla onBeforeCall.
		async httpHandler(req, res) {
			for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
				res.setHeader(name, value);
			}
			const problem = requestProblem(req, this.hosts);
			if (problem) return sendProblem(res, 403, problem);
			if (isApiPath(req.url) && !PUBBLICI.test(pathOf(req.url))) {
				let sessione;
				try {
					sessione = await this.sessionOf(req);
				} catch (err) {
					return onError.call(this, req, res, err);
				}
				if (!sessione) return sendProblem(res, 401, ACCEDI);
				this.renewCookie(req, res);
			}
			return ApiGateway.methods.httpHandler.call(this, req, res, err =>
				this.notRouted(req, res, err)
			);
		}
	}
};
