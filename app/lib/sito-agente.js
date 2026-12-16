"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// Il WordPress di prova dello sviluppatore (:8093): un progetto compose a parte,
// chiuso verso internet, con una copia ripulita del database della :8090.
const PROGETTO = "qrevely-sito-agente";
const COMPOSE = path.join(__dirname, "..", "sito-agente", "docker-compose.yml");
const PULIZIA = path.join(__dirname, "..", "sito-agente", "pulizia.sql");
// Il database della :8090: da lì si legge soltanto, con mariadb-dump.
const DB_SITO = "qrevely-sito-db-1";
const PREFISSO = /^[A-Za-z0-9_]+$/;

// Dentro i container le credenziali arrivano per ambiente e il comando nomina
// solo le variabili: in argv (visibile in `ps`) non c'è mai un valore.
const DUMP =
	'exec mariadb-dump --single-transaction --no-tablespaces --hex-blob -u"$SITO_DB_UTENTE" "$SITO_DB_NOME"';
// Nel db della 8093 le credenziali sono già nell'ambiente del container (compose).
const CLIENT = 'MYSQL_PWD="$MARIADB_PASSWORD" exec mariadb -u"$MARIADB_USER" "$MARIADB_DATABASE"';

// Esegue un comando senza shell. Con `riservato` l'errore non riporta lo stderr:
// il client di MariaDB vi ripete il pezzo di SQL che non va, cioè righe del dump.
function eseguiComando(cmd, args, opts = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
			env: { ...process.env, ...opts.env },
			stdio: ["pipe", "pipe", "pipe"]
		});
		const out = [];
		let err = "";
		child.stdout.on("data", chunk => out.push(chunk));
		child.stderr.on("data", chunk => {
			err = (err + chunk).slice(-2000);
		});
		child.on("error", reject);
		child.on("close", code => {
			if (code === 0) return resolve({ stdout: Buffer.concat(out).toString("utf8") });
			const dettaglio = opts.riservato ? "" : `: ${err.trim()}`;
			// argv non contiene valori riservati (vedi sopra): si può riportare.
			reject(new Error(`${cmd} ${args.join(" ")} uscito con ${code}${dettaglio}`));
		});
		child.stdin.on("error", () => {});
		child.stdin.end(opts.input ?? "");
	});
}

// Il .env del sito: solo righe CHIAVE=valore, i commenti si saltano.
function leggiEnv(file) {
	const env = {};
	for (const riga of fs.readFileSync(file, "utf8").split("\n")) {
		const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(riga);
		if (!m) continue;
		env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
	}
	return env;
}

// Uno start superato da uno stop (o da un altro start) mentre aspettava un passo.
class Annullata extends Error {
	constructor() {
		super("Accensione annullata");
	}
}

async function attendi(risponde, attesa, intervallo) {
	const fine = Date.now() + attesa;
	for (;;) {
		if (await risponde()) return true;
		if (Date.now() + intervallo > fine) return false;
		await new Promise(r => setTimeout(r, intervallo));
	}
}

// Qualsiasi risposta di WordPress va bene; un 5xx no (nginx dà 502 finché
// wordpress non è su, WordPress dà 500 se non trova il database).
function rispondeHttp(url) {
	return async () => {
		try {
			const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
			return res.status < 500;
		} catch {
			return false;
		}
	};
}

function createSitoAgente({
	siteDir,
	run = eseguiComando,
	port = 8093,
	attesa = 60_000,
	intervallo = 1000,
	risponde = rispondeHttp(`http://127.0.0.1:${port}/`)
}) {
	// Valori per il compose: la password vive solo qui e nell'ambiente dei comandi.
	let ambiente = null;
	// Ogni start e ogni stop la fanno avanzare: uno start rimasto appeso (Docker
	// fermo, il Mac sospeso) che riprende dopo lo stop vede che non è più il
	// suo turno e non accende più nulla.
	let generazione = 0;
	// La generazione fissata dall'ultimo stop: finché nessuno start nuovo è
	// partito, la 8093 deve restare spenta.
	let fermataAl = null;

	const argv = args => ["compose", "-p", PROGETTO, "-f", COMPOSE, ...args];

	// Solo con l'ambiente di uno start in corso: senza, il compose monterebbe
	// cartelle a caso come copia e sito.
	function compose(args, opts = {}) {
		if (!ambiente) throw new Error("Sito di prova spento: nessun ambiente per il compose");
		return run("docker", argv(args), { ...opts, env: { ...ambiente, ...opts.env } });
	}

	// Lo spegnimento non monta niente, ma il compose vuole tutte le variabili:
	// copia e sito puntano a una cartella vuota fatta apposta, mai al sito di
	// Alessandro (con il suo .env).
	async function down() {
		const vuota = fs.mkdtempSync(path.join(os.tmpdir(), "sito-agente-spento-"));
		try {
			await run("docker", argv(["down", "-v", "--remove-orphans"]), {
				env: {
					SITO_AGENTE_DB_PASSWORD: "spento",
					SITO_AGENTE_PREFISSO: "spento",
					SITO_AGENTE_PORTA: String(port),
					COPIA: vuota,
					SITO: vuota
				}
			});
		} finally {
			fs.rmSync(vuota, { recursive: true, force: true });
		}
	}

	// copyDir: la radice della copia dello sviluppatore, già risolta (realpath).
	// Il compose la monta tutta, in sola lettura, e il tema è un link fatto
	// dentro il container (vedi docker-compose.yml).
	async function start({ copyDir }) {
		const mia = ++generazione;
		// Dopo ogni passo: se nel frattempo è arrivato uno stop (o un altro
		// start), questo start si ferma qui. Il comando appena finito (un up
		// partito prima dello stop) può aver riacceso qualcosa dopo il down
		// dello stop: se dopo quello stop non è partito nessuno start nuovo, si
		// rispegne; se c'è uno start nuovo la 8093 è sua e non si tocca.
		const ancoraMia = async () => {
			if (mia === generazione) return;
			if (generazione === fermataAl)
				await down().catch(err =>
					console.error(`Sito di prova: spegnimento non riuscito (${err.message})`)
				);
			throw new Annullata();
		};
		const env = leggiEnv(path.join(siteDir, ".env"));
		const prefisso = env.TABLE_PREFIX ?? "";
		if (!PREFISSO.test(prefisso))
			throw new Error("Prefisso delle tabelle non valido nel .env del sito");
		if (!env.DB_NAME || !env.DB_USER || !env.DB_PASSWORD)
			throw new Error("Credenziali del database mancanti nel .env del sito");
		const pulizia = fs.readFileSync(PULIZIA, "utf8").replaceAll("{{prefisso}}", prefisso);

		ambiente = {
			SITO_AGENTE_DB_PASSWORD: crypto.randomBytes(24).toString("hex"),
			SITO_AGENTE_PREFISSO: prefisso,
			SITO_AGENTE_PORTA: String(port),
			COPIA: copyDir,
			SITO: siteDir
		};

		await down();
		await ancoraMia();
		try {
			const { stdout: dump } = await run(
				"docker",
				[
					"exec",
					"-e",
					"MYSQL_PWD",
					"-e",
					"SITO_DB_UTENTE",
					"-e",
					"SITO_DB_NOME",
					DB_SITO,
					"sh",
					"-c",
					DUMP
				],
				{
					env: {
						MYSQL_PWD: env.DB_PASSWORD,
						SITO_DB_UTENTE: env.DB_USER,
						SITO_DB_NOME: env.DB_NAME
					},
					riservato: true
				}
			);
			await ancoraMia();
			await compose(["up", "-d", "--wait", "--wait-timeout", "60", "db"]);
			await ancoraMia();
			await compose(["exec", "-T", "db", "sh", "-c", CLIENT], {
				input: dump,
				riservato: true
			});
			await ancoraMia();
			// Senza --force: un errore (una tabella che manca) ferma la pulizia e la 8093 non parte.
			await compose(["exec", "-T", "db", "sh", "-c", CLIENT], {
				input: pulizia,
				riservato: true
			});
			await ancoraMia();
			await compose(["up", "-d"]);
			await ancoraMia();
		} catch (err) {
			// Si spegne solo se questo è ancora lo start in corso: uno start
			// superato da uno stop (scaduti i suoi 5 minuti nel flusso) non deve
			// spegnere la 8093 che intanto un'altra consegna ha acceso.
			if (!(err instanceof Annullata) && mia === generazione) await down().catch(() => {});
			throw err;
		}
		const pronta = await attendi(risponde, attesa, intervallo);
		await ancoraMia();
		if (!pronta) {
			await down().catch(() => {});
			throw new Error("Il sito di prova non è partito");
		}
	}

	async function stop() {
		// Uno start ancora in corso si ferma al prossimo passo; la password del
		// database non serve più a nessuno.
		generazione += 1;
		fermataAl = generazione;
		ambiente = null;
		try {
			await down();
		} catch (err) {
			console.error(`Sito di prova: spegnimento non riuscito (${err.message})`);
		}
	}

	return { start, stop };
}

module.exports = { createSitoAgente, PROGETTO };
