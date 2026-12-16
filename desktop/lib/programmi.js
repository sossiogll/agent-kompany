"use strict";

// Dove si trovano i programmi di cui ai-company ha bisogno: `claude` (Claude
// Code, i dipendenti Claude), `codex` (Codex, i dipendenti GPT) e `node` (per
// lo sviluppatore e il browser degli agenti). Delle due AI ne basta una.
// Un'app aperta dal Finder non eredita il PATH del terminale: lo si chiede
// alla shell di login dell'utente.

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const TIMEOUT_MS = 5000;
// Se la shell non dà nulla: le cartelle di sistema.
const PATH_DI_SISTEMA = "/usr/bin:/bin:/usr/sbin:/sbin";

// Asincrono: una shell di login lenta (nvm, pyenv…) non ferma il processo
// principale, cioè barra e menu. stdin chiuso subito, come «ignore».
function eseguiDiPartenza(file, args, opzioni) {
	return new Promise((resolve, reject) => {
		const figlio = execFile(file, args, { encoding: "utf8", ...opzioni }, (errore, stdout, stderr) => {
			if (!errore) return resolve({ stdout, stderr });
			errore.stdout = stdout;
			errore.stderr = stderr;
			reject(errore);
		});
		figlio.stdin?.end();
	});
}

// Il PATH della shell di login. `esegui(file, args, { timeout })` restituisce
// (in una promessa) l'output, testo o { stdout }, oppure rifiuta con l'errore
// (che può portare `stderr`); è iniettabile per le prove. Se la shell non
// scrive nulla vale `ripiego`, il PATH dell'app.
async function pathDiLogin({
	shell = process.env.SHELL || "/bin/zsh",
	esegui = eseguiDiPartenza,
	ripiego = process.env.PATH
} = {}) {
	let uscita;
	try {
		uscita = await esegui(shell, ["-ilc", 'printf %s "$PATH"'], { timeout: TIMEOUT_MS });
	} catch (errore) {
		const scaduto = errore && (errore.killed || errore.code === "ETIMEDOUT" || errore.signal === "SIGTERM");
		// Quello che la shell ha scritto su stderr (un .zshrc rotto) spiega il perché.
		const scritto = String((errore && errore.stderr) || "").trim().slice(-500);
		const motivo = scaduto
			? `Non riesco a leggere il PATH di login: la shell ${shell} non ha risposto in ${TIMEOUT_MS / 1000} secondi (tempo scaduto)`
			: `Non riesco a leggere il PATH di login con ${shell}: ${(errore && errore.message) || errore}`;
		throw new Error(scritto && !motivo.includes(scritto) ? `${motivo}. La shell ha scritto: ${scritto}` : motivo);
	}
	const testo = typeof uscita === "string" ? uscita : String((uscita && uscita.stdout) || "");
	// Un .zshrc chiacchierone può scrivere prima del PATH: il PATH è l'ultima
	// riga non vuota.
	const righe = testo.split("\n").map(riga => riga.trim()).filter(Boolean);
	return righe.at(-1) || ripiego || PATH_DI_SISTEMA;
}

function eseguibile(percorso) {
	try {
		if (!fs.statSync(percorso).isFile()) return false;
		fs.accessSync(percorso, fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

// Il primo `nome` eseguibile nelle cartelle del PATH, o null.
function nelPath(nome, cartelle, esiste) {
	for (const cartella of String(cartelle || "").split(path.delimiter)) {
		if (cartella === "") continue;
		const candidato = path.join(cartella, nome);
		if (esiste(candidato)) return candidato;
	}
	return null;
}

// Il percorso impostato dall'utente, se esiste ed è eseguibile; altrimenti
// la prima cartella del PATH che contiene `claude`; altrimenti null.
function trovaClaude({ impostato, path: cartelle, esiste = eseguibile } = {}) {
	if (impostato && esiste(impostato)) return impostato;
	return nelPath("claude", cartelle, esiste);
}

// Dove Codex si installa di solito, come li cerca il server
// (app/lib/fornitori/codex.js): Homebrew prima, l'app Codex per ultima (porta
// spesso una versione vecchia).
const NOTI_CODEX = Object.freeze([
	"/opt/homebrew/bin/codex",
	"/usr/local/bin/codex",
	"/Applications/Codex.app/Contents/Resources/codex"
]);

// Come il server: il percorso impostato dall'utente, se esiste ed è
// eseguibile; altrimenti i posti noti; altrimenti il PATH; altrimenti null.
function trovaCodex({ impostato, path: cartelle, noti = NOTI_CODEX, esiste = eseguibile } = {}) {
	if (impostato && esiste(impostato)) return impostato;
	return noti.find(percorso => esiste(percorso)) ?? nelPath("codex", cartelle, esiste);
}

// Il primo `node` del PATH, col percorso vero: /opt/homebrew/bin/node è un
// collegamento, e il server ricava da lì la cartella della versione (bin/ e
// lib/node_modules/npm) che lo sviluppatore legge. null se non c'è.
function trovaNode({ path: cartelle } = {}) {
	const trovato = nelPath("node", cartelle, eseguibile);
	if (!trovato) return null;
	try {
		return fs.realpathSync(trovato);
	} catch {
		return null;
	}
}

module.exports = { NOTI_CODEX, pathDiLogin, trovaClaude, trovaCodex, trovaNode };
