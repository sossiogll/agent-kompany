"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");
const sqlite3 = require("sqlite3");

const { useTempData, dbServices } = require("../helpers/seed");

// Prima di caricare i servizi: cartella dati e database di prima si leggono al
// caricamento di lib/paths.
const data = useTempData("ai-company-passaggio-");
const { lockDataDir, migrateToInstances, notePort } = require("../../lib/passaggio");

const SCHEMA = path.join(__dirname, "..", "fixtures", "schema-prima-delle-istanze.sql");
const OGGI = "2026-11-13";

// --- sqlite3 senza knex, per costruire e rileggere i database delle prove ---

function open(file) {
	return new Promise((resolve, reject) => {
		const db = new sqlite3.Database(file, error => (error ? reject(error) : resolve(db)));
	});
}

function exec(db, sql) {
	return new Promise((resolve, reject) =>
		db.exec(sql, error => (error ? reject(error) : resolve()))
	);
}

function run(db, sql, params = []) {
	return new Promise((resolve, reject) =>
		db.run(sql, params, error => (error ? reject(error) : resolve()))
	);
}

function all(db, sql, params = []) {
	return new Promise((resolve, reject) =>
		db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)))
	);
}

function close(db) {
	return new Promise((resolve, reject) => db.close(error => (error ? reject(error) : resolve())));
}

/**
 * Un programma che apre il file in WAL, senza checkpoint automatici, esegue
 * `sql` e muore senza chiudere la connessione: il -wal resta pieno.
 */
function closedBadly(file, sql) {
	const script = `
		const sqlite3 = require(process.env.SQLITE3);
		const db = new sqlite3.Database(process.env.FILE);
		db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; " + process.env.SQL, error => {
			if (error) { console.error(error); process.exit(2); }
			process.kill(process.pid, "SIGKILL");
		});
	`;
	return spawnSync(process.execPath, ["-e", script], {
		env: { ...process.env, SQLITE3: require.resolve("sqlite3"), FILE: file, SQL: sql },
		encoding: "utf8"
	});
}

async function rowsOf(file, sql, params) {
	const db = await open(file);
	try {
		return await all(db, sql, params);
	} finally {
		await close(db);
	}
}

const TABLES = ["orgs", "agents", "tasks", "runs", "activity", "comunicati"];

// Le righe di ogni tabella di un file, senza filtri.
async function countsOf(file) {
	const db = await open(file);
	try {
		const counts = {};
		for (const table of TABLES)
			counts[table] = (await all(db, `SELECT count(*) AS n FROM ${table}`))[0].n;
		return counts;
	} finally {
		await close(db);
	}
}

/**
 * Il database di oggi, dallo schema vero senza righe: «qrevely» con 2 task,
 * 3 giri, 5 voci di diario, 1 comunicato e 2 agenti; «altra» con 1 task.
 * La riga di sqlite_sequence non si può eseguire: la tabella la crea SQLite
 * con il primo autoincrement.
 */
async function legacyDatabase(file) {
	const schema = fs
		.readFileSync(SCHEMA, "utf8")
		.split("\n")
		.filter(line => !line.startsWith("CREATE TABLE sqlite_sequence"))
		.join("\n");
	const db = await open(file);
	try {
		await exec(db, schema);
		await run(db, "INSERT INTO orgs (id, name, createdAt) VALUES (?, ?, ?), (?, ?, ?)", [
			"qrevely",
			"QRevely",
			1000,
			"altra",
			"Altra",
			2000
		]);
		for (const nome of ["Sofia", "Marco"])
			await run(db, "INSERT INTO agents (orgId, nome, attivo) VALUES ('qrevely', ?, 1)", [
				nome
			]);
		for (const [id, orgId] of [
			["2026-11-01-uno", "qrevely"],
			["2026-11-02-due", "qrevely"],
			["2026-11-03-tre", "altra"]
		])
			await run(db, "INSERT INTO tasks (id, orgId, titolo, fase) VALUES (?, ?, ?, 'fatto')", [
				id,
				orgId,
				id
			]);
		for (let i = 1; i <= 3; i++)
			await run(
				db,
				"INSERT INTO runs (orgId, taskId, agente, startedAt) VALUES ('qrevely', '2026-11-01-uno', 'Sofia', ?)",
				[i]
			);
		for (let i = 1; i <= 5; i++)
			await run(
				db,
				"INSERT INTO activity (runId, orgId, taskId, at, kind, text) VALUES (1, 'qrevely', '2026-11-01-uno', ?, 'testo', 'x')",
				[i]
			);
		await run(
			db,
			"INSERT INTO comunicati (orgId, titolo, testo) VALUES ('qrevely', 'Ciao', 'x')"
		);
	} finally {
		await close(db);
	}
}

// Le cartelle dei task di prima: work/, deliverables/, la copia del repo dello
// sviluppatore e un link; più un link al posto di un task.
function legacyTasks(root) {
	const make = (orgId, id) => {
		const dir = path.join(root, orgId, "tasks", id);
		fs.mkdirSync(path.join(dir, "work"), { recursive: true });
		fs.mkdirSync(path.join(dir, "deliverables"), { recursive: true });
		fs.writeFileSync(path.join(dir, "task.md"), `# ${id}\n`);
		fs.writeFileSync(path.join(dir, "work", "run-1.jsonl"), "{}\n");
		fs.writeFileSync(path.join(dir, "deliverables", "01-a.md"), "# A\n");
		return dir;
	};
	const uno = make("qrevely", "2026-11-01-uno");
	fs.mkdirSync(path.join(uno, "repo"));
	fs.writeFileSync(path.join(uno, "repo", "README.md"), "x");
	fs.symlinkSync(os.homedir(), path.join(uno, "work", "casa"));
	make("qrevely", "2026-11-02-due");
	make("altra", "2026-11-03-tre");
	fs.symlinkSync(os.homedir(), path.join(root, "qrevely", "tasks", "2026-11-04-link"));
}

/**
 * Un banco di prova: database di oggi e cartelle dei task in una cartella
 * usa e getta, una cartella dati vuota, l'elenco delle organizzazioni in un
 * array.
 */
async function bench() {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-passaggio-banco-"));
	const legacyDb = path.join(base, "data", "ai-company.sqlite");
	const legacyRoot = path.join(base, "ai-company");
	const dataDir = path.join(base, "dati");
	fs.mkdirSync(path.dirname(legacyDb), { recursive: true });
	await legacyDatabase(legacyDb);
	legacyTasks(legacyRoot);
	const elenco = [];
	// Una home finta: le sessioni di Claude Code delle prove non vanno in quella vera.
	const home = path.join(base, "casa");
	const avvisi = [];
	const options = {
		legacyDb,
		legacyRoot,
		dataDir,
		home,
		warn: message => avvisi.push(message),
		today: OGGI,
		register: async org => {
			elenco.push(org);
		},
		unregister: async id => {
			const i = elenco.findIndex(org => org.id === id);
			if (i >= 0) elenco.splice(i, 1);
		},
		registered: async () => elenco.length
	};
	return { base, legacyDb, legacyRoot, dataDir, home, avvisi, elenco, options };
}

const benches = [];
async function newBench() {
	const b = await bench();
	benches.push(b);
	return b;
}

afterAll(() => {
	for (const b of benches) fs.rmSync(b.base, { recursive: true, force: true });
	data.restore();
});

const orgFile = (dataDir, id) => path.join(dataDir, "orgs", id, "org.sqlite");

// Dove Claude Code tiene le sessioni avviate in una cartella di lavoro: ogni
// carattere che non è una lettera o una cifra diventa «-», sul percorso vero
// (/var di macOS è un link a /private/var).
function sessionsDir(home, root, ...parts) {
	const cwd = path.join(fs.realpathSync(root), ...parts);
	return path.join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

describe("passaggio dal database di oggi alle istanze", () => {
	test("ogni organizzazione ha le sue righe, tutte, e nessuna delle altre", async () => {
		const b = await newBench();
		const result = await migrateToInstances(b.options);

		const qrevely = { orgs: 1, agents: 2, tasks: 2, runs: 3, activity: 5, comunicati: 1 };
		const altra = { orgs: 1, agents: 0, tasks: 1, runs: 0, activity: 0, comunicati: 0 };
		expect(result).toStrictEqual({
			fatto: true,
			orgs: [
				{ id: "altra", righe: altra, task: 1 },
				{ id: "qrevely", righe: qrevely, task: 2 }
			]
		});
		// Il conto senza filtri: nel file di un'organizzazione non resta niente delle altre.
		expect(await countsOf(orgFile(b.dataDir, "qrevely"))).toStrictEqual(qrevely);
		expect(await countsOf(orgFile(b.dataDir, "altra"))).toStrictEqual(altra);
		expect(
			(await rowsOf(orgFile(b.dataDir, "altra"), "SELECT id, orgId FROM tasks")).map(
				t => t.id
			)
		).toStrictEqual(["2026-11-03-tre"]);
		expect(b.elenco).toStrictEqual([
			{ id: "altra", name: "Altra", createdAt: 2000 },
			{ id: "qrevely", name: "QRevely", createdAt: 1000 }
		]);
		expect(fs.readdirSync(b.dataDir).sort()).toStrictEqual(["orgs"]);
	});

	test("i task si copiano senza repo/ e senza link; gli originali restano", async () => {
		const b = await newBench();
		await migrateToInstances(b.options);

		const tasks = path.join(b.dataDir, "orgs", "qrevely", "tasks");
		expect(fs.readdirSync(tasks).sort()).toStrictEqual(["2026-11-01-uno", "2026-11-02-due"]);
		const uno = path.join(tasks, "2026-11-01-uno");
		expect(fs.readdirSync(uno).sort()).toStrictEqual(["deliverables", "task.md", "work"]);
		expect(fs.readdirSync(path.join(uno, "work"))).toStrictEqual(["run-1.jsonl"]);
		expect(fs.readFileSync(path.join(uno, "deliverables", "01-a.md"), "utf8")).toBe("# A\n");
		expect(fs.readdirSync(path.join(b.dataDir, "orgs", "altra", "tasks"))).toStrictEqual([
			"2026-11-03-tre"
		]);

		const original = path.join(b.legacyRoot, "qrevely", "tasks", "2026-11-01-uno");
		expect(fs.readFileSync(path.join(original, "repo", "README.md"), "utf8")).toBe("x");
		expect(fs.lstatSync(path.join(original, "work", "casa")).isSymbolicLink()).toBe(true);
		expect(fs.readdirSync(path.join(b.legacyRoot, "qrevely", "tasks")).sort()).toStrictEqual([
			"2026-11-01-uno",
			"2026-11-02-due",
			"2026-11-04-link"
		]);
	});

	test("copia di sicurezza accanto al database di oggi, che diventa .migrato", async () => {
		const b = await newBench();
		await migrateToInstances(b.options);

		const dir = path.dirname(b.legacyDb);
		expect(fs.readdirSync(dir).sort()).toStrictEqual([
			"ai-company.sqlite.migrato",
			"prima-delle-istanze-2026-11-13.sqlite"
		]);
		const tutte = { orgs: 2, agents: 2, tasks: 3, runs: 3, activity: 5, comunicati: 1 };
		expect(
			await countsOf(path.join(dir, "prima-delle-istanze-2026-11-13.sqlite"))
		).toStrictEqual(tutte);
		expect(await countsOf(`${b.legacyDb}.migrato`)).toStrictEqual(tutte);
	});

	test("le righe ancora nel -wal passano", async () => {
		const b = await newBench();
		// La bacheca di prima chiusa male: un programma che scrive in WAL, senza
		// checkpoint, e muore senza chiudere. L'ultimo task resta solo nel -wal.
		const killed = closedBadly(
			b.legacyDb,
			"INSERT INTO tasks (id, orgId, titolo, fase) VALUES ('2026-11-05-wal', 'qrevely', 'Wal', 'da-fare')"
		);
		expect(killed.signal).toBe("SIGKILL");
		expect(fs.statSync(`${b.legacyDb}-wal`).size).toBeGreaterThan(0);

		const result = await migrateToInstances(b.options);
		expect(result.orgs.find(org => org.id === "qrevely").righe.tasks).toBe(3);
		expect(
			(await rowsOf(orgFile(b.dataDir, "qrevely"), "SELECT id FROM tasks ORDER BY id")).map(
				t => t.id
			)
		).toStrictEqual(["2026-11-01-uno", "2026-11-02-due", "2026-11-05-wal"]);
		const backup = path.join(path.dirname(b.legacyDb), "prima-delle-istanze-2026-11-13.sqlite");
		expect((await countsOf(backup)).tasks).toBe(4);
		expect((await countsOf(`${b.legacyDb}.migrato`)).tasks).toBe(4);
		expect(fs.existsSync(b.legacyDb)).toBe(false);
	});

	test("la bacheca di prima ancora aperta: il passaggio non parte e non tocca nulla", async () => {
		const b = await newBench();
		// Aperta e ferma, in WAL come la apriva il programma di prima.
		const bacheca = await open(b.legacyDb);
		try {
			await exec(bacheca, "PRAGMA journal_mode=WAL; SELECT count(*) FROM orgs;");
			const dir = path.dirname(b.legacyDb);
			const files = fs.readdirSync(dir).sort();
			const before = fs.readFileSync(b.legacyDb);

			await expect(migrateToInstances(b.options)).rejects.toThrow(
				`Il database di prima (${b.legacyDb}) è aperto da un altro programma, ` +
					"forse la bacheca di prima: chiudila e riparti"
			);
			expect(fs.readdirSync(dir).sort()).toStrictEqual(files);
			expect(fs.readFileSync(b.legacyDb).equals(before)).toBe(true);
			expect(fs.existsSync(b.dataDir)).toBe(false);
			expect(b.elenco).toStrictEqual([]);
		} finally {
			await close(bacheca);
		}
		// Chiusa la bacheca, la partenza dopo fa il passaggio.
		expect((await migrateToInstances(b.options)).fatto).toBe(true);
	});

	test("mentre il passaggio lavora, il database di prima non lo apre nessun altro", async () => {
		const b = await newBench();
		const attempts = [];
		const options = {
			...b.options,
			// La registrazione viene dopo copie e task: a metà passaggio.
			register: async org => {
				const other = await open(b.legacyDb);
				other.configure("busyTimeout", 0);
				try {
					await all(other, "SELECT count(*) FROM orgs");
					attempts.push("letto");
				} catch (error) {
					attempts.push(error.code);
				} finally {
					await close(other);
				}
				b.elenco.push(org);
			}
		};
		expect((await migrateToInstances(options)).fatto).toBe(true);
		expect(attempts).toStrictEqual(["SQLITE_BUSY", "SQLITE_BUSY"]);
	});

	test("un passo che fallisce lascia tutto com'era e la partenza dopo riprova", async () => {
		const b = await newBench();
		const before = fs.readFileSync(b.legacyDb);
		let calls = 0;
		const failing = {
			...b.options,
			// La seconda riga si scrive, ma la risposta è un errore: va tolta anche lei.
			register: async org => {
				b.elenco.push(org);
				if (++calls === 2) throw new Error("disco pieno");
			}
		};

		await expect(migrateToInstances(failing)).rejects.toThrow(
			/registrazione.*organizzazione qrevely.*disco pieno/
		);
		expect(calls).toBe(2);
		expect(b.elenco).toStrictEqual([]);
		expect(fs.existsSync(path.join(b.dataDir, "orgs"))).toBe(false);
		expect(fs.existsSync(path.join(b.dataDir, ".passaggio"))).toBe(false);
		expect(fs.readFileSync(b.legacyDb).equals(before)).toBe(true);

		expect((await migrateToInstances(b.options)).fatto).toBe(true);
		expect(b.elenco.map(org => org.id)).toStrictEqual(["altra", "qrevely"]);
		expect((await countsOf(orgFile(b.dataDir, "qrevely"))).tasks).toBe(2);
	});

	test("un passaggio interrotto dal programma chiuso si disfa alla partenza dopo", async () => {
		const b = await newBench();
		// Come lo lascia un programma chiuso fra la registrazione e lo spostamento:
		// «altra» registrata e già al suo posto, «qrevely» registrata e ancora in appoggio.
		const staging = path.join(b.dataDir, ".passaggio");
		fs.mkdirSync(path.join(staging, "orgs", "qrevely"), { recursive: true });
		fs.mkdirSync(path.join(b.dataDir, "orgs", "altra"), { recursive: true });
		fs.writeFileSync(path.join(staging, "organizzazioni.json"), '["altra","qrevely"]');
		b.elenco.push({ id: "altra" }, { id: "qrevely" });

		const result = await migrateToInstances(b.options);
		expect(result.fatto).toBe(true);
		expect(b.elenco.map(org => org.id)).toStrictEqual(["altra", "qrevely"]);
		expect(b.elenco[0].name).toBe("Altra");
		expect(fs.readdirSync(b.dataDir).sort()).toStrictEqual(["orgs"]);
		expect(await countsOf(orgFile(b.dataDir, "altra"))).toMatchObject({ tasks: 1 });
	});

	test("una seconda partenza non rifà nulla", async () => {
		const b = await newBench();
		await migrateToInstances(b.options);
		expect(await migrateToInstances(b.options)).toStrictEqual({ fatto: false });

		// Anche con il database di oggi rimesso al suo posto: le organizzazioni
		// sono già registrate e le loro cartelle ci sono.
		// Il motivo lo scrive nel log il servizio: il database di prima c'è e il
		// passaggio non parte.
		fs.copyFileSync(`${b.legacyDb}.migrato`, b.legacyDb);
		expect(await migrateToInstances(b.options)).toStrictEqual({
			fatto: false,
			motivo: "la cartella orgs/ ha già delle organizzazioni"
		});
		expect(fs.existsSync(b.legacyDb)).toBe(true);
		// Solo una cartella orgs/ non vuota, senza nessuna registrata: non si tocca.
		b.elenco.length = 0;
		expect(await migrateToInstances(b.options)).toStrictEqual({
			fatto: false,
			motivo: "la cartella orgs/ ha già delle organizzazioni"
		});
		expect(b.elenco).toStrictEqual([]);
		// Organizzazioni nell'elenco e orgs/ vuota.
		fs.rmSync(path.join(b.dataDir, "orgs"), { recursive: true });
		b.elenco.push({ id: "qrevely" });
		expect(await migrateToInstances(b.options)).toStrictEqual({
			fatto: false,
			motivo: "l'elenco delle organizzazioni non è vuoto"
		});
	});

	test("un file nascosto in orgs/, come .DS_Store del Finder, non ferma il passaggio", async () => {
		const b = await newBench();
		fs.mkdirSync(path.join(b.dataDir, "orgs"), { recursive: true });
		fs.writeFileSync(path.join(b.dataDir, "orgs", ".DS_Store"), "x");
		expect((await migrateToInstances(b.options)).fatto).toBe(true);
		expect(fs.readdirSync(path.join(b.dataDir, "orgs")).sort()).toStrictEqual([
			".DS_Store",
			"altra",
			"qrevely"
		]);
	});

	test("un passo che fallisce e poi una chiusura che fallisce: si disfa lo stesso", async () => {
		const b = await newBench();
		// La connessione al database di prima che non si chiude bene.
		let mod;
		jest.isolateModules(() => {
			jest.doMock("knex", () => {
				const real = jest.requireActual("knex");
				return config => {
					const db = real(config);
					if (config.connection.filename !== b.legacyDb) return db;
					// lib/passaggio usa solo la chiamata, raw e destroy.
					const wrapped = (...args) => db(...args);
					wrapped.raw = (...args) => db.raw(...args);
					wrapped.destroy = async () => {
						await db.destroy();
						throw new Error("chiusura non riuscita");
					};
					return wrapped;
				};
			});
			mod = require("../../lib/passaggio");
		});
		jest.dontMock("knex");
		const failing = {
			...b.options,
			register: async org => {
				if (org.id === "qrevely") throw new Error("disco pieno");
				b.elenco.push(org);
			}
		};
		await expect(mod.migrateToInstances(failing)).rejects.toThrow(
			/registrazione.*organizzazione qrevely.*disco pieno/
		);
		expect(b.elenco).toStrictEqual([]);
		expect(fs.existsSync(path.join(b.dataDir, "orgs"))).toBe(false);
		expect(fs.existsSync(path.join(b.dataDir, ".passaggio"))).toBe(false);
	});

	// --resume cerca la sessione sotto la cartella di lavoro: quella nuova.
	test("le sessioni di Claude Code dei task passano alla cartella di lavoro nuova", async () => {
		const b = await newBench();
		const work = ["qrevely", "tasks", "2026-11-01-uno", "work"];
		const vecchia = sessionsDir(b.home, b.legacyRoot, ...work);
		fs.mkdirSync(path.join(vecchia, "s1", "subagents"), { recursive: true });
		fs.writeFileSync(path.join(vecchia, "s1.jsonl"), "vecchia\n");
		fs.writeFileSync(path.join(vecchia, "s1", "subagents", "a.jsonl"), "agente\n");
		fs.writeFileSync(path.join(vecchia, "s2.jsonl"), "vecchia\n");
		fs.mkdirSync(b.dataDir, { recursive: true });
		const nuova = sessionsDir(b.home, b.dataDir, "orgs", ...work);
		// Una sessione già sotto la cartella nuova non si sovrascrive.
		fs.mkdirSync(nuova, { recursive: true });
		fs.writeFileSync(path.join(nuova, "s2.jsonl"), "nuova\n");

		expect((await migrateToInstances(b.options)).fatto).toBe(true);
		expect(fs.readFileSync(path.join(nuova, "s1.jsonl"), "utf8")).toBe("vecchia\n");
		expect(fs.readFileSync(path.join(nuova, "s1", "subagents", "a.jsonl"), "utf8")).toBe(
			"agente\n"
		);
		expect(fs.readFileSync(path.join(nuova, "s2.jsonl"), "utf8")).toBe("nuova\n");
		// Le vecchie restano.
		expect(fs.readFileSync(path.join(vecchia, "s1.jsonl"), "utf8")).toBe("vecchia\n");
		// Un task senza sessioni non lascia cartelle nuove.
		const due = sessionsDir(b.home, b.dataDir, "orgs", ...work.with(2, "2026-11-02-due"));
		expect(fs.existsSync(due)).toBe(false);
		expect(b.avvisi).toStrictEqual([]);
	});

	test("una copia delle sessioni che fallisce non ferma il passaggio: un avviso", async () => {
		const b = await newBench();
		const work = ["qrevely", "tasks", "2026-11-01-uno", "work"];
		const vecchia = sessionsDir(b.home, b.legacyRoot, ...work);
		fs.mkdirSync(vecchia, { recursive: true });
		fs.writeFileSync(path.join(vecchia, "s1.jsonl"), "vecchia\n");
		fs.mkdirSync(b.dataDir, { recursive: true });
		// Al posto della cartella nuova un file: la copia non può riuscire.
		fs.writeFileSync(sessionsDir(b.home, b.dataDir, "orgs", ...work), "");

		const result = await migrateToInstances(b.options);
		expect(result.fatto).toBe(true);
		expect(b.elenco.map(org => org.id)).toStrictEqual(["altra", "qrevely"]);
		expect(b.avvisi).toHaveLength(1);
		expect(b.avvisi[0]).toMatch(/qrevely\/2026-11-01-uno/);
	});

	test("senza database di oggi non fa nulla", async () => {
		const b = await newBench();
		fs.rmSync(b.legacyDb);
		expect(await migrateToInstances(b.options)).toStrictEqual({ fatto: false });
		expect(fs.existsSync(b.dataDir)).toBe(false);
		expect(b.elenco).toStrictEqual([]);
	});
});

describe("una cartella dati, un programma", () => {
	test("la porta si aggiunge al pid, solo se il file è del programma", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-porta-"));
		try {
			const file = path.join(dir, "in-uso.pid");
			expect(notePort(dir, 4711)).toBe(false);
			const release = lockDataDir(dir);
			expect(notePort(dir, 4711)).toBe(true);
			expect(fs.readFileSync(file, "utf8")).toBe(`${process.pid}\n4711\n`);
			// Il blocco vale ancora, e lo toglie chi lo ha preso.
			expect(() => lockDataDir(dir)).toThrow(`già usata dal programma ${process.pid}`);
			release();
			expect(fs.existsSync(file)).toBe(false);
			fs.writeFileSync(file, "1");
			expect(notePort(dir, 4711)).toBe(false);
			expect(fs.readFileSync(file, "utf8")).toBe("1");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test("due programmi sulla stessa cartella dati: il secondo si ferma", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-blocco-"));
		try {
			const release = lockDataDir(dir);
			const file = path.join(dir, "in-uso.pid");
			expect(fs.readFileSync(file, "utf8")).toBe(String(process.pid));
			expect(() => lockDataDir(dir)).toThrow(
				`La cartella dati ${dir} è già usata dal programma ${process.pid}`
			);
			// Dopo un riavvio il pid può essere di un altro programma: il messaggio dice
			// quale file cancellare.
			expect(() => lockDataDir(dir)).toThrow(
				`se il programma ${process.pid} non è ai-company (dopo un riavvio il suo ` +
					`numero può essere passato a un altro), cancella ${file} e riparti`
			);
			release();
			expect(fs.existsSync(file)).toBe(false);

			// Il file di un programma che non c'è più si sostituisce.
			const { pid } = spawnSync(process.execPath, ["-e", ""]);
			fs.writeFileSync(file, String(pid));
			const again = lockDataDir(dir);
			expect(fs.readFileSync(file, "utf8")).toBe(String(process.pid));
			again();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("il servizio istanze", () => {
	let broker;

	afterEach(async () => {
		await broker?.stop();
		broker = null;
	});

	// Il database di oggi dove lo cerca lib/paths, con i task nella cartella
	// ai-company di setup.js. I percorsi sono quelli del file: le prove qui
	// sotto vanno in fila, la prima lascia il database di oggi com'era.
	beforeAll(async () => {
		const { AI_ROOT, LEGACY_DB } = require("../../lib/paths");
		await legacyDatabase(LEGACY_DB);
		legacyTasks(AI_ROOT);
		// Anche un org.json di prima: se l'importazione dai file partisse prima del
		// passaggio, registrerebbe lei «qrevely» e il passaggio non partirebbe più.
		fs.writeFileSync(path.join(AI_ROOT, "qrevely", "org.json"), '{"name":"QRevely dai file"}');
	});

	test("una registrazione che fallisce ferma la partenza e lascia l'elenco vuoto", async () => {
		const { DATA_DIR, LEGACY_DB } = require("../../lib/paths");
		const before = fs.readFileSync(LEGACY_DB);
		// La seconda scrittura nell'elenco vero fallisce prima di scrivere: «qrevely»
		// non c'è, e toglierla dall'elenco risponde 404.
		let creates = 0;
		const failSecondCreate = {
			localAction(handler, action) {
				if (action.name !== "db-organizzazioni.create") return handler;
				return ctx => {
					if (++creates === 2) throw new Error("disco pieno");
					return handler(ctx);
				};
			}
		};
		broker = new ServiceBroker({
			logger: false,
			dependencyInterval: 10,
			middlewares: [failSecondCreate]
		});
		for (const service of dbServices()) broker.createService(service);
		await expect(broker.start()).rejects.toThrow(
			/registrazione, organizzazione qrevely\): disco pieno/
		);
		expect(creates).toBe(2);
		expect(await broker.call("db-organizzazioni.count", {})).toBe(0);
		await broker.stop();
		broker = null;

		expect(fs.readFileSync(LEGACY_DB).equals(before)).toBe(true);
		expect(fs.readdirSync(DATA_DIR).filter(f => !/^sistema\.sqlite/.test(f))).toStrictEqual([]);
	});

	// Alla partenza le organizzazioni sono già nella cartella dati quando il
	// servizio dei task le legge.
	test("passa le organizzazioni prima dei task, e tiene la cartella dati", async () => {
		const { DATA_DIR, LEGACY_DB } = require("../../lib/paths");
		const TasksService = require("../../services/tasks.service");

		broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
		for (const service of dbServices()) broker.createService(service);
		broker.createService({ name: "runner", actions: { execute: () => ({ ok: true }) } });
		broker.createService(TasksService);
		await broker.start();

		expect(await broker.call("tasks.listOrgs")).toStrictEqual([
			{ id: "altra", name: "Altra" },
			{ id: "qrevely", name: "QRevely" }
		]);
		expect(
			(await broker.call("tasks.list", { orgId: "qrevely" })).map(task => task.id).sort()
		).toStrictEqual(["2026-11-01-uno", "2026-11-02-due"]);
		expect(fs.existsSync(`${LEGACY_DB}.migrato`)).toBe(true);
		expect(fs.readFileSync(path.join(DATA_DIR, "in-uso.pid"), "utf8")).toBe(
			String(process.pid)
		);

		// Un secondo programma sulla stessa cartella dati non parte.
		const second = new ServiceBroker({ logger: false, dependencyInterval: 10 });
		for (const service of dbServices()) second.createService(service);
		try {
			await expect(second.start()).rejects.toThrow("è già usata dal programma");
		} finally {
			await second.stop();
		}
		expect(fs.existsSync(path.join(DATA_DIR, "in-uso.pid"))).toBe(true);

		await broker.stop();
		broker = null;
		expect(fs.existsSync(path.join(DATA_DIR, "in-uso.pid"))).toBe(false);
	});

	test("il database di prima ancora lì e un passaggio che non parte: un avviso", async () => {
		const { LEGACY_DB } = require("../../lib/paths");
		fs.copyFileSync(`${LEGACY_DB}.migrato`, LEGACY_DB);
		try {
			broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
			for (const service of dbServices()) broker.createService(service);
			const warn = jest.spyOn(broker.getLocalService("istanze").logger, "warn");
			await broker.start();
			expect(warn).toHaveBeenCalledWith(
				`Il database di prima ${LEGACY_DB} c'è ancora, ma il passaggio non parte: ` +
					"la cartella orgs/ ha già delle organizzazioni"
			);
		} finally {
			fs.rmSync(LEGACY_DB);
		}
	});
});
