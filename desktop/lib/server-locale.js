"use strict";

// Il server di ai-company su questo Mac: app/server.js in un utilityProcess di
// Electron, cioè con la Node di Electron. sqlite3 è un modulo N-API: si carica
// lì dentro così com'è, senza ricompilarlo (provato con Electron 45.1.0).
//
// server.js manda { tipo: "pronto", porta } quando ascolta, oppure
// { tipo: "errore", messaggio } ed esce con 1; a { tipo: "spegni" } si ferma ed
// esce con 0.

const fs = require("node:fs");
const path = require("node:path");

const RIGHE = 50;
// Il file di log ruota oltre questa dimensione: server.log → server.log.1.
const LOG_MASSIMO = 5 * 1024 * 1024;
const ATTESA_MS = 30 * 1000;
const FERMA_MS = 20 * 1000;
const FORZA_MS = 2 * 1000;

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const SEGRETO = /(chiave|codice)=[^\s&"'<>]+/gi;

const messaggioScaduto = ms => `Il server non è partito entro ${Math.round(ms / 1000)} s`;

// Il valore di chiave= e codice= non si mostra mai: resta solo il nome.
const senzaSegreti = testo => String(testo ?? "").replace(SEGRETO, "$1=…");

// Le righe del log da mostrare nella pagina d'errore: senza colori, senza le
// righe che portano un segreto (il link della chiave, il codice di avvio), le
// ultime 50.
function righeSicure(righe) {
	return righe
		.map(riga => String(riga).replace(ANSI, ""))
		.filter(riga => !/chiave=|codice=/i.test(riga))
		.slice(-RIGHE);
}

/**
 * Il log del server su disco: `file` (server.log), una riga alla volta, in
 * coda. Oltre `massimo` byte il file diventa `file`.1 (una sola copia, quella
 * di prima si perde) e si ricomincia. Un errore di scrittura non ferma nulla:
 * si avvisa una volta. → scrivi(riga)
 */
function fileDiLog({ file, massimo = LOG_MASSIMO, avvisa = errore => console.error(`Log del server: ${errore.message}`) }) {
	let dimensione = null;
	let avvisato = false;
	return riga => {
		const testo = `${riga}\n`;
		const byte = Buffer.byteLength(testo);
		try {
			if (dimensione === null) {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				dimensione = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
			}
			if (dimensione > 0 && dimensione + byte > massimo) {
				fs.renameSync(file, `${file}.1`);
				dimensione = 0;
			}
			fs.appendFileSync(file, testo, { mode: 0o600 });
			dimensione += byte;
		} catch (errore) {
			dimensione = null;
			if (!avvisato) {
				avvisato = true;
				avvisa(errore);
			}
		}
	};
}

// Le ultime righe di stdout e stderr insieme, ricomponendo i pezzi a metà
// riga. Ogni riga pulita va anche a `log` (il file), se c'è.
function registro(log, ...flussi) {
	const righe = [];
	const resti = new Map();
	const aggiungi = riga => {
		const [pulita] = righeSicure([riga]);
		if (pulita === undefined) return;
		righe.push(pulita);
		if (righe.length > RIGHE) righe.shift();
		log?.(pulita);
	};
	for (const flusso of flussi) {
		if (!flusso) continue;
		resti.set(flusso, "");
		flusso.setEncoding?.("utf8");
		flusso.on("data", pezzo => {
			const parti = (resti.get(flusso) + String(pezzo)).split(/\r?\n/);
			resti.set(flusso, parti.pop());
			parti.forEach(aggiungi);
		});
		// Alla chiusura anche l'ultima riga senza a capo.
		flusso.on("end", () => {
			const resto = resti.get(flusso);
			resti.set(flusso, "");
			if (resto) aggiungi(resto);
		});
	}
	// Anche l'ultima riga senza a capo, se c'è.
	return () => [...righe, ...[...resti.values()].filter(Boolean).flatMap(resto => righeSicure([resto]))].slice(-RIGHE);
}

function forkDiElectron(...argomenti) {
	return require("electron").utilityProcess.fork(...argomenti);
}

/**
 * Avvia server.js e aspetta «pronto». `log(riga)` riceve ogni riga del server,
 * già senza colori né segreti (fileDiLog).
 * → { porta, pid, righe(), uscita: Promise<codice>, ferma(): Promise<void> }
 * Se il server non parte rifiuta con il suo messaggio (o «Il server non è
 * partito entro 30 s»); l'errore porta `righe`, le ultime del log.
 */
function avvia({
	serverDir,
	env,
	timeoutMs = ATTESA_MS,
	fermaMs = FERMA_MS,
	forzaMs = FORZA_MS,
	fork = forkDiElectron,
	log = null,
	uccidiPid = pid => process.kill(pid, "SIGKILL")
}) {
	const figlio = fork(path.join(serverDir, "server.js"), [], {
		env,
		stdio: "pipe",
		serviceName: "ai-company server"
	});
	const righe = registro(log, figlio.stdout, figlio.stderr);

	let uscito = false;
	const uscita = new Promise(resolve =>
		figlio.on("exit", codice => {
			uscito = true;
			resolve(codice);
		})
	);

	// «spegni»; dopo `fermaMs` kill; se neanche così esce (un processo fermo,
	// SIGSTOP), dopo `forzaMs` SIGKILL al pid e si va avanti comunque: l'app
	// non resta mai appesa a un server che non esce.
	let fermata = null;
	const ferma = () => {
		if (uscito) return Promise.resolve();
		fermata ??= new Promise(resolve => {
			let ultima;
			const forza = setTimeout(() => {
				figlio.kill();
				ultima = setTimeout(() => {
					try {
						uccidiPid(figlio.pid);
					} catch {
						// già uscito
					}
					resolve();
				}, forzaMs);
			}, fermaMs);
			uscita.then(() => {
				clearTimeout(forza);
				clearTimeout(ultima);
				resolve();
			});
			figlio.postMessage({ tipo: "spegni" });
		});
		return fermata;
	};

	return new Promise((resolve, reject) => {
		let finito = false;
		const fallisci = messaggio => {
			if (finito) return;
			finito = true;
			clearTimeout(scadenza);
			// Le righe un attimo dopo: stderr arriva spesso dopo il messaggio.
			setTimeout(() => {
				const errore = new Error(senzaSegreti(messaggio));
				errore.righe = righe();
				reject(errore);
			}, 50);
		};
		const scadenza = setTimeout(() => {
			fallisci(messaggioScaduto(timeoutMs));
			if (!uscito) figlio.kill();
		}, timeoutMs);

		figlio.on("message", messaggio => {
			if (finito || !messaggio || typeof messaggio !== "object") return;
			if (messaggio.tipo === "pronto" && Number.isInteger(messaggio.porta)) {
				finito = true;
				clearTimeout(scadenza);
				resolve({ porta: messaggio.porta, pid: figlio.pid, righe, uscita, ferma });
			} else if (messaggio.tipo === "errore") {
				fallisci(messaggio.messaggio || "Il server non è partito");
			}
		});
		figlio.on("exit", codice => fallisci(`Il server si è fermato prima di partire (codice ${codice})`));
		// Un errore grave del processo (V8, memoria): Electron lo segnala qui.
		figlio.on("error", tipo => fallisci(`Il server si è fermato con un errore grave (${tipo})`));
	});
}

/**
 * L'ambiente del server locale: quello dell'app, più porta scelta dal
 * sistema, codice di avvio, repository (vuoto = nessuno), il PATH della shell
 * di login e, se trovati, claude, codex e node (CLAUDE_BIN, CODEX_BIN,
 * AI_COMPANY_NODE). Il server gira col binario di Electron: AI_COMPANY_NODE è
 * il node vero per lo sviluppatore e per i server MCP degli agenti
 * (app/lib/runner).
 */
function envDelServer({ base, impostazioni, codice, path: cartelle, claude, codex = null, node = null }) {
	const env = { ...base };
	// Ereditato da un terminale aperto da un'app Electron: il server e i suoi
	// figli non devono vederlo. I programmi sono solo quelli trovati qui.
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.CLAUDE_BIN;
	delete env.CODEX_BIN;
	delete env.AI_COMPANY_NODE;
	// Il database di prima non passa mai: da quando ai-company ha un repo suo
	// non sta più nel repository del sito, e il server usa il suo predefinito
	// (<repo di ai-company>/data/ai-company.sqlite in sviluppo, nessuno
	// nell'app impacchettata). Nemmeno quelli ereditati dall'ambiente.
	delete env.AI_COMPANY_DB;
	delete env.AI_COMPANY_ROOT;
	const repository = impostazioni.repository || "";
	Object.assign(env, {
		AI_COMPANY_PORT: "0",
		AI_COMPANY_CODICE_AVVIO: codice,
		AI_COMPANY_REPO: repository,
		PATH: cartelle
	});
	if (claude) env.CLAUDE_BIN = claude;
	if (codex) env.CODEX_BIN = codex;
	if (node) env.AI_COMPANY_NODE = node;
	return env;
}

// La cartella dati del server locale: quella che sceglie app/lib/paths, cioè
// AI_COMPANY_DATA o ~/Library/Application Support/ai-company.
function cartellaDati({ env, home }) {
	return path.resolve(env.AI_COMPANY_DATA || path.join(home, "Library", "Application Support", "ai-company"));
}

function vivo(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (errore) {
		return errore.code === "EPERM";
	}
}

/**
 * Il server ai-company che usa già la cartella dati (per esempio `npm start`):
 * in-uso.pid ha il suo pid e, sulla seconda riga, la porta su cui ascolta.
 * null se il file non c'è, se il programma non c'è più o se la porta manca.
 */
function serverGiaAcceso(dataDir, { eVivo = vivo } = {}) {
	let testo;
	try {
		testo = fs.readFileSync(path.join(dataDir, "in-uso.pid"), "utf8");
	} catch {
		return null;
	}
	const [pid, porta] = testo.split("\n").map(riga => Number(riga.trim()));
	if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !eVivo(pid)) return null;
	if (!Number.isInteger(porta) || porta < 1 || porta > 65535) return null;
	return { pid, porta, base: `http://127.0.0.1:${porta}` };
}

module.exports = {
	avvia,
	cartellaDati,
	envDelServer,
	fileDiLog,
	messaggioScaduto,
	righeSicure,
	senzaSegreti,
	serverGiaAcceso
};
