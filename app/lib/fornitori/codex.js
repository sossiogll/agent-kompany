"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");

const { MAX_TEXT, clip, oneLine, shortPath } = require("../diary");
const { DATA_DIR } = require("../paths");
const { PROFILO, profiloCodex, toml } = require("./codex-profilo");

// L'adattatore di Codex (i dipendenti GPT): tutto quello che il programma sa di
// `codex exec --json` sta qui. Chiavi, profilo ed eventi vengono dalla verifica
// dal vivo del 18/11 (docs/superpowers/specs/2026-11-18-verifica-recinto-codex.md,
// scripts/verifica-recinto-codex.mjs): un giro GPT parte solo se quella
// verifica è «passata» per la versione di Codex installata (recintoCodex).
//
// Cose da sapere, viste nella verifica:
// - Con `exec resume` le istruzioni dello sviluppatore passate con -c NON
//   arrivano al modello: resta il prompt di sistema del primo turno della
//   sessione. Le passiamo lo stesso (stessa riga di comando), ma tutto quello
//   che deve valere per il giro ripreso (la proposta confermata, dove
//   scrivere) sta nel prompt del giro, come già fanno i prompt di consegna.
// - `--disable multi_agent` non toglie dal contesto del modello le istruzioni
//   sui sotto-agenti: non è una garanzia. I sotto-agenti girano comunque nello
//   stesso processo e con lo stesso recinto.
// - Gli eventi `--json` non riportano quello che passa dallo strumento
//   JavaScript di Codex (e i comandi lanciati da lì), `view_image` e
//   l'immagine generata: il diario di un giro GPT può avere voci in meno.

const ID = "codex";
const NOME = "GPT";
// Il nome del programma, per i messaggi d'errore («Impossibile avviare …»).
const PROGRAMMA = "Codex";
// La variabile con cui l'app per Mac indica il programma.
const VARIABILE = "CODEX_BIN";
const CONTROLLO_MAX = 10000;
const ENV_CONTROLLO = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG"];
// Homebrew prima: l'app Codex porta spesso una versione vecchia, che non
// lavora con i modelli dell'account (verifica del 18/11). Per ultima.
const NOTI = [
	"/opt/homebrew/bin/codex",
	"/usr/local/bin/codex",
	"/Applications/Codex.app/Contents/Resources/codex"
];
// Le funzioni di Codex spente per i giri (vincoli globali): il browser e le
// pagine passano dagli strumenti MCP di ai-company. image_generation resta.
const FUNZIONI_SPENTE = ["apps", "browser_use", "computer_use", "plugins", "multi_agent"];

const RECINTO_NON_VERIFICATO =
	"Il recinto di Codex non è verificato per questa versione: rifai la verifica in Impostazioni → AI collegate";
// I permessi che il recinto di Codex non applica, quando l'esito della
// verifica non li elenca (quelli della verifica del 18/11).
const NON_APPLICATI_DI_BASE = ["ricerca", "letturaWeb"];

// Id di sessione (thread di Codex) e nomi delle immagini: niente barre né
// percorsi, niente che cominci con «-» e diventi un'opzione.
const ID_SICURO = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const NOME_SERVER = /^[A-Za-z0-9_-]+$/;
const NOME_IMMAGINE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const IMMAGINE_MAX = 25 * 1024 * 1024;

/** La casa Codex di ai-company: la sua configurazione, l'accesso, le sessioni. */
function casaCodex(dataDir = DATA_DIR) {
	return path.join(dataDir, "fornitori", "codex");
}

// Un valore fra apici singoli per la shell (zsh, sh, bash): dentro gli apici
// nulla si espande; un apice si chiude, si scrive come \' e si riapre.
function perShell(valore) {
	return `'${String(valore).replace(/'/g, "'\\''")}'`;
}

/**
 * Il comando per fare l'accesso nella casa Codex di ai-company, da lanciare
 * nel Terminale: con il programma trovato (può non essere nel PATH, per
 * esempio quello dell'app Codex) e i due valori fra apici, così «Application
 * Support» e i caratteri strani restano come sono.
 */
function comandoLogin(bin, dataDir = DATA_DIR) {
	return `CODEX_HOME=${perShell(casaCodex(dataDir))} ${perShell(bin)} login`;
}

function eseguibile(file) {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

// CODEX_BIN (l'app per Mac lo imposta), poi i percorsi noti, poi il PATH.
// Null se il programma non si trova. Un CODEX_BIN che non è un programma vale
// «non trovato»: mai un altro Codex al suo posto, che la verifica non conosce.
function trova(env = process.env, { noti = NOTI } = {}) {
	if (env.CODEX_BIN) return eseguibile(env.CODEX_BIN) ? env.CODEX_BIN : null;
	const nelPath = String(env.PATH ?? "")
		.split(path.delimiter)
		.filter(Boolean)
		.map(dir => path.join(dir, "codex"));
	return [...noti, ...nelPath].find(eseguibile) ?? null;
}

// Le poche variabili del programma più la casa Codex di ai-company: mai
// quella personale di chi usa il Mac.
function ambienteControllo(dataDir) {
	const env = Object.fromEntries(
		ENV_CONTROLLO.filter(key => process.env[key] !== undefined).map(key => [
			key,
			process.env[key]
		])
	);
	env.CODEX_HOME = casaCodex(dataDir);
	return env;
}

function lancia(bin, args, env) {
	return new Promise(resolve => {
		execFile(
			bin,
			args,
			{ env, timeout: CONTROLLO_MAX, maxBuffer: 1024 * 1024, encoding: "utf8" },
			(error, stdout, stderr) =>
				resolve({ error, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
		);
	});
}

// La versione come la scrive la verifica (`codex-cli 0.170.0` → `0.170.0`):
// le due devono coincidere perché un giro parta.
function versioneDa(stdout) {
	return (
		String(stdout)
			.trim()
			.replace(/^codex-cli\s*/, "") || null
	);
}

/** La versione di Codex di `bin`, o null se non risponde. */
async function versione(bin, { dataDir = DATA_DIR } = {}) {
	if (!bin) return null;
	const { error, stdout } = await lancia(bin, ["--version"], ambienteControllo(dataDir));
	return error ? null : versioneDa(stdout);
}

// Il programma c'è? Che versione? C'è l'accesso nella casa Codex di ai-company?
// `--version` e `login status` leggono solo lo stato locale: nessuna chiamata
// al modello, e il file dell'accesso non lo apre nessuno qui.
async function controlla(bin, { dataDir = DATA_DIR } = {}) {
	if (!bin) {
		return {
			installato: false,
			versione: null,
			accesso: null,
			dettaglio: "Codex non è stato trovato"
		};
	}
	const env = ambienteControllo(dataDir);
	const v = await lancia(bin, ["--version"], env);
	if (v.error) {
		const mancante = v.error.code === "ENOENT" || v.error.code === "EACCES";
		return {
			installato: false,
			versione: null,
			accesso: null,
			dettaglio: mancante
				? `Codex non è stato trovato in ${bin}`
				: `Codex non risponde a --version: ${v.error.message}`
		};
	}
	const stato = await lancia(bin, ["login", "status"], env);
	const testo = `${stato.stdout}\n${stato.stderr}`;
	const accesso = /not logged in/i.test(testo) ? false : /logged in/i.test(testo) ? true : null;
	const dettaglio =
		accesso === true
			? "Codex è pronto"
			: accesso === false
				? `Codex non ha l'accesso: apri Terminale e lancia ${comandoLogin(bin, dataDir)}`
				: "L'accesso di Codex non si legge";
	return { installato: true, versione: versioneDa(v.stdout), accesso, dettaglio };
}

// I modelli che l'account può usare: `codex app-server`, `initialize` e poi
// `model/list` (gratis, non chiama il modello; `codex debug models` dà invece
// l'elenco interno). Se l'elenco non si legge, nessuno: il modulo del
// dipendente accetta un modello scritto a mano. `predefinito: true` aggiunge a
// ogni modello se è quello predefinito dell'account (per la verifica).
function modelli(bin, { dataDir = DATA_DIR, predefinito = false } = {}) {
	if (!bin) return Promise.resolve([]);
	return new Promise(resolve => {
		let figlio;
		let finito = false;
		const fine = elenco => {
			if (finito) return;
			finito = true;
			clearTimeout(timer);
			try {
				figlio?.kill("SIGKILL");
			} catch {
				// Già uscito.
			}
			resolve(elenco);
		};
		const timer = setTimeout(() => fine([]), CONTROLLO_MAX);
		try {
			figlio = spawn(bin, ["app-server"], {
				env: ambienteControllo(dataDir),
				stdio: ["pipe", "pipe", "ignore"]
			});
		} catch {
			fine([]);
			return;
		}
		const scrivi = messaggio => {
			try {
				figlio.stdin.write(`${JSON.stringify(messaggio)}\n`);
			} catch {
				fine([]);
			}
		};
		figlio.on("error", () => fine([]));
		figlio.on("exit", () => fine([]));
		figlio.stdin.on("error", () => fine([]));
		let resto = "";
		figlio.stdout.setEncoding("utf8");
		figlio.stdout.on("data", pezzo => {
			resto += pezzo;
			const righe = resto.split("\n");
			resto = righe.pop();
			for (const riga of righe) {
				let msg;
				try {
					msg = JSON.parse(riga);
				} catch {
					continue;
				}
				if (msg?.id === 1) {
					scrivi({ method: "initialized" });
					scrivi({ id: 2, method: "model/list", params: { limit: 100 } });
				} else if (msg?.id === 2) {
					const dati = Array.isArray(msg.result?.data) ? msg.result.data : [];
					fine(
						dati
							.filter(m => m && !m.hidden && typeof (m.id ?? m.model) === "string")
							.map(m => ({
								id: m.id ?? m.model,
								nome: typeof m.displayName === "string" ? m.displayName : m.id,
								...(predefinito && { predefinito: m.isDefault === true })
							}))
					);
				}
			}
		});
		scrivi({
			id: 1,
			method: "initialize",
			params: {
				clientInfo: { name: "ai-company", title: null, version: "1" },
				capabilities: null
			}
		});
	});
}

/**
 * L'esito della verifica del recinto (<dataDir>/fornitori/codex-recinto.json,
 * scritto da scripts/verifica-recinto-codex.mjs): ok solo se è «passata» e per
 * la versione installata. `permessiNonApplicati`: i permessi che il recinto di
 * Codex non applica, da tenere spenti.
 */
function recintoCodex(dataDir, versioneInstallata) {
	const file = path.join(dataDir, "fornitori", "codex-recinto.json");
	let dati = null;
	let motivo = null;
	try {
		dati = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!dati || typeof dati !== "object" || Array.isArray(dati)) throw new Error("forma");
	} catch (error) {
		dati = null;
		motivo =
			error.code === "ENOENT"
				? "Nessuna verifica del recinto di Codex"
				: "L'esito della verifica del recinto non si legge";
	}
	const elenco = dati?.permessiNonApplicati;
	const elencoValido =
		Array.isArray(elenco) && elenco.every(chiave => typeof chiave === "string");
	// Senza un elenco valido non si sa che cosa il recinto non applica: per chi
	// lo mostra valgono quelli della verifica del 18/11, ma il giro non parte.
	const permessiNonApplicati = elencoValido ? [...elenco] : [...NON_APPLICATI_DI_BASE];
	if (!motivo) {
		if (dati.esito !== "passata")
			motivo =
				dati.esito === "non passata"
					? "Verifica del recinto non passata"
					: "Verifica del recinto non conclusa";
		else if (!versioneInstallata) motivo = "La versione di Codex installata non si legge";
		else if (dati.versione !== versioneInstallata)
			motivo = `Verifica fatta per Codex ${dati.versione}, installato ${versioneInstallata}`;
		else if (!elencoValido)
			motivo = "L'esito della verifica non ha un elenco valido dei permessi non applicati";
	}
	return {
		ok: !motivo,
		motivo: motivo ?? "",
		versione: typeof dati?.versione === "string" ? dati.versione : null,
		permessiNonApplicati
	};
}

// Prima di un giro: la verifica vale per la versione installata? Prepara anche
// la casa Codex (solo per il proprietario), che Codex vuole già esistente.
async function pronto({ bin, dataDir = DATA_DIR }) {
	const verifica = recintoCodex(dataDir, await versione(bin, { dataDir }));
	if (!verifica.ok) return { ok: false, error: RECINTO_NON_VERIFICATO, motivo: verifica.motivo };
	const casa = casaCodex(dataDir);
	fs.mkdirSync(casa, { recursive: true, mode: 0o700 });
	// Anche una casa che c'era già: dentro ci sono l'accesso e le conversazioni.
	fs.chmodSync(casa, 0o700);
	return { ok: true, permessiNonApplicati: verifica.permessiNonApplicati };
}

/**
 * I permessi di un agente (forma di permessiOf) con quelli non applicati dal
 * recinto di Codex spenti: un permesso che il recinto non applica non deve
 * risultare acceso. Restituisce una copia.
 */
function spegniNonApplicati(permessi, chiavi) {
	const out = {
		...permessi,
		browser: { ...permessi.browser, siti: [...(permessi.browser?.siti ?? [])] },
		cartelle: (permessi.cartelle ?? []).map(c => ({ ...c }))
	};
	for (const chiave of chiavi) {
		if (chiave === "browser") out.browser = { attivo: false, siti: [] };
		else if (chiave === "applica")
			out.cartelle = (out.cartelle ?? []).map(c => ({ ...c, applica: [] }));
		else if (typeof out[chiave] === "boolean") out[chiave] = false;
		else if (Array.isArray(out[chiave])) out[chiave] = [];
	}
	return out;
}

const cc = config => config.flatMap(c => ["-c", c]);

// L'ambiente di un giro: quello del programma più la casa Codex di ai-company.
// Il TMPDIR del programma è chiuso in scrittura dal recinto: i file temporanei
// (mktemp, il git di xcrun) vanno in <cwd>/.tmp, che il runner crea prima del
// giro. git non legge ~/.gitconfig, chiusa anche lei. Lo usa anche la verifica
// (scripts/verifica-recinto-codex.mjs): riga di comando e ambiente provati sono
// quelli dei giri veri. L'ambiente non entra nell'impronta del recinto.
function ambienteGiro(env, { casa, cwd }) {
	return {
		...env,
		CODEX_HOME: casa,
		TMPDIR: path.join(cwd, ".tmp"),
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1"
	};
}

// L'impronta del recinto di una sessione: sha256 delle chiavi che decidono che
// cosa l'agente può fare (profilo, rete, approvazioni, ricerca, funzioni).
// Non è provato che un profilo diverso passato a `exec resume` sostituisca
// quello con cui la sessione è nata (le istruzioni dello sviluppatore, per
// esempio, restano quelle del primo turno): una sessione si riprende solo se
// l'impronta di adesso è quella salvata quando è nata, altrimenti se ne apre
// una nuova. Prompt, istruzioni, modello e server MCP non contano: i server
// MCP ripartono a ogni giro con gli argomenti di adesso. I percorsi sono quelli
// del task e della cartella dati, gli stessi da un giro all'altro.
function improntaRecinto(chiavi) {
	return crypto.createHash("sha256").update(JSON.stringify(chiavi)).digest("hex");
}

// Dal giro agli argomenti di `codex exec`. `recinto` sono gli ingressi di
// buildSettings: qui diventano il profilo di permessi di Codex (profiloCodex).
// Plugin e copia dello sviluppatore non esistono per i dipendenti GPT: se
// arrivano è un errore, mai un recinto diverso da quello verificato.
// `sessione.recinto` è l'impronta salvata quando la sessione è nata: senza, o
// diversa da quella di adesso, il giro apre una sessione nuova (`ripresa`
// false) e restituisce la sua impronta (`sessioneRecinto`), da salvare.
function prepara({
	bin,
	prompt,
	sistema,
	sessione,
	recinto,
	mcpServers,
	modello = "",
	dataDir = DATA_DIR,
	env,
	cwd
}) {
	if (recinto.cloneDir)
		throw new Error("La modalità sviluppo non è disponibile per i dipendenti GPT");
	if ((recinto.pluginDirs ?? []).length)
		throw new Error("I plugin di Claude non valgono per i dipendenti GPT");
	if (sessione.resume && !ID_SICURO.test(String(sessione.id)))
		throw new Error(`Sessione di Codex non valida: ${sessione.id}`);
	const casa = casaCodex(dataDir);
	const server = Object.entries(mcpServers ?? {}).map(([nome, s]) => {
		if (!NOME_SERVER.test(nome)) throw new Error(`Nome di server MCP non valido: ${nome}`);
		// Senza «approve» lo strumento fallisce: con approval_policy="never"
		// nessuno può approvarlo durante il giro.
		return `mcp_servers.${nome}=${toml({ ...s, default_tools_approval_mode: "approve" })}`;
	});
	const recintoDelGiro = [
		`default_permissions=${toml(PROFILO)}`,
		...profiloCodex({
			fase: recinto.phase,
			taskDir: recinto.taskDir,
			readDirs: recinto.readDirs ?? [],
			deniedFiles: recinto.deniedFiles ?? [],
			credentialFiles: recinto.credentialFiles ?? [],
			extraRead: recinto.extraRead ?? [],
			workDirs: recinto.workDirs ?? [],
			protectedFiles: recinto.protectedFiles ?? [],
			domains: [...new Set([...(recinto.domains ?? []), ...(recinto.extraDomains ?? [])])],
			casaCodex: casa
		}),
		// Niente richieste di uscire dal recinto: rifiutate senza chiedere
		// (l'equivalente di allowUnsandboxedCommands: false).
		'approval_policy="never"',
		// La ricerca accesa solo se il permesso c'è e il recinto la applica
		// (il runner spegne i permessi non applicati). La lettura delle pagine
		// non ha uno strumento in Codex: resta chiusa comunque.
		`web_search=${toml(recinto.webSearch === true ? "live" : "disabled")}`,
		// Niente skill: né quelle di sistema di Codex né quelle personali di
		// ~/.agents/skills, che Codex altrimenti elenca nel prompt.
		"skills.bundled.enabled=false",
		"skills.include_instructions=false",
		'history.persistence="none"'
	];
	const funzioni = [
		...FUNZIONI_SPENTE.flatMap(f => ["--disable", f]),
		"--enable",
		"image_generation"
	];
	const sessioneRecinto = improntaRecinto({ config: recintoDelGiro, funzioni });
	const ripresa = sessione.resume === true && sessione.recinto === sessioneRecinto;
	const config = [
		...recintoDelGiro,
		// Al primo turno; nella ripresa resta quello del primo (vedi sopra).
		`developer_instructions=${toml(sistema)}`,
		...server
	];
	// --ignore-user-config: niente config.toml della casa Codex (le chiavi
	// arrivano tutte da qui); --ignore-rules: niente regole .rules di
	// execpolicy, né della casa né di un progetto.
	const comuni = ["--json", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check"];
	// `exec resume` non accetta -C: riprende nella cartella del giro (cwd).
	const inizio = ripresa
		? ["exec", "resume", String(sessione.id), ...comuni]
		: ["exec", ...comuni, "-C", cwd];
	// Il prompt è l'ultimo argomento: se cominciasse con «-» Codex lo
	// leggerebbe come un'opzione.
	const testo = String(prompt).startsWith("-") ? `\n${prompt}` : String(prompt);
	// Le cartelle che il programma crea prima del giro (runProcesso, sempre
	// cartelle vere): work/.tmp e, in consegna, deliverables/documenti/ per i
	// documenti dell'archivio. Il runner ha sempre l'archivio (ensureIndex):
	// ogni consegna può salvarci. L'agente non la saprebbe creare da sé con un
	// percorso assoluto: `mkdir -p` passa dagli antenati chiusi dal recinto
	// (la casa) e Codex lo nega (verifica del 18/11).
	const cartelle = [path.join(cwd, ".tmp")];
	if (recinto.phase === "consegna")
		cartelle.push(path.join(recinto.taskDir, "deliverables", "documenti"));
	return {
		bin: bin ?? trova(env),
		args: [...inizio, ...(modello ? ["-m", modello] : []), ...cc(config), ...funzioni, testo],
		env: ambienteGiro(env, { casa, cwd }),
		cwd,
		files: [],
		cartelle,
		ripresa,
		sessioneRecinto
	};
}

// Un permesso negato dal recinto, nell'uscita di un comando o nell'errore di
// uno strumento. Il testo si legge solo per questo: non va nel diario.
const NEGATO = /operation not permitted|network access to .* was blocked|permission denied/i;
const VERBI = { add: "Scrive", update: "Modifica", delete: "Cancella" };
const strumentoMcp = item => `mcp__${oneLine(item.server)}__${oneLine(item.tool)}`;

// Le voci di un elemento all'inizio. Mai il comando né la sua uscita: possono
// contenere un segreto (come per Bash di Claude).
function vociElemento(item, ctx) {
	switch (item?.type) {
		case "command_execution":
			return [{ kind: "tool", text: "Esegue un comando" }];
		case "file_change":
			return (Array.isArray(item.changes) ? item.changes : []).map(change => ({
				kind: "tool",
				text: `${VERBI[change?.kind] ?? "Modifica"} ${shortPath(change?.path, ctx)}`
			}));
		case "mcp_tool_call":
			return [{ kind: "tool", text: `Usa ${strumentoMcp(item)}` }];
		case "web_search":
			return [{ kind: "tool", text: `Cerca «${oneLine(item.query)}»` }];
		default:
			return [];
	}
}

// La voce di un elemento finito male, se lo è.
function vocefallimento(item) {
	if (item?.type === "command_execution") {
		const fallito =
			item.status === "failed" ||
			(typeof item.exit_code === "number" && item.exit_code !== 0);
		if (!fallito) return null;
		return NEGATO.test(String(item.aggregated_output ?? ""))
			? { kind: "denied", text: "Permesso negato: un comando" }
			: { kind: "error", text: "Errore in un comando" };
	}
	if (item?.type === "mcp_tool_call" && (item.error || item.status === "failed")) {
		return NEGATO.test(String(item.error?.message ?? ""))
			? { kind: "denied", text: `Permesso negato: ${strumentoMcp(item)}` }
			: { kind: "error", text: `Errore in ${strumentoMcp(item)}` };
	}
	if (item?.type === "file_change" && item.status === "failed")
		return { kind: "error", text: "Errore in una modifica dei file" };
	return null;
}

/**
 * Le voci del diario di una riga di `codex exec --json`, nella forma di
 * Claude; `sessionId` dal thread, `fine` sull'evento che chiude il giro
 * (turn.completed, turn.failed, o un error che resta l'ultimo). Nessun costo:
 * con l'abbonamento ChatGPT non c'è. `diario.tools` ricorda gli elementi già
 * mostrati all'inizio, così la fine non li ripete.
 */
function leggiEvento(evento, diario) {
	const ctx = {
		work: diario?.work ?? "",
		readDirs: diario?.readDirs ?? [],
		tools: diario?.tools ?? new Map()
	};
	const lettura = { voci: [] };
	if (!evento || typeof evento !== "object") return lettura;
	const item = evento.item;
	if (evento.type === "thread.started" && typeof evento.thread_id === "string") {
		lettura.sessionId = evento.thread_id;
	} else if (evento.type === "item.started" && item) {
		lettura.voci = vociElemento(item, ctx);
		if (item.id !== undefined) ctx.tools.set(item.id, { name: item.type });
	} else if (evento.type === "item.completed" && item) {
		const visto = item.id !== undefined && ctx.tools.has(item.id);
		lettura.voci = [...(visto ? [] : vociElemento(item, ctx)), vocefallimento(item)].filter(
			Boolean
		);
	} else if (evento.type === "turn.completed") {
		lettura.voci = [{ kind: "end", text: "Giro finito" }];
		lettura.fine = true;
	} else if (evento.type === "turn.failed") {
		lettura.voci = [{ kind: "end", text: "Giro finito con errore" }];
		lettura.fine = true;
	} else if (evento.type === "error") {
		lettura.voci = [{ kind: "error", text: oneLine(evento.message) || "Errore di Codex" }];
		lettura.fine = true;
	}
	lettura.voci = lettura.voci.map(({ kind, text }) => ({
		kind,
		text: clip(text.trim(), MAX_TEXT)
	}));
	return lettura;
}

function motivoFallimento(codice, ultimo, stderr) {
	const messaggio =
		ultimo?.type === "turn.failed"
			? ultimo.error?.message
			: ultimo?.type === "error"
				? ultimo.message
				: null;
	const testo = String(messaggio ?? "").trim() || String(stderr ?? "").trim();
	if (testo) return testo;
	return codice === 0
		? "Codex non ha restituito un risultato"
		: `Codex è uscito con codice ${codice}`;
}

// L'esito dal codice d'uscita e dall'ultimo evento di fine. L'id della
// sessione lo porta thread.started (vedi leggiEvento), non la fine.
function esito({ codice, ultimo, stderr = "" }) {
	const ok = codice === 0 && ultimo?.type === "turn.completed";
	return {
		ok,
		error: ok ? null : motivoFallimento(codice, ultimo, stderr),
		costUsd: null,
		sessionId: null
	};
}

// ── Le immagini generate ──
//
// Codex salva le immagini generate in <casa>/generated_images/<thread>/, che
// l'agente non può leggere (la casa è chiusa): a consegna riuscita le copia il
// programma in deliverables/documenti/, da dove l'archivio le importa. Il
// recinto dell'agente non si allarga.

function cartellaImmagini(dataDir, thread) {
	return path.join(casaCodex(dataDir), "generated_images", thread);
}

/** Le immagini che la sessione ha già prima del giro (nessuna se è nuova). */
function immaginiPrima({ dataDir = DATA_DIR, sessione }) {
	if (!sessione?.resume || !ID_SICURO.test(String(sessione.id))) return new Set();
	try {
		return new Set(fs.readdirSync(cartellaImmagini(dataDir, String(sessione.id))));
	} catch {
		return new Set();
	}
}

// Copia un file senza seguire collegamenti né sovrascrivere: O_EXCL fallisce
// anche su un collegamento lasciato lì con quel nome.
function copiaEsclusiva(sorgente, destinazione) {
	const { O_RDONLY, O_NOFOLLOW, O_WRONLY, O_CREAT, O_EXCL } = fs.constants;
	const dati = (() => {
		const fd = fs.openSync(sorgente, O_RDONLY | O_NOFOLLOW);
		try {
			return fs.readFileSync(fd);
		} finally {
			fs.closeSync(fd);
		}
	})();
	const fd = fs.openSync(destinazione, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
	try {
		fs.writeFileSync(fd, dati);
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Copia in `<deliverables>/documenti/` le immagini generate nel giro (quelle
 * della sessione `sessionId` che non erano in `prima`). Un file con lo stesso
 * nome già salvato dall'agente resta il suo. Restituisce { copiate, avvisi }.
 */
function conservaImmagini({ dataDir = DATA_DIR, sessionId, prima = new Set(), deliverables }) {
	const avvisi = [];
	if (typeof sessionId !== "string" || !ID_SICURO.test(sessionId)) return { copiate: 0, avvisi };
	const sorgente = cartellaImmagini(dataDir, sessionId);
	let voci;
	try {
		voci = fs.readdirSync(sorgente, { withFileTypes: true });
	} catch {
		return { copiate: 0, avvisi };
	}
	const nuove = voci
		.filter(d => d.isFile() && !prima.has(d.name) && NOME_IMMAGINE.test(d.name))
		.map(d => d.name)
		.sort();
	if (!nuove.length) return { copiate: 0, avvisi };

	// documenti/ dev'essere una cartella vera dentro deliverables/: l'agente in
	// consegna ci scrive e potrebbe averla sostituita con un collegamento.
	const dest = path.join(deliverables, "documenti");
	const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
	try {
		if (!stat) fs.mkdirSync(dest);
		else if (!stat.isDirectory()) throw new Error("documenti/ non è una cartella");
		if (fs.realpathSync(dest) !== path.join(fs.realpathSync(deliverables), "documenti"))
			throw new Error("documenti/ non è una cartella vera");
	} catch (error) {
		avvisi.push(`Immagini generate non copiate: ${error.message}`);
		return { copiate: 0, avvisi };
	}

	let copiate = 0;
	for (const nome of nuove) {
		try {
			if (fs.lstatSync(path.join(sorgente, nome)).size > IMMAGINE_MAX)
				throw new Error("oltre 25 MB");
			copiaEsclusiva(path.join(sorgente, nome), path.join(dest, nome));
			copiate += 1;
		} catch (error) {
			avvisi.push(
				error.code === "EEXIST"
					? `Immagine ${nome} non copiata: in documenti/ c'è già un file con questo nome`
					: `Immagine ${nome} non copiata: ${error.message}`
			);
		}
	}
	return { copiate, avvisi };
}

module.exports = {
	id: ID,
	nome: NOME,
	programma: PROGRAMMA,
	variabile: VARIABILE,
	NOTI,
	FUNZIONI_SPENTE,
	RECINTO_NON_VERIFICATO,
	casaCodex,
	ambienteGiro,
	perShell,
	comandoLogin,
	trova,
	versione,
	controlla,
	modelli,
	recintoCodex,
	pronto,
	spegniNonApplicati,
	prepara,
	leggiEvento,
	esito,
	immaginiPrima,
	conservaImmagini
};
