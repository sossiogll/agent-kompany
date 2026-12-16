"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseDocument, splitFrontmatter } = require("./document");

const TASK_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const DOCUMENT_FILE = /^[a-z0-9][a-z0-9-]{0,80}\.md$/;
const FASI = ["backlog", "da-fare", "in-lavorazione", "da-confermare", "fatto"];
const TAG = /(^|\s)@([\p{L}\p{N}_-]+)/u;
const DOCUMENT_LINE = /^- \[( |x)\] (\S+) — (.*)$/;
// In consegna il dipendente salva i documenti per l'archivio in
// deliverables/documenti/, con accanto deliverables/documenti.json (titoli, tag,
// cartelle). Qui e non in lib/archivio: anche il flusso e i prompt li usano, e
// l'archivio carica il flusso.
const STAGING_DIR = "documenti";
const MANIFEST_FILE = "documenti.json";
// I formati video dell'archivio (fino a 500 MB, lib/archivio): qui perché anche
// lib/pubblicazioni-import li usa, e l'archivio carica il flusso.
const VIDEO_FORMATS = Object.freeze(["mp4", "mov", "webm"]);

function notFound(what) {
	const error = new Error(`${what} non trovato`);
	error.code = "ENOTFOUND";
	return error;
}

function assertId(id, what) {
	if (typeof id !== "string" || !TASK_ID.test(id)) throw notFound(what);
}

function orgDir(aiRoot, orgId) {
	assertId(orgId, "Organizzazione");
	return path.join(aiRoot, orgId);
}

function taskDir(aiRoot, orgId, id) {
	assertId(id, "Task");
	return path.join(orgDir(aiRoot, orgId), "tasks", id);
}

// La cartella dei documenti dell'archivio: documenti/<id>/<file> e indice.md.
function documentiDir(aiRoot, orgId) {
	return path.join(orgDir(aiRoot, orgId), "documenti");
}

function loadOrg(aiRoot, orgId) {
	const file = path.join(orgDir(aiRoot, orgId), "org.json");
	if (!fs.existsSync(file)) throw notFound("Organizzazione");
	const org = JSON.parse(fs.readFileSync(file, "utf8"));
	return {
		id: orgId,
		name: org.name,
		read: org.read ?? [],
		domains: org.domains ?? [],
		credentials: org.credentials ?? [],
		plugin: org.plugin
	};
}

function listOrgs(aiRoot) {
	return fs
		.readdirSync(aiRoot, { withFileTypes: true })
		.filter(entry => entry.isDirectory() && TASK_ID.test(entry.name))
		.filter(entry => fs.existsSync(path.join(aiRoot, entry.name, "org.json")))
		.map(entry => ({ id: entry.name, name: loadOrg(aiRoot, entry.name).name }));
}

function listAgents(aiRoot, orgId) {
	const dir = path.join(orgDir(aiRoot, orgId), "agents");
	return fs
		.readdirSync(dir)
		.filter(name => name.endsWith(".md"))
		.sort()
		.map(name => {
			const { meta, body } = splitFrontmatter(fs.readFileSync(path.join(dir, name), "utf8"));
			return {
				nome: meta.nome,
				ruolo: meta.ruolo,
				skill: meta.skill ?? [],
				body: body.trim()
			};
		})
		.filter(agent => agent.nome);
}

function titleOf(richiesta) {
	const firstLine = String(richiesta).trim().split("\n")[0];
	const title = firstLine.replace(TAG, "$1").trim().slice(0, 80).trim();
	return title || "Task";
}

function parseDocuments(text) {
	return String(text ?? "")
		.split("\n")
		.flatMap(line => {
			const match = line.match(DOCUMENT_LINE);
			return match ? [{ file: match[2], titolo: match[3], scelto: match[1] === "x" }] : [];
		});
}

function isRealDir(dir) {
	return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

// Una cartella che il programma prepara accanto a un giro (work/.tmp,
// deliverables/documenti/) sta dove l'agente scrive: fra un giro e l'altro può
// essere diventata un collegamento o un file. Il programma, fuori dal recinto,
// la vuole vera: quello che c'è al suo posto si toglie (di un collegamento si
// toglie il collegamento, non quello a cui punta) e la cartella si rifà.
function cartellaVera(dir) {
	const trovata = fs.lstatSync(dir, { throwIfNoEntry: false });
	// Un collegamento a una cartella: rmSync (node 24) lo rifiuta con EISDIR, e
	// toglierlo è comunque unlink, che non segue il collegamento.
	if (trovata?.isSymbolicLink()) fs.unlinkSync(dir);
	else if (trovata && !trovata.isDirectory()) fs.rmSync(dir, { force: true });
	fs.mkdirSync(dir, { recursive: true });
	if (!isRealDir(dir)) throw new Error(`${dir} non è una cartella`);
}

// Un agente può sostituire work/ o deliverables/ con un link: il programma, che
// sta fuori dal sandbox, seguirebbe il link. Toglie solo il link e restituisce
// le cartelle che ha dovuto riparare. La cartella del task può mancare (un task
// nel database la cui cartella è stata tolta): si ricrea.
function ensureTaskDirs(aiRoot, orgId, id) {
	const dir = taskDir(aiRoot, orgId, id);
	fs.mkdirSync(dir, { recursive: true });
	const replaced = [];
	for (const name of ["work", "deliverables"]) {
		const target = path.join(dir, name);
		if (isRealDir(target)) continue;
		if (fs.lstatSync(target, { throwIfNoEntry: false })) {
			fs.unlinkSync(target);
			replaced.push(name);
		}
		fs.mkdirSync(target);
	}
	return replaced;
}

function listDelivered(dir) {
	const deliverables = path.join(dir, "deliverables");
	if (!isRealDir(deliverables)) return [];
	return fs
		.readdirSync(deliverables)
		.filter(name => name.endsWith(".md"))
		.sort();
}

// Lettura di un task.md vecchio: serve solo all'importazione.
function getTask(aiRoot, orgId, id) {
	const dir = taskDir(aiRoot, orgId, id);
	const file = path.join(dir, "task.md");
	if (!fs.existsSync(file)) throw notFound("Task");
	const { meta, sections } = parseDocument(fs.readFileSync(file, "utf8"));
	if (!FASI.includes(meta.fase)) throw new Error(`task.md non valido: ${id}`);
	return {
		id,
		titolo: String(meta.titolo ?? ""),
		agente: String(meta.agente ?? ""),
		fase: meta.fase,
		lavoro: String(meta.lavoro ?? ""),
		sessione: String(meta.sessione ?? ""),
		errore: String(meta.errore ?? ""),
		avviso: String(meta.avviso ?? ""),
		creato: String(meta.creato ?? ""),
		richiesta: sections.Richiesta ?? "",
		trovato: sections["Cosa ha trovato"] ?? "",
		documenti: parseDocuments(sections["Documenti proposti"]),
		note: sections["Note per le modifiche"] ?? "",
		consegnati: listDelivered(dir)
	};
}

module.exports = {
	TASK_ID,
	DOCUMENT_FILE,
	STAGING_DIR,
	VIDEO_FORMATS,
	cartellaVera,
	MANIFEST_FILE,
	notFound,
	assertId,
	titleOf,
	listOrgs,
	loadOrg,
	listAgents,
	getTask,
	taskDir,
	documentiDir,
	isRealDir,
	ensureTaskDirs,
	listDelivered
};
