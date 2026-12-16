"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

const { describeEvent, rememberTools } = require("../diary");
const { MODELS } = require("../models");
const { buildSettings } = require("../policy");

// L'adattatore di Claude Code: tutto quello che il programma sa di `claude -p`
// (argomenti, righe di stream-json, esito, dove sta il programma) sta qui. Il
// runner si occupa solo di lanciare il processo e di fermarlo.

const ID = "claude";
const NOME = "Claude";
// Il nome del programma, per i messaggi d'errore («Impossibile avviare …»).
const PROGRAMMA = "Claude Code";
// La variabile con cui l'app per Mac indica il programma.
const VARIABILE = "CLAUDE_BIN";
const CONTROLLO_MAX = 10000;
const ENV_CONTROLLO = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG"];

// --settings resta in linea: Claude Code rilegge i file di impostazioni quando
// cambiano, e un file scrivibile dall'agente gli permetterebbe di allargarsi i
// permessi. Niente --add-dir: la shell può scrivere in ogni cartella aggiunta.
// Anche --mcp-config è in linea, e --strict-mcp-config resta: valgono solo i
// server passati qui.
function buildArgs({
	prompt,
	session,
	system,
	settings,
	pluginDirs,
	model = "",
	mcpConfig = null
}) {
	return [
		"-p",
		prompt,
		...(model ? ["--model", model] : []),
		"--output-format",
		"stream-json",
		"--verbose",
		"--permission-mode",
		"dontAsk",
		"--setting-sources",
		"",
		"--strict-mcp-config",
		...(mcpConfig ? ["--mcp-config", JSON.stringify(mcpConfig)] : []),
		...pluginDirs.flatMap(dir => ["--plugin-dir", dir]),
		"--settings",
		JSON.stringify(settings),
		"--append-system-prompt",
		system,
		...(session.resume ? ["--resume", session.id] : ["--session-id", session.id])
	];
}

function eseguibile(file) {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

// CLAUDE_BIN (l'app per Mac lo imposta), poi i percorsi noti, poi il PATH.
// Null se il programma non si trova.
function trova(env = process.env) {
	if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
	const casa = env.HOME || os.homedir();
	const noti = [
		path.join(casa, ".local/bin/claude"),
		"/opt/homebrew/bin/claude",
		"/usr/local/bin/claude"
	];
	const nelPath = String(env.PATH ?? "")
		.split(path.delimiter)
		.filter(Boolean)
		.map(dir => path.join(dir, "claude"));
	return [...noti, ...nelPath].find(eseguibile) ?? null;
}

function lancia(bin, args) {
	const env = Object.fromEntries(
		ENV_CONTROLLO.filter(key => process.env[key] !== undefined).map(key => [
			key,
			process.env[key]
		])
	);
	return new Promise(resolve => {
		execFile(
			bin,
			args,
			{ env, timeout: CONTROLLO_MAX, maxBuffer: 1024 * 1024, encoding: "utf8" },
			(error, stdout) => resolve({ error, stdout: String(stdout ?? "") })
		);
	});
}

// Il programma c'è? Che versione? C'è un accesso? Nessuna chiamata al modello:
// `--version` e `auth status` leggono solo lo stato locale. Dell'accesso si
// guarda solo `loggedIn`, mai l'indirizzo dell'account.
async function controlla(bin) {
	if (!bin) {
		return {
			installato: false,
			versione: null,
			accesso: null,
			dettaglio: "Claude Code non è stato trovato"
		};
	}
	const { error, stdout } = await lancia(bin, ["--version"]);
	if (error) {
		const mancante = error.code === "ENOENT" || error.code === "EACCES";
		return {
			installato: false,
			versione: null,
			accesso: null,
			dettaglio: mancante
				? `Claude Code non è stato trovato in ${bin}`
				: `Claude Code non risponde a --version: ${error.message}`
		};
	}
	const versione = stdout.match(/\d+(?:\.\d+)+/)?.[0] ?? null;
	const auth = await lancia(bin, ["auth", "status"]);
	let accesso = null;
	try {
		const stato = JSON.parse(auth.stdout);
		if (typeof stato?.loggedIn === "boolean") accesso = stato.loggedIn;
	} catch {
		accesso = null;
	}
	const dettaglio =
		accesso === true
			? "Claude Code è pronto"
			: accesso === false
				? "Claude Code non ha l'accesso: esegui `claude auth login`"
				: "L'accesso di Claude Code non si legge senza un giro";
	return { installato: true, versione, accesso, dettaglio };
}

async function modelli() {
	return MODELS.map(modello => ({ id: modello.id, nome: modello.label }));
}

// Dal giro agli argomenti di `claude -p`. `recinto` sono gli ingressi di
// buildSettings: le impostazioni che ne escono vanno in linea in --settings.
// `pluginDirs` (solo Claude): le copie dei plugin.
function prepara({
	bin,
	prompt,
	sistema,
	sessione,
	recinto,
	pluginDirs = [],
	mcpServers,
	modello = "",
	env,
	cwd
}) {
	const conMcp = mcpServers && Object.keys(mcpServers).length > 0;
	return {
		bin: bin ?? trova(env),
		args: buildArgs({
			prompt,
			session: sessione,
			system: sistema,
			settings: buildSettings(recinto),
			pluginDirs: pluginDirs ?? [],
			model: modello,
			mcpConfig: conMcp ? { mcpServers } : null
		}),
		env,
		cwd,
		// Claude Code non vuole file accanto al giro: tutto è in linea.
		files: []
	};
}

// Le voci del diario di una riga di `stream-json`, più sessione e costo quando
// la riga li porta; `fine` sull'evento `result`, che chiude il giro.
// `diario.tools` ricorda i tool chiamati finora.
function leggiEvento(evento, diario) {
	const ctx = { ...diario, tools: diario?.tools ?? new Map() };
	rememberTools(evento, ctx.tools);
	const lettura = { voci: describeEvent(evento, ctx) };
	if (typeof evento?.session_id === "string") lettura.sessionId = evento.session_id;
	if (evento?.type === "result") {
		lettura.fine = true;
		if (typeof evento.total_cost_usd === "number") lettura.costUsd = evento.total_cost_usd;
	}
	return lettura;
}

// Una sessione ripresa da un lavoro in background scrive più risultati:
// total_cost_usd è cumulativo, vale l'ultimo.
function costOf(result) {
	return typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null;
}

function describeFailure(code, result, stderr) {
	const detail = String(stderr ?? "").trim() || result?.subtype || "";
	if (detail) return detail;
	return code === 0
		? "Claude Code non ha restituito un risultato"
		: `Claude Code è uscito con codice ${code}`;
}

// L'esito del giro dall'ultimo `result` e dal codice di uscita. `stderr`: la
// coda dell'errore standard, il motivo più chiaro quando il programma si ferma.
function esito({ codice, ultimo, stderr = "" }) {
	const ok = codice === 0 && ultimo?.subtype === "success" && !ultimo.is_error;
	return {
		ok,
		error: ok ? null : describeFailure(codice, ultimo, stderr),
		costUsd: costOf(ultimo),
		sessionId: typeof ultimo?.session_id === "string" ? ultimo.session_id : null
	};
}

module.exports = {
	id: ID,
	nome: NOME,
	programma: PROGRAMMA,
	variabile: VARIABILE,
	buildArgs,
	trova,
	controlla,
	modelli,
	prepara,
	leggiEvento,
	esito
};
