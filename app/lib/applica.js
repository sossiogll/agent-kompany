"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

// I comandi per applicare di una cartella in scrittura (permessi.cartelle[].applica):
// scelti da chi configura l'agente, portano sul sito quello che l'agente ha
// cambiato nei file (per esempio i contenuti nel database di WordPress). Li
// lancia il programma fuori dal sandbox: l'agente con lo strumento `applica`
// (lib/mcp-applica.mjs) durante la consegna, il flusso dopo il commit.
//
// Girano nella cartella che l'agente scrive: i file che decidono cosa fanno sul
// Mac (lo script lanciato, il compose e il .env che docker compose legge lì)
// per lui sono in sola lettura, e prima di ogni lancio si controlla che siano
// ancora quelli di inizio consegna. Quello che i comandi eseguono dentro un
// container (il PHP di WP-CLI) resta suo: è il lavoro da applicare.

const COMANDI_MAX = 10;
const COMANDO_MAX = 500;
const USCITA_MAX = 20_000;
const DURATA_MAX = 10 * 60_000;
const KILL_AFTER = 2000;

// I file che docker compose legge dalla cartella in cui gira: anche quelli che
// non ci sono, perché uno creato dall'agente (compose.yaml) avrebbe la precedenza.
const COMPOSE = [
	"compose.yaml",
	"compose.yml",
	"docker-compose.yaml",
	"docker-compose.yml",
	"compose.override.yaml",
	"compose.override.yml",
	"docker-compose.override.yaml",
	"docker-compose.override.yml",
	".env"
];
// Un argomento che nomina un file da eseguire o da leggere come configurazione.
const FILE_DI_COMANDO = /\.(sh|bash|zsh|ya?ml|env|php|py|js|mjs|cjs|rb|pl)$/i;
const SEPARATORI = new Set(["&&", "||", ";", "|"]);
const OPZIONI_FILE = new Set(["-f", "--file", "--env-file", "--project-directory"]);

/** I comandi di una cartella salvata: righe non vuote, al più COMANDI_MAX. */
function comandiOf(value) {
	if (!Array.isArray(value)) return [];
	return value
		.filter(c => typeof c === "string" && c.trim() && !/[\r\n]/.test(c))
		.map(c => c.trim())
		.slice(0, COMANDI_MAX);
}

/** Controlla i comandi del modulo: [comandi, errori]. */
function checkComandi(input, percorso) {
	if (input === undefined || input === null) return [[], []];
	if (!Array.isArray(input)) return [[], [`Comandi per applicare non validi per ${percorso}`]];
	const errors = [];
	const value = [];
	for (const item of input) {
		if (typeof item !== "string") {
			errors.push(`Comando per applicare non valido per ${percorso}`);
			continue;
		}
		const text = item.trim();
		if (!text) continue;
		if (/[\r\n\0]/.test(text))
			errors.push(`Un comando per applicare sta su una riga sola (${percorso})`);
		else if (text.length > COMANDO_MAX)
			errors.push(
				`Comando per applicare troppo lungo per ${percorso}: al più ${COMANDO_MAX} caratteri`
			);
		else value.push(text);
	}
	if (value.length > COMANDI_MAX)
		errors.push(`Troppi comandi per applicare per ${percorso}: al più ${COMANDI_MAX}`);
	return [value, errors];
}

// Le parole di un comando, con le virgolette tolte: basta per riconoscere i
// file che nomina, non per eseguirlo (lo esegue sh).
function parole(comando) {
	return (comando.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(w =>
		w.replace(/^(["'])(.*)\1$/, "$2")
	);
}

// Un percorso relativo che resta nella cartella, normalizzato; altrimenti null.
function relativo(parola) {
	if (!parola || parola.startsWith("-") || path.isAbsolute(parola) || parola.includes("$"))
		return null;
	const rel = path.normalize(parola);
	if (rel === "." || rel.startsWith("..")) return null;
	return rel;
}

/**
 * I file della cartella che i comandi usano sul Mac, relativi: quelli di
 * docker compose e quelli nominati dai comandi (uno script, un -f). Per
 * l'agente sono in sola lettura.
 */
function protectedFiles(comandi) {
	const files = new Set(COMPOSE);
	for (const comando of comandi) {
		const words = parole(comando);
		// Il programma lanciato da ogni pezzo del comando, se è un file della
		// cartella (docker o wp senza barra sh li cerca nel PATH, non qui), i
		// file passati con -f e quelli che si eseguono o configurano qualcosa.
		// Un file di dati passato come argomento resta dell'agente.
		words.forEach((word, i) => {
			const rel = relativo(word);
			if (!rel) return;
			const primo = i === 0 || SEPARATORI.has(words[i - 1]);
			if (
				(primo && word.includes("/")) ||
				OPZIONI_FILE.has(words[i - 1]) ||
				FILE_DI_COMANDO.test(word)
			)
				files.add(rel);
		});
	}
	return [...files].sort();
}

function realOrNull(file) {
	try {
		return fs.realpathSync(file);
	} catch {
		return null;
	}
}

// Com'è un file adesso: il contenuto, un link o la sua assenza. Anche la
// cartella che lo contiene conta: rinominarla e rifarla con un altro file
// dentro cambierebbe cosa si esegue senza toccare il file.
function statoDi(dir, rel) {
	const abs = path.join(dir, rel);
	const real = realOrNull(dir);
	const parent = realOrNull(path.dirname(abs));
	const atteso = real && path.join(real, path.dirname(rel));
	let stato;
	try {
		const st = fs.lstatSync(abs);
		if (st.isSymbolicLink()) stato = `link:${fs.readlinkSync(abs)}`;
		else if (st.isFile())
			stato = `file:${crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")}`;
		else stato = "altro";
	} catch {
		stato = "assente";
	}
	return `${parent && parent !== atteso ? `spostato:${parent}|` : ""}${stato}`;
}

/** L'impronta dei file protetti: { percorso relativo: stato }. */
function impronta(dir, files) {
	return Object.fromEntries(files.map(rel => [rel, statoDi(dir, rel)]));
}

/** I file protetti cambiati rispetto all'impronta `prima`. */
function cambiati(dir, prima) {
	return Object.keys(prima).filter(rel => statoDi(dir, rel) !== prima[rel]);
}

// Un comando con sh, nella cartella, in un gruppo di processi suo: allo
// scadere si chiude tutto il gruppo. Torna codice e coda dell'uscita.
function lancia(comando, { cwd, env, durata }) {
	return new Promise(resolve => {
		let uscita = "";
		const add = chunk => {
			uscita = (uscita + chunk).slice(-USCITA_MAX);
		};
		let scaduto = false;
		const child = spawn("/bin/sh", ["-c", comando], {
			cwd,
			env,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"]
		});
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", add);
		child.stderr.on("data", add);
		const kill = signal => {
			try {
				process.kill(-child.pid, signal);
			} catch {
				// Il gruppo è già chiuso.
			}
		};
		const timer = setTimeout(() => {
			scaduto = true;
			kill("SIGTERM");
			setTimeout(() => kill("SIGKILL"), KILL_AFTER).unref();
		}, durata);
		child.on("error", error => {
			clearTimeout(timer);
			resolve({ comando, codice: null, uscita: `Non partito: ${error.message}` });
		});
		child.on("close", code => {
			clearTimeout(timer);
			const nota = scaduto ? `\n[Fermato dopo ${Math.round(durata / 60_000)} minuti]` : "";
			resolve({ comando, codice: scaduto ? null : code, uscita: uscita.trim() + nota });
		});
	});
}

/**
 * Lancia i comandi della cartella `dir`, uno dopo l'altro: il primo che
 * fallisce ferma gli altri. Se un file protetto è cambiato rispetto a
 * `prima` non parte niente. Torna { ok, esiti, errore }.
 */
async function applyFolder({ dir, comandi, prima, env = process.env, durata = DURATA_MAX }) {
	const toccati = cambiati(dir, prima);
	if (toccati.length)
		return {
			ok: false,
			esiti: [],
			errore: `Comandi non lanciati: sono cambiati ${toccati.join(", ")}, che i comandi usano`
		};
	const esiti = [];
	for (const comando of comandi) {
		const esito = await lancia(comando, { cwd: dir, env, durata });
		esiti.push(esito);
		if (esito.codice !== 0)
			return { ok: false, esiti, errore: `Comando non riuscito: ${comando}` };
	}
	return { ok: true, esiti, errore: "" };
}

/** Gli esiti in testo, per l'agente e per il diario. */
function describeApply({ ok, esiti, errore }) {
	const parts = esiti.map(
		e =>
			`$ ${e.comando}\n(${e.codice === 0 ? "riuscito" : `uscito con ${e.codice ?? "errore"}`})\n${e.uscita}`
	);
	if (!ok) parts.push(errore);
	return parts.join("\n\n");
}

module.exports = {
	COMANDI_MAX,
	applyFolder,
	cambiati,
	checkComandi,
	comandiOf,
	describeApply,
	impronta,
	protectedFiles
};
