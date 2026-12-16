"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { FERMATO_DA_TE, FERMATO_IN_PAUSA } = require("./azienda");
const { impronta, protectedFiles } = require("./applica");
const { LETTURA, NESSUN_REPOSITORY, SCRITTURA, permessiOf } = require("./permissions");
const { checkCopiesRoot, preparePluginCopies } = require("./plugin-copies");
const { deniedOf } = require("./policy");
const { ensureIndex } = require("./archivio");
const fornitori = require("./fornitori");
const claude = require("./fornitori/claude");
const { systemPrompt } = require("./prompts");
const { DATA_DIR, orgDbPath } = require("./paths");
const { cartellaVera, documentiDir, isRealDir, taskDir } = require("./store");

const ENV_ALLOWED = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG"];
const STDERR_TAIL = 2000;
const KILL_AFTER = 2000;
const STOP_LIMIT = 4000;
const INTERRUPTED = "Interrotto: il programma è stato spento";
// Il server dello strumento `pagina`, avviato da Claude Code fuori dal sandbox.
const MCP_PAGINA = path.join(__dirname, "mcp-pagina.mjs");
// Il server dello strumento `applica`, avviato allo stesso modo.
const MCP_APPLICA = path.join(__dirname, "mcp-applica.mjs");
// Il server del browser degli agenti, avviato allo stesso modo.
const MCP_BROWSER = path.join(__dirname, "mcp-browser.mjs");
// Il server dello strumento «cervello» (note, documenti e task aperti, in sola
// lettura), avviato allo stesso modo.
const MCP_CERVELLO = path.join(__dirname, "mcp-cervello.mjs");
const SENZA_CERVELLO = "Strumento cervello non disponibile";
const SENZA_NODE_CERVELLO = `${SENZA_CERVELLO}: manca node`;
// La cartella di app: da lì il server cervello trova sqlite3 (node_modules).
const APP_DIR = path.join(__dirname, "..");
const PROVA_SQLITE3_MS = 20000;
const NPM_REGISTRY = "registry.npmjs.org";
const NODE_OUTSIDE = "Node non è in una cartella sua: avvia la bacheca con il Node di nvm";
// La modalità sviluppo è solo per i dipendenti Claude (vincoli del lavoro sui fornitori).
const SVILUPPO_SOLO_CLAUDE =
	"La modalità sviluppo è solo per i dipendenti Claude: toglila dal modulo o scegli Claude";
const NOT_NODE =
	"Lo sviluppatore e il browser degli agenti hanno bisogno di node, e il programma non gira con node: indica il percorso di node con AI_COMPANY_NODE (l'app per Mac lo cerca nel PATH di login)";

// I giri in corso: il processo, il suo esito e l'organizzazione, perché la
// pausa di un'azienda fermi solo i suoi. `interrupted`: il motivo per cui il
// programma ha fermato un processo, che diventa l'errore del giro.
const running = new Map();
const interrupted = new WeakMap();
// Le organizzazioni fermate dalla pausa (stopOrg), finché la ripresa non le
// libera (releaseOrg): nessun giro loro parte, anche se arriva al runner dopo
// stopOrg perché il flusso aveva controllato la pausa un attimo prima. Così la
// pausa non dipende dall'ordine in cui Moleculer consegna le chiamate.
const stoppedOrgs = new Set();
// Allo stesso modo i task fermati a mano (stopTask, `${orgId}/${taskId}`),
// finché il flusso non li libera a giro chiuso (releaseTask).
const stoppedTasks = new Set();

function cleanEnv(env) {
	return Object.fromEntries(
		ENV_ALLOWED.filter(key => env[key] !== undefined).map(key => [key, env[key]])
	);
}

// La cartella della versione di Node del programma (bin/ e lib/node_modules/npm),
// che lo sviluppatore legge in consegna. Si ricava da execPath, ma si apre solo
// se è davvero una cartella di Node: con un node in ~/bin aprirebbe tutta la
// home (la chiave, ~/.ssh). Mai la home né una cartella che la contiene,
// confrontate dopo aver risolto i collegamenti.
function nodeDir(execPath = process.execPath, home = os.homedir()) {
	let dir;
	let realHome;
	try {
		dir = fs.realpathSync(path.dirname(path.dirname(execPath)));
		realHome = fs.realpathSync(home);
	} catch {
		throw new Error(NODE_OUTSIDE);
	}
	const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
	const holdsHome = dir === realHome || realHome.startsWith(prefix);
	const npm = fs.statSync(path.join(dir, "lib", "node_modules", "npm"), {
		throwIfNoEntry: false
	});
	if (holdsHome || !npm?.isDirectory()) throw new Error(NODE_OUTSIDE);
	return dir;
}

// Il node con cui partono i server MCP e che lo sviluppatore usa. Dentro l'app
// per Mac il programma gira col binario di Electron (process.execPath), che
// senza ELECTRON_RUN_AS_NODE non fa da node: lì l'app passa AI_COMPANY_NODE.
// Un file che non si chiama node, o che non c'è, non va: i server MCP non
// partirebbero e Claude Code continuerebbe senza i loro strumenti, in silenzio.
// `messaggio`: chi ha bisogno di node (la verifica del recinto ha il suo).
function agentNode(execPath, messaggio = NOT_NODE) {
	let ok = false;
	try {
		ok = /^node(js)?(\.exe)?$/i.test(path.basename(execPath)) && fs.statSync(execPath).isFile();
	} catch {
		ok = false;
	}
	if (!ok) throw new Error(`${messaggio} (ora: ${execPath})`);
	return execPath;
}

// Il server cervello ha bisogno di sqlite3 sotto il node degli agenti: il
// binding è nativo (arm64), un node di un'altra architettura non lo carica e il
// server uscirebbe subito, lasciando il dipendente senza strumento. Una prova
// vera, una volta per node: null se sqlite3 si carica, se no la causa.
function provaSqlite3(execPath, cwd = APP_DIR) {
	const prova = spawnSync(execPath, ["-e", "require('sqlite3')"], {
		cwd,
		timeout: PROVA_SQLITE3_MS,
		encoding: "utf8",
		stdio: ["ignore", "ignore", "pipe"],
		env: cleanEnv(process.env)
	});
	if (prova.error) return `sqlite3 non si prova con ${execPath}: ${prova.error.message}`;
	if (prova.status === 0) return null;
	const righe = String(prova.stderr ?? "")
		.split("\n")
		.map(riga => riga.trim())
		.filter(Boolean);
	// Di solito la riga «Error: …» sta in cima; in coda ci sono i passi dello stack.
	const causa = righe.find(riga => /error/i.test(riga)) ?? righe[0];
	return `sqlite3 non si carica con ${execPath}: ${(causa ?? `esce con ${prova.status}`).slice(0, 300)}`;
}

// Lo sviluppatore usa il Node del programma (npm, build del tema) e git sulla
// sua copia. Node va in testa al PATH: lanciato fuori da un terminale il
// programma può avere un PATH senza nvm. git, senza le prime due variabili,
// si ferma leggendo ~/.gitconfig, chiuso dal sandbox; senza identità non
// committa. Anche in analisi, per leggere la copia con git.
function developerEnv(env, { nome, delivery, work, execPath }) {
	const email = `${nome}@agenti.ai-company.invalid`;
	return {
		...env,
		PATH: [path.dirname(execPath), env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"].join(":"),
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: nome,
		GIT_AUTHOR_EMAIL: email,
		GIT_COMMITTER_NAME: nome,
		GIT_COMMITTER_EMAIL: email,
		// npm gira solo in consegna; la sua cache sta nell'unica cartella
		// scrivibile, ~/.npm è chiusa.
		...(delivery ? { npm_config_cache: path.join(work, ".npm") } : {})
	};
}

// Cosa cambia per lo sviluppatore. In analisi legge la sua copia del repo e
// basta; in consegna la scrive, usa Node e npm e prova le pagine della 8093
// con lo strumento `pagina` (la sua shell la 8093 non la raggiunge).
function developerSetup({ dir, delivery, node, execPath }) {
	const cloneDir = path.join(dir, "repo");
	if (!delivery) return { settings: { cloneDir }, mcpConfig: null };
	return {
		settings: {
			cloneDir,
			extraRead: [node],
			extraDomains: [NPM_REGISTRY],
			tools: ["mcp__sito__pagina"]
		},
		mcpConfig: {
			mcpServers: { sito: { command: execPath, args: [MCP_PAGINA] } }
		}
	};
}

// Le cartelle in scrittura dell'agente (permessi.cartelle): si leggono
// sempre, si scrivono in consegna. Un agente sviluppatore che ne ha non ha la
// copia: Node e npm in consegna, come nella copia. Con i siti locali
// (permessi.sitiLocali, le loro porte) lo strumento `pagina` legge quei siti,
// in analisi e in consegna; lo sviluppatore con la copia ha già il suo, sulla 8093.
// `applica`: le cartelle in scrittura con i comandi per applicare
// ({ percorso, dir, comandi }); i file che i comandi usano non si scrivono mai,
// e in consegna l'agente lancia i comandi con lo strumento `applica`, con
// l'impronta di quei file presa qui, prima del giro.
function folderSetup({
	workDirs,
	porte = [],
	delivery,
	developer,
	node,
	execPath,
	applica = [],
	env = {}
}) {
	const npm = developer && delivery && workDirs.length > 0;
	const protetti = applica.flatMap(c =>
		protectedFiles(c.comandi).map(rel => path.join(c.dir, rel))
	);
	const conApplica = delivery && applica.length > 0;
	const cartelle = applica.map(c => ({
		...c,
		impronta: impronta(c.dir, protectedFiles(c.comandi))
	}));
	// PATH e HOME del programma: docker e la sua configurazione.
	const ambiente = Object.fromEntries(["PATH", "HOME"].filter(k => env[k]).map(k => [k, env[k]]));
	return {
		settings: {
			workDirs,
			extraRead: npm ? [node] : [],
			extraDomains: npm ? [NPM_REGISTRY] : [],
			protectedFiles: protetti,
			tools: [
				...(porte.length ? ["mcp__sito__pagina"] : []),
				...(conApplica ? ["mcp__applica__applica"] : [])
			]
		},
		mcpServers: {
			...(porte.length
				? {
						sito: {
							command: execPath,
							args: [MCP_PAGINA, ...porte.flatMap(p => ["--porta", String(p)])]
						}
					}
				: {}),
			...(conApplica
				? {
						applica: {
							command: execPath,
							args: [MCP_APPLICA, "--cartelle", JSON.stringify(cartelle)],
							env: ambiente
						}
					}
				: {})
		}
	};
}

// Il browser dell'agente, in analisi e in consegna: legge e fotografa solo i
// siti del suo permesso. Le foto vanno in work/foto, che l'agente legge già;
// la cartella del task serve al server per controllare che work/ non sia
// stata sostituita da un collegamento (lib/mcp-browser).
function browserSetup({ browser, dir, work, execPath }) {
	if (!browser.attivo) return { tools: [], mcpServers: {} };
	return {
		tools: ["mcp__browser__apri", "mcp__browser__foto"],
		mcpServers: {
			browser: {
				command: execPath,
				args: [
					MCP_BROWSER,
					"--siti",
					JSON.stringify(browser.siti),
					"--foto",
					path.join(work, "foto"),
					"--cartella-task",
					dir
				]
			}
		}
	};
}

// Lo strumento «cervello» di un giro: apre in sola lettura il database
// dell'organizzazione e gira fuori dal recinto, come `pagina` (per Codex il
// recinto non cambia: i server MCP non ne fanno parte).
function cervelloSetup({ orgId, execPath, server = MCP_CERVELLO }) {
	return {
		tools: ["mcp__cervello__cerca", "mcp__cervello__leggi", "mcp__cervello__argomenti"],
		mcpServers: {
			cervello: {
				command: execPath,
				args: [server, "--db", orgDbPath(orgId), "--org", orgId]
			}
		}
	};
}

function parseLine(line) {
	if (!line.trim()) return null;
	try {
		const parsed = JSON.parse(line);
		return parsed && typeof parsed === "object" ? parsed : null;
	} catch {
		return null;
	}
}

// Vero finché nel gruppo di processi c'è ancora qualcuno.
function groupAlive(pid) {
	try {
		process.kill(-pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}

// Chiude quello che l'agente ha lasciato acceso nel suo gruppo di processi
// (un `sleep &`, un server di prova): un processo vivo dopo il giro potrebbe
// cambiare la copia mentre il programma la usa. Prima SIGTERM, poi SIGKILL a
// chi dopo KILL_AFTER è ancora lì. Un processo che si è fatto un gruppo suo
// (setsid) sfugge: per questo il programma non si fida comunque della copia.
async function closeGroup(pid) {
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		// ESRCH: nel gruppo non c'era più nessuno.
		return;
	}
	const end = Date.now() + KILL_AFTER;
	while (Date.now() < end) {
		await new Promise(resolve => setTimeout(resolve, 50));
		if (!groupAlive(pid)) return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		return;
	}
	// SIGKILL non si può ignorare: si aspetta solo che il sistema li tolga.
	const killed = Date.now() + KILL_AFTER;
	while (groupAlive(pid) && Date.now() < killed)
		await new Promise(resolve => setTimeout(resolve, 20));
}

// Lancia il programma di un fornitore e ne segue il giro. Il processo, il suo
// gruppo, il log e l'arresto sono uguali per tutti; cosa significa una riga
// d'uscita e com'è andato il giro lo dice l'`adattatore`. `onEvent` riceve ogni
// evento già interpretato (`onEvent(evento, lettura)`), `diario` è lo stato che
// l'adattatore ricorda fra un evento e l'altro (work, readDirs, tools).
function runProcesso({
	adattatore,
	bin,
	args,
	cwd,
	env,
	logPath,
	onEvent,
	diario,
	files = [],
	cartelle = [],
	orgId = null,
	taskId = null
}) {
	// Il risultato: { ok, error, costUsd } e, se il programma ha detto la sua
	// sessione, sessionId (Codex la decide lui: va salvata per riprenderla).
	// Nello stesso passo sincrono dello spawn: o stopOrg è già passato e il
	// giro non parte, o il processo è in `running` e stopOrg lo vede.
	if (orgId !== null && stoppedOrgs.has(orgId))
		return Promise.resolve({ ok: false, error: FERMATO_IN_PAUSA, costUsd: null });
	if (taskId !== null && stoppedTasks.has(`${orgId}/${taskId}`))
		return Promise.resolve({ ok: false, error: FERMATO_DA_TE, costUsd: null });
	let child;
	const outcome = new Promise(resolve => {
		const log = fs.createWriteStream(logPath);
		log.on("error", error => console.error(`Log non scrivibile: ${error.message}`));
		// Le cartelle e i file che l'adattatore vuole accanto al giro (la cartella
		// dei file temporanei, istruzioni, configurazione). Le cartelle vere,
		// mai un collegamento lasciato lì dall'agente (cartellaVera).
		try {
			for (const dir of cartelle) cartellaVera(dir);
			for (const file of files) {
				fs.mkdirSync(path.dirname(file.path), { recursive: true });
				fs.writeFileSync(file.path, file.contenuto);
			}
		} catch (error) {
			log.destroy();
			resolve({
				ok: false,
				error: `File del giro non scrivibili: ${error.message}`,
				costUsd: null
			});
			return;
		}
		// Un gruppo di processi suo: allo spegnimento i segnali raggiungono anche i
		// comandi lanciati dall'agente, che altrimenti terrebbero aperte le pipe.
		child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });

		let buffer = "";
		// L'evento che chiude il giro (quello che l'adattatore segna con `fine`),
		// le voci del diario di tutto il giro, per l'esito, e l'ultima sessione
		// vista (Codex la dice all'inizio, Claude a ogni riga).
		let ultimo = null;
		let sessionId = null;
		const voci = [];
		const ctx = diario ?? { work: cwd, readDirs: [], tools: new Map() };
		let stderr = "";

		// Ogni riga va a chi ascolta mentre arriva; un suo errore non ferma il giro.
		const handle = line => {
			const event = parseLine(line);
			if (!event) return;
			let lettura = { voci: [] };
			try {
				lettura = adattatore.leggiEvento(event, ctx);
			} catch (error) {
				console.error(`Diario: ${error.message}`);
			}
			voci.push(...lettura.voci);
			if (lettura.fine) ultimo = event;
			if (typeof lettura.sessionId === "string") sessionId = lettura.sessionId;
			try {
				onEvent?.(event, lettura);
			} catch (error) {
				console.error(`Diario: ${error.message}`);
			}
		};

		// Testo, non byte: una lettera accentata spezzata fra due pezzi di stdout
		// si ricompone invece di diventare «��».
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", chunk => {
			log.write(chunk);
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop();
			lines.forEach(handle);
		});
		child.stderr.on("data", chunk => {
			stderr = (stderr + chunk).slice(-STDERR_TAIL);
		});

		const finish = value => {
			if (log.destroyed) resolve(value);
			else log.end(() => resolve(value));
		};
		child.on("error", error =>
			finish({
				ok: false,
				error: `Impossibile avviare ${adattatore.programma ?? adattatore.nome}: ${error.message}`,
				costUsd: null
			})
		);
		// All'uscita del programma, non alla chiusura delle pipe: un processo
		// lasciato che tiene aperto stdout farebbe aspettare il giro per sempre.
		let closed = Promise.resolve();
		child.on("exit", () => {
			closed = closeGroup(child.pid);
		});
		child.on("close", code => {
			handle(buffer);
			buffer = "";
			const stopped = interrupted.get(child);
			const fine = adattatore.esito({ codice: code, ultimo, voci, stderr });
			const ok = !stopped && fine.ok;
			const error = stopped ?? (ok ? null : fine.error);
			closed.then(() =>
				finish({
					ok,
					error,
					costUsd: fine.costUsd ?? null,
					sessionId: fine.sessionId ?? sessionId
				})
			);
		});
	});
	// Se i file non si sono potuti scrivere, il processo non c'è mai stato.
	if (child) {
		running.set(child, { outcome, orgId, taskId });
		outcome.finally(() => running.delete(child));
	}
	return outcome;
}

// Il giro di Claude Code: il caso di oggi di runProcesso.
function runClaude(opzioni) {
	return runProcesso({ adattatore: claude, ...opzioni });
}

function createExecutor({
	aiRoot,
	repoRoot,
	bin,
	env = process.env,
	home = os.homedir(),
	// Il node degli agenti: AI_COMPANY_NODE se c'è (l'app per Mac), altrimenti
	// quello con cui gira il programma.
	execPath = env.AI_COMPANY_NODE || process.execPath,
	// La cartella dati: lì la casa Codex e l'esito della verifica del suo recinto.
	dataDir = DATA_DIR,
	// Il file del server cervello e la prova che sqlite3 si carica sotto il node
	// degli agenti (iniettabili per le prove).
	mcpCervello = MCP_CERVELLO,
	provaCervello = provaSqlite3,
	emit = () => {}
}) {
	// L'esito della prova di sqlite3, per node: una volta sola, non a ogni giro.
	const provate = new Map();
	const provaPerNode = node => {
		if (!provate.has(node)) provate.set(node, provaCervello(node));
		return provate.get(node);
	};
	// Organizzazione, agente e azienda (missione, obiettivi, agenti) li
	// carica il flusso dal database: qui non si legge nessun file di
	// configurazione. Ogni passo dell'agente diventa una voce del diario del
	// giro `runId`, emessa come evento `ai.activity`.
	return async function execute({
		org,
		agent,
		task,
		phase,
		prompt,
		session,
		runId,
		azienda,
		strumentoCervello = false
	}) {
		let copies;
		try {
			if (!agent) return { ok: false, error: `L'agente ${task.agente} non esiste` };
			// Il fornitore dell'agente (Claude se non ne ha uno): un fornitore
			// sconosciuto ferma il giro qui, con il suo messaggio.
			const fornitore = fornitori.get(agent.fornitore ?? claude.id);
			// Un'AI che l'organizzazione ha spento (o non ha mai acceso, GPT):
			// il giro si ferma prima di ogni altra cosa.
			if (!fornitori.usabile(org.fornitori, fornitore.id))
				return { ok: false, error: fornitori.nonAttivo(fornitore.id) };
			const perClaude = fornitore.id === claude.id;
			const plugins = agent.plugins ?? [];
			// Plugin e skill sono di Claude Code: un dipendente GPT non ne ha.
			if (perClaude && plugins.length === 0) {
				return {
					ok: false,
					error: `L'agente ${agent.nome} non ha plugin: sceglili nel suo modulo`
				};
			}

			// Il punto della situazione è un'analisi semplice anche per lo
			// sviluppatore: niente copia, cartelle tutte in sola lettura, niente
			// sito locale né comandi per applicare.
			const punto = task.tipo === "punto";
			// La modalità sviluppo (copia ../repo, pacchetto del ramo) c'è solo
			// per Claude: i prompt dello sviluppatore non valgono per un altro.
			if (!perClaude && !punto && agent.sviluppo === true)
				return { ok: false, error: SVILUPPO_SOLO_CLAUDE };
			const developer = !punto && agent.sviluppo === true;

			// Il programma: per Claude quello del servizio (CLAUDE_BIN), se c'è;
			// altrimenti lo cerca l'adattatore. Se non c'è, il giro non parte.
			const programma = (perClaude && bin) || fornitore.trova(env);
			if (!programma) {
				return {
					ok: false,
					error: `${fornitore.programma} non trovato: installalo o indica il percorso del programma nelle impostazioni dell'app (${fornitore.variabile})`
				};
			}
			// Il recinto di Codex vale solo per la versione che la verifica ha
			// provato; i permessi che non applica si spengono qui, anche per gli
			// agenti di prima (ricerca e lettura web accese).
			const stato = fornitore.pronto
				? await fornitore.pronto({ bin: programma, dataDir })
				: { ok: true, permessiNonApplicati: [] };
			if (!stato.ok) return { ok: false, error: stato.error };
			const nonApplicati = stato.permessiNonApplicati;

			// Un agente di prima, senza permessi salvati, ha ricerca e lettura web.
			const permessi = nonApplicati.length
				? fornitore.spegniNonApplicati(permessiOf(agent.permessi), nonApplicati)
				: permessiOf(agent.permessi);
			// Le cartelle dell'agente, assolute; quelle in scrittura tolgono la
			// copia allo sviluppatore. Il punto senza repository lavora senza
			// cartelle: misura con le credenziali e la rete.
			const cartelle = (punto && !repoRoot ? [] : permessi.cartelle).map(c => ({
				...c,
				...(punto && { permesso: LETTURA }),
				dir: repoRoot ? path.join(repoRoot, c.percorso) : null
			}));
			const workDirs = cartelle.filter(c => c.permesso === SCRITTURA).map(c => c.dir);
			const clone = developer && workDirs.length === 0;
			const porte = clone || punto ? [] : permessi.sitiLocali;
			// Anche in analisi: meglio fermarsi prima del lavoro che alla consegna.
			const conComandi = cartelle.some(c => c.permesso === SCRITTURA && c.applica.length);
			if (developer || permessi.browser.attivo || porte.length || conComandi)
				agentNode(execPath);
			const node = developer ? nodeDir(execPath, home) : null;

			const dir = taskDir(aiRoot, org.id, task.id);
			// Cartelle salvate quando c'era un repository, che ora non c'è.
			if (!repoRoot && cartelle.length) return { ok: false, error: NESSUN_REPOSITORY };
			const missing = cartelle.find(c => !isRealDir(c.dir));
			if (missing) return { ok: false, error: `Cartella mancante: ${missing.percorso}` };
			const readDirs = cartelle.map(c => c.dir);
			const readOnly = cartelle.filter(c => c.permesso !== SCRITTURA).map(c => c.dir);
			// Un --plugin-dir per ogni plugin dell'agente, aperto in lettura: la
			// sua copia con le sole skill scelte, mai la cartella installata.
			// Solo per Claude.
			if (perClaude) {
				checkCopiesRoot({ aiRoot, repoRoot, home });
				copies = preparePluginCopies({ plugins, skills: agent.skill ?? [], home, runId });
			}
			const pluginDirs = copies?.dirs ?? [];
			const fase = punto ? "analisi" : phase;
			const delivery = fase === "consegna";
			const applica = cartelle
				.filter(c => c.permesso === SCRITTURA && c.applica.length)
				.map(c => ({ percorso: c.percorso, dir: c.dir, comandi: c.applica }));
			const folder = folderSetup({
				workDirs,
				porte,
				delivery,
				developer,
				node,
				execPath,
				applica,
				env
			});
			const dev = clone
				? developerSetup({ dir, delivery, node, execPath })
				: { settings: folder.settings, mcpConfig: { mcpServers: folder.mcpServers } };
			const work = path.join(dir, "work");
			const browser = browserSetup({ browser: permessi.browser, dir, work, execPath });
			// Lo strumento «cervello» col prompt leggero (la mappa corta al posto dei
			// task aperti e dell'indice): vanno sempre insieme. I server MCP hanno
			// bisogno di un node vero; senza, il giro parte come prima e il diario lo dice.
			let cervello = { tools: [], mcpServers: {} };
			let senzaCervello = null;
			if (strumentoCervello === true && azienda?.mappa) {
				try {
					agentNode(execPath);
				} catch {
					senzaCervello = SENZA_NODE_CERVELLO;
				}
				if (!senzaCervello && !fs.existsSync(mcpCervello))
					senzaCervello = `${SENZA_CERVELLO}: manca il file ${mcpCervello}`;
				const causa = senzaCervello ? null : provaPerNode(execPath);
				if (causa) senzaCervello = `${SENZA_CERVELLO}: ${causa}`;
				if (!senzaCervello)
					cervello = cervelloSetup({ orgId: org.id, execPath, server: mcpCervello });
			}
			const conCervello = Object.keys(cervello.mcpServers).length > 0;
			// Un solo --mcp-config: sito (dello sviluppatore o locale), browser e cervello insieme.
			const mcpServers = {
				...dev.mcpConfig?.mcpServers,
				...browser.mcpServers,
				...cervello.mcpServers
			};
			// L'archivio dei documenti dell'azienda: sempre in lettura, in ogni giro.
			// Si scrive solo dal programma, a consegna riuscita. extraRead e non
			// readDirs: quelle sono repository git (listDeniedFiles). La cartella
			// c'è anche in un'organizzazione senza documenti, con indice.md (vuoto)
			// che il prompt di sistema cita.
			const archivio = documentiDir(aiRoot, org.id);
			ensureIndex(archivio);
			// I domini: senza la rete per dominio nel recinto, nemmeno quelli
			// dell'organizzazione.
			const domini = nonApplicati.includes("domini")
				? []
				: [...new Set([...org.domains, ...permessi.domini])];
			// Gli ingressi di buildSettings: l'adattatore li traduce nel recinto
			// del suo programma (impostazioni di Claude Code, profilo di Codex).
			const recinto = {
				phase: fase,
				taskDir: dir,
				readDirs,
				deniedFiles: deniedOf(readOnly, workDirs),
				pluginDirs,
				credentialFiles: permessi.credenziali,
				domains: domini,
				webSearch: permessi.ricerca,
				webFetch: permessi.letturaWeb,
				...dev.settings,
				// Dopo lo spread: la copia dello sviluppatore porta già il suo node.
				extraRead: [...(dev.settings.extraRead ?? []), archivio],
				// In analisi le cartelle di lavoro sono chiuse in scrittura, .git
				// compreso: il punto chiude così tutte le sue.
				...(punto && { workDirs: readOnly }),
				tools: [...(dev.settings.tools ?? []), ...browser.tools, ...cervello.tools]
			};
			const diary = { work, readDirs, tools: new Map() };
			const nota = (kind, text) =>
				emit("ai.activity", {
					runId,
					orgId: org.id,
					taskId: task.id,
					agente: agent.nome,
					at: Date.now(),
					kind,
					text
				});
			// Una volta per giro, per natura: questo è il giro.
			if (senzaCervello) nota("error", senzaCervello);
			const onEvent = (event, lettura) => {
				for (const { kind, text } of lettura.voci) nota(kind, text);
			};
			const giroEnv = developer
				? developerEnv(cleanEnv(env), { nome: agent.nome, delivery, work, execPath })
				: cleanEnv(env);
			const logPath = path.join(work, `run-${Date.now()}.jsonl`);
			// Per un dipendente GPT niente skill né sviluppo nel prompt di sistema.
			const perPrompt = !perClaude
				? { ...agent, sviluppo: false, skill: [] }
				: punto
					? { ...agent, sviluppo: false }
					: agent;
			const perSistema = conCervello ? { ...azienda, strumentoCervello: true } : azienda;
			const pronto = fornitore.prepara({
				bin: programma,
				prompt,
				sistema: systemPrompt(perPrompt, perSistema, Date.now(), {
					cartelle,
					porte,
					credenziali: permessi.credenziali,
					archivio
				}),
				sessione: session,
				recinto,
				pluginDirs,
				mcpServers,
				modello: agent.modello,
				dataDir,
				env: giroEnv,
				cwd: work,
				logPath
			});
			// Le immagini generate in una consegna di Codex: quelle che la sessione
			// aveva già non sono di questo giro.
			const immagini = fornitore.conservaImmagini && delivery;
			const prima = immagini
				? fornitore.immaginiPrima({
						dataDir,
						sessione: { id: session?.id, resume: pronto.ripresa === true }
					})
				: null;
			const esito = await runProcesso({
				adattatore: fornitore,
				bin: pronto.bin,
				args: pronto.args,
				cwd: pronto.cwd,
				env: pronto.env,
				files: pronto.files,
				cartelle: pronto.cartelle ?? [],
				logPath,
				diario: diary,
				onEvent,
				orgId: org.id,
				taskId: task.id
			});
			if (immagini && esito.ok) {
				const { copiate, avvisi } = fornitore.conservaImmagini({
					dataDir,
					sessionId: esito.sessionId,
					prima,
					deliverables: path.join(dir, "deliverables")
				});
				for (const avviso of avvisi) nota("error", avviso);
				if (copiate > 0)
					nota(
						"text",
						copiate === 1
							? "Copiata 1 immagine generata in documenti/"
							: `Copiate ${copiate} immagini generate in documenti/`
					);
			}
			// L'impronta del recinto della sessione (Codex): il flusso la salva con
			// la sessione, per riprenderla solo con lo stesso recinto.
			return pronto.sessioneRecinto
				? { ...esito, sessioneRecinto: pronto.sessioneRecinto }
				: esito;
		} catch (error) {
			return { ok: false, error: error.message };
		} finally {
			// Anche su errore e allo spegnimento: stopAll aspetta la fine del giro.
			try {
				copies?.cleanup();
			} catch (error) {
				console.error(`Copie dei plugin: ${error.message}`);
			}
		}
	};
}

// L'esito dell'agente va ancora scritto nel task: si aspetta che il processo
// sia chiuso, non solo che il segnale sia partito. Prima SIGTERM, poi SIGKILL
// a chi non ha chiuso; oltre STOP_LIMIT si va avanti comunque. Il primo motivo
// resta: un giro fermato dalla pausa e poi dallo spegnimento si rilancia
// ancora con «Riprendi e rilancia».
function stopChildren(children, reason) {
	const signal = name => {
		for (const child of children) {
			if (!interrupted.has(child)) interrupted.set(child, reason);
			try {
				process.kill(-child.pid, name);
			} catch {
				// Il gruppo è già chiuso.
			}
		}
	};
	signal("SIGTERM");
	const kill = setTimeout(() => signal("SIGKILL"), KILL_AFTER);
	let limit;
	return Promise.race([
		Promise.all(children.map(child => running.get(child)?.outcome)),
		new Promise(resolve => {
			limit = setTimeout(resolve, STOP_LIMIT);
		})
	]).finally(() => {
		clearTimeout(kill);
		clearTimeout(limit);
	});
}

/** Allo spegnimento: tutti i giri. */
function stopAll() {
	return stopChildren([...running.keys()], INTERRUPTED);
}

/**
 * La pausa di un'azienda: solo i giri della sua organizzazione. Da qui in poi
 * i suoi giri non partono più, finché releaseOrg.
 */
function stopOrg(orgId) {
	stoppedOrgs.add(orgId);
	const children = [...running].filter(([, run]) => run.orgId === orgId).map(([child]) => child);
	return stopChildren(children, FERMATO_IN_PAUSA);
}

/**
 * «Ferma» sul task: solo il suo giro, se è in corso. Come per la pausa, da qui
 * il task non parte più finché releaseTask: il giro poteva essere ancora in
 * preparazione e arrivare dopo.
 */
function stopTask(orgId, taskId) {
	stoppedTasks.add(`${orgId}/${taskId}`);
	const children = [...running]
		.filter(([, run]) => run.orgId === orgId && run.taskId === taskId)
		.map(([child]) => child);
	return stopChildren(children, FERMATO_DA_TE);
}

/** A giro chiuso, il task fermato torna a poter partire (Riprova). */
function releaseTask(orgId, taskId) {
	stoppedTasks.delete(`${orgId}/${taskId}`);
}

/** La ripresa di un'azienda: i suoi giri tornano a partire. */
function releaseOrg(orgId) {
	stoppedOrgs.delete(orgId);
}

module.exports = {
	// Il resto di Claude sta in fornitori/claude; buildArgs resta qui per chi lo importa da sempre.
	buildArgs: claude.buildArgs,
	agentNode,
	cleanEnv,
	provaSqlite3,
	runClaude,
	runProcesso,
	createExecutor,
	nodeDir,
	releaseOrg,
	releaseTask,
	stopAll,
	stopOrg,
	stopTask
};
