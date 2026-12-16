"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const knex = require("knex");

const { assertId, isRealDir } = require("./store");

// Il file che dice quale programma usa la cartella dati.
const LOCK_FILE = "in-uso.pid";
// La cartella di appoggio del passaggio, dentro la cartella dati: tutto si
// prepara qui e si sposta al suo posto solo alla fine.
const STAGING = ".passaggio";
// In appoggio, le organizzazioni del passaggio in corso: se il programma si
// chiude a metà, la partenza dopo sa cosa disfare.
const IDS_FILE = "organizzazioni.json";
// Le tabelle con le righe di un'organizzazione nella colonna orgId; orgs ha la
// sua riga nella colonna id.
const ORG_TABLES = ["agents", "tasks", "runs", "activity", "comunicati"];

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: il processo c'è, ma è di un altro utente.
		return error.code === "EPERM";
	}
}

function readPid(file) {
	try {
		return Number.parseInt(fs.readFileSync(file, "utf8"), 10);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}

/**
 * Un solo programma per cartella dati: `<dataDir>/in-uso.pid` con il pid di
 * chi la usa. Il file di un programma che non c'è più si sostituisce.
 * Restituisce la funzione che toglie il file.
 */
function lockDataDir(dataDir) {
	fs.mkdirSync(dataDir, { recursive: true });
	const file = path.join(dataDir, LOCK_FILE);
	// Il pid si scrive in un file a parte e poi si collega al nome vero: il
	// collegamento fallisce se il file c'è già, e chi lo legge lo trova sempre
	// intero.
	const own = `${file}.${process.pid}`;
	fs.writeFileSync(own, String(process.pid));
	try {
		for (let attempt = 0; ; attempt++) {
			try {
				fs.linkSync(own, file);
				break;
			} catch (error) {
				if (error.code !== "EEXIST" || attempt >= 2) throw error;
			}
			const pid = readPid(file);
			if (Number.isInteger(pid) && pid > 0 && isAlive(pid))
				throw new Error(
					`La cartella dati ${dataDir} è già usata dal programma ${pid}: ` +
						`se il programma ${pid} non è ai-company (dopo un riavvio il suo ` +
						`numero può essere passato a un altro), cancella ${file} e riparti`
				);
			fs.rmSync(file, { force: true });
		}
	} finally {
		fs.rmSync(own, { force: true });
	}

	let held = true;
	return function release() {
		if (!held) return;
		held = false;
		// Solo se è ancora il nostro.
		if (readPid(file) === process.pid) fs.rmSync(file, { force: true });
	};
}

/**
 * Aggiunge a `<dataDir>/in-uso.pid` la porta su cui il programma ascolta, su
 * una seconda riga: l'app del Mac, trovata la cartella dati in uso, si collega
 * a quel server invece di provare ad avviarne un altro. Solo se il file è
 * ancora del programma; sostituito con un rename, chi lo legge lo trova intero.
 */
function notePort(dataDir, porta) {
	const file = path.join(dataDir, LOCK_FILE);
	if (readPid(file) !== process.pid) return false;
	const own = `${file}.${process.pid}`;
	fs.writeFileSync(own, `${process.pid}\n${porta}\n`);
	fs.renameSync(own, file);
	return true;
}

// Una connessione a un file SQLite, senza cambiare il suo modo di registro.
function openDb(filename) {
	return knex({
		client: "sqlite3",
		connection: { filename },
		useNullAsDefault: true,
		pool: {
			min: 1,
			max: 1,
			afterCreate: (connection, done) => connection.run("PRAGMA busy_timeout=5000", done)
		}
	});
}

async function tablesOf(db) {
	const rows = await db.raw("SELECT name FROM sqlite_master WHERE type = 'table'");
	return new Set(rows.map(row => row.name));
}

// Le righe di una tabella; con `orgId`, solo quelle dell'organizzazione.
async function count(db, table, orgId) {
	const where = orgId === undefined ? "" : ` WHERE ${table === "orgs" ? "id" : "orgId"} = ?`;
	const rows = await db.raw(
		`SELECT count(*) AS n FROM \`${table}\`${where}`,
		orgId === undefined ? [] : [orgId]
	);
	return rows[0].n;
}

// La cartella orgs/ ha già delle organizzazioni? I file nascosti, come il
// .DS_Store del Finder, non contano: un id di organizzazione non comincia mai
// con un punto.
function hasOrgs(orgsDir) {
	return fs.existsSync(orgsDir) && fs.readdirSync(orgsDir).some(name => !name.startsWith("."));
}

// Una chiusura che fallisce non deve coprire l'errore che la precede, né
// saltare quello che viene dopo.
async function destroyQuietly(db) {
	try {
		await db.destroy();
	} catch {
		// la connessione si chiude comunque con il programma
	}
}

// Il messaggio di quando il database di prima è aperto da un altro programma.
function inUseMessage(legacyDb) {
	return (
		`Il database di prima (${legacyDb}) è aperto da un altro programma, ` +
		"forse la bacheca di prima: chiudila e riparti"
	);
}

/**
 * Il database di prima tutto per il passaggio, fino alla chiusura della
 * connessione: con locking_mode=EXCLUSIVE il blocco preso da BEGIN EXCLUSIVE
 * resta anche dopo il COMMIT. Se un altro programma lo tiene aperto in WAL,
 * come la bacheca di prima, il blocco non arriva: SQLITE_BUSY dopo una breve
 * attesa. Senza, la bacheca di prima continuerebbe a scrivere in un file che
 * il passaggio mette da parte, e quelle righe non arriverebbero mai.
 */
async function claim(source) {
	await source.raw("PRAGMA busy_timeout=500");
	await source.raw("PRAGMA locking_mode=EXCLUSIVE");
	await source.raw("BEGIN EXCLUSIVE");
	await source.raw("COMMIT");
	await source.raw("PRAGMA busy_timeout=5000");
}

/**
 * Il database di un'organizzazione: la copia intera del database di oggi
 * (anche le righe del -wal), poi via le righe delle altre. Ogni tabella deve
 * avere tante righe quante ne ha l'organizzazione nel database di oggi.
 */
async function copyOrgDb(source, tables, orgId, filename) {
	await source.raw("VACUUM INTO ?", [filename]);
	const copy = openDb(filename);
	try {
		await copy.raw("DELETE FROM orgs WHERE id <> ?", [orgId]);
		for (const table of ORG_TABLES)
			if (tables.has(table))
				await copy.raw(`DELETE FROM \`${table}\` WHERE orgId <> ?`, [orgId]);
		await copy.raw("VACUUM");

		const righe = {};
		for (const table of ["orgs", ...ORG_TABLES]) {
			if (!tables.has(table)) continue;
			const expected = await count(source, table, orgId);
			const found = await count(copy, table);
			if (found !== expected)
				throw new Error(`la tabella ${table} ha ${found} righe invece di ${expected}`);
			righe[table] = found;
		}
		return righe;
	} finally {
		await copy.destroy();
	}
}

/**
 * Le cartelle dei task di un'organizzazione, senza la copia del repo dello
 * sviluppatore e senza link: un link copiato porterebbe fuori dalla cartella
 * del task (come copyTaskDir di lib/importer). Gli originali restano.
 */
function copyTasks(fromRoot, orgId, toDir) {
	const from = path.join(fromRoot, orgId, "tasks");
	const to = path.join(toDir, "tasks");
	fs.mkdirSync(to, { recursive: true });
	if (!isRealDir(from)) return 0;
	const names = fs.readdirSync(from).filter(name => isRealDir(path.join(from, name)));
	for (const name of names) {
		const task = path.join(from, name);
		fs.cpSync(task, path.join(to, name), {
			recursive: true,
			preserveTimestamps: true,
			filter: source =>
				!fs.lstatSync(source).isSymbolicLink() && source !== path.join(task, "repo")
		});
	}
	const copied = fs.readdirSync(to).filter(name => isRealDir(path.join(to, name))).length;
	if (copied !== names.length)
		throw new Error(`${copied} cartelle di task copiate invece di ${names.length}`);
	return names.length;
}

// Claude Code tiene le sessioni avviate in una cartella di lavoro in
// ~/.claude/projects/<cartella codificata>: ogni carattere che non è una
// lettera o una cifra diventa «-». Oltre i 200 caratteri accorcia il nome con
// un'impronta sua: quelle sessioni restano alla ricerca di riserva.
const PROJECT_NAME_MAX = 200;

function projectDir(home, cwd) {
	const name = cwd.replace(/[^a-zA-Z0-9]/g, "-");
	return name.length > PROJECT_NAME_MAX ? null : path.join(home, ".claude", "projects", name);
}

// Il percorso che vede claude, avviato lì: senza link (/var di macOS è /private/var).
function realPath(dir) {
	try {
		return fs.realpathSync(dir);
	} catch {
		return path.resolve(dir);
	}
}

/**
 * Le sessioni di Claude Code di un task, dalla cartella di lavoro di prima
 * a quella nuova: «Conferma», «Chiedi modifiche», «Riprova» e i giri in coda
 * le riprendono con --resume, che le cerca sotto la cartella di lavoro. Si
 * copiano i file .jsonl e le cartelle accanto (subagents/, tool-results/),
 * senza sovrascrivere niente e senza link. Restituisce quanti file .jsonl ha
 * portato.
 */
function copySessions(home, fromWork, toWork) {
	const from = projectDir(home, fromWork);
	const to = projectDir(home, toWork);
	if (!from || !to || !isRealDir(from)) return 0;
	let copied = 0;
	for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
		const source = path.join(from, entry.name);
		const target = path.join(to, entry.name);
		if (entry.isFile() && entry.name.endsWith(".jsonl")) {
			fs.mkdirSync(to, { recursive: true });
			try {
				fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
				copied++;
			} catch (error) {
				if (error.code !== "EEXIST") throw error;
			}
		} else if (entry.isDirectory()) {
			fs.mkdirSync(to, { recursive: true });
			fs.cpSync(source, target, {
				recursive: true,
				force: false,
				errorOnExist: false,
				preserveTimestamps: true,
				filter: file => !fs.lstatSync(file).isSymbolicLink()
			});
		}
	}
	return copied;
}

/**
 * Disfa un passaggio non finito: toglie dall'elenco le organizzazioni
 * (`ids`, oppure quelle scritte in appoggio da un programma chiuso a metà),
 * le loro cartelle già spostate e la cartella di appoggio, per ultima: se
 * qualcosa fallisce, la partenza dopo ci riprova.
 */
async function undo({ dataDir, unregister, ids }) {
	const staging = path.join(dataDir, STAGING);
	const orgsDir = path.join(dataDir, "orgs");
	if (!ids) {
		const file = path.join(staging, IDS_FILE);
		ids = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
	}
	for (const id of ids) await unregister(id);
	for (const id of ids) {
		assertId(id, "Organizzazione");
		fs.rmSync(path.join(orgsDir, id), { recursive: true, force: true });
	}
	if (fs.existsSync(orgsDir) && fs.readdirSync(orgsDir).length === 0) fs.rmdirSync(orgsDir);
	fs.rmSync(staging, { recursive: true, force: true });
}

// La copia di sicurezza: prima in un file a parte, poi al suo nome. Una copia
// dello stesso giorno, da un passaggio fallito, si sostituisce.
async function backup(source, legacyDb, today) {
	const target = path.join(path.dirname(legacyDb), `prima-delle-istanze-${today}.sqlite`);
	const partial = `${target}.parziale`;
	fs.rmSync(partial, { force: true });
	await source.raw("VACUUM INTO ?", [partial]);
	fs.renameSync(partial, target);
}

// Il database di oggi diventa <nome>.migrato, con il suo -wal e il suo -shm se
// sono rimasti (un'altra connessione ancora aperta).
function retire(legacyDb) {
	const target = `${legacyDb}.migrato`;
	fs.renameSync(legacyDb, target);
	for (const suffix of ["-wal", "-shm"])
		if (fs.existsSync(legacyDb + suffix)) fs.renameSync(legacyDb + suffix, target + suffix);
}

/**
 * Il passaggio, una volta sola, dal database unico di oggi a un database per
 * organizzazione nella cartella dati. Parte solo con il database di oggi, la
 * cartella orgs/ vuota e nessuna organizzazione registrata.
 *
 * Tutto si prepara in <dataDir>/.passaggio: database e task di ogni
 * organizzazione, poi la registrazione, poi lo spostamento in orgs/. Fino a lì
 * un errore disfa tutto e lascia il database di oggi com'era. Alla fine il
 * database di oggi si rinomina .migrato.
 */
async function migrateToInstances({
	legacyDb,
	legacyRoot,
	dataDir,
	register,
	unregister,
	registered,
	today,
	// Dove cercare ~/.claude/projects: le prove ne passano una finta.
	home = os.homedir(),
	warn = message => console.warn(message)
}) {
	const staging = path.join(dataDir, STAGING);
	const orgsDir = path.join(dataDir, "orgs");

	// Un programma chiuso a metà del passaggio: prima si disfa quello che ha
	// lasciato, poi si riprova.
	if (fs.existsSync(staging)) {
		try {
			await undo({ dataDir, unregister });
		} catch (error) {
			throw new Error(
				`Passaggio alle istanze: non si è potuto disfare quello interrotto: ${error.message}`,
				{ cause: error }
			);
		}
	}

	if (!fs.existsSync(legacyDb)) return { fatto: false };
	// Il database di prima c'è, ma il passaggio non parte: il servizio lo scrive
	// nel log, se no la bacheca si aprirebbe vuota senza dire perché.
	if (hasOrgs(orgsDir))
		return { fatto: false, motivo: "la cartella orgs/ ha già delle organizzazioni" };
	if ((await registered()) > 0)
		return { fatto: false, motivo: "l'elenco delle organizzazioni non è vuoto" };

	const source = openDb(legacyDb);
	try {
		await claim(source);
	} catch (error) {
		await destroyQuietly(source);
		if (error.code === "SQLITE_BUSY") throw new Error(inUseMessage(legacyDb), { cause: error });
		throw new Error(
			`Passaggio alle istanze non riuscito (apertura del database di prima): ${error.message}`,
			{ cause: error }
		);
	}
	const done = [];
	// Le organizzazioni da togliere dall'elenco se qualcosa fallisce: tutte, appena
	// comincia la registrazione. Una registrazione che fallisce può aver scritto
	// la riga comunque (una risposta persa), e togliere una riga che non c'è non
	// fa nulla.
	let toUnregister = [];
	let step = "copia di sicurezza";
	let orgId = null;
	try {
		await backup(source, legacyDb, today);

		step = "elenco delle organizzazioni";
		const tables = await tablesOf(source);
		const orgs = tables.has("orgs")
			? await source("orgs").select("id", "name", "createdAt").orderBy("id")
			: [];
		for (const org of orgs) {
			orgId = org.id;
			assertId(org.id, "Organizzazione");
		}
		orgId = null;
		fs.rmSync(staging, { recursive: true, force: true });
		fs.mkdirSync(path.join(staging, "orgs"), { recursive: true });
		// Prima in un file a parte: un programma chiuso a metà scrittura non lascia
		// un elenco tagliato.
		const idsFile = path.join(staging, IDS_FILE);
		fs.writeFileSync(`${idsFile}.parziale`, JSON.stringify(orgs.map(org => org.id)));
		fs.renameSync(`${idsFile}.parziale`, idsFile);

		step = "database";
		for (const org of orgs) {
			orgId = org.id;
			const dir = path.join(staging, "orgs", org.id);
			fs.mkdirSync(dir);
			const righe = await copyOrgDb(source, tables, org.id, path.join(dir, "org.sqlite"));
			done.push({ id: org.id, righe, task: 0 });
		}

		step = "task";
		for (const result of done) {
			orgId = result.id;
			result.task = copyTasks(legacyRoot, result.id, path.join(staging, "orgs", result.id));
		}

		// Le sessioni seguono i task alla cartella di lavoro nuova, dove saranno
		// dopo lo spostamento. Una copia che fallisce non disfa il passaggio: le
		// sessioni si ritrovano con la ricerca di riserva.
		const fromRoot = realPath(legacyRoot);
		const toRoot = path.join(realPath(dataDir), "orgs");
		for (const { id } of done) {
			const tasksDir = path.join(staging, "orgs", id, "tasks");
			for (const name of fs.readdirSync(tasksDir)) {
				try {
					copySessions(
						home,
						path.join(fromRoot, id, "tasks", name, "work"),
						path.join(toRoot, id, "tasks", name, "work")
					);
				} catch (error) {
					warn(
						`Passaggio alle istanze: sessioni di Claude Code del task ${id}/${name} ` +
							`non copiate (${error.message}); si ritrovano con la ricerca di riserva`
					);
				}
			}
		}

		step = "registrazione";
		toUnregister = orgs.map(org => org.id);
		for (const org of orgs) {
			orgId = org.id;
			await register({ id: org.id, name: org.name, createdAt: org.createdAt ?? Date.now() });
		}

		step = "spostamento";
		fs.mkdirSync(orgsDir, { recursive: true });
		for (const org of orgs) {
			orgId = org.id;
			fs.renameSync(path.join(staging, "orgs", org.id), path.join(orgsDir, org.id));
		}
		orgId = null;
		fs.rmSync(staging, { recursive: true, force: true });
	} catch (error) {
		await destroyQuietly(source);
		const where = orgId === null ? step : `${step}, organizzazione ${orgId}`;
		// Lo spostamento viene dopo la registrazione: le cartelle già spostate sono
		// tutte di organizzazioni in `toUnregister`.
		try {
			await undo({ dataDir, unregister, ids: toUnregister });
		} catch (undoError) {
			throw new Error(
				`Passaggio alle istanze non riuscito (${where}): ${error.message}; ` +
					`e non si è potuto disfare: ${undoError.message}`,
				{ cause: error }
			);
		}
		throw new Error(`Passaggio alle istanze non riuscito (${where}): ${error.message}`, {
			cause: error
		});
	}

	// Le organizzazioni sono al loro posto. Il database di oggi si mette da parte
	// con tutto dentro il file principale: il -wal si svuota sull'ultima
	// connessione, prima di chiuderla.
	try {
		try {
			await source.raw("PRAGMA wal_checkpoint(TRUNCATE)");
		} finally {
			await source.destroy();
		}
		retire(legacyDb);
	} catch (error) {
		throw new Error(
			`Passaggio alle istanze fatto, ma il database di oggi ${legacyDb} non si è ` +
				`rinominato: ${error.message}`,
			{ cause: error }
		);
	}
	return { fatto: true, orgs: done };
}

module.exports = { lockDataDir, migrateToInstances, notePort };
