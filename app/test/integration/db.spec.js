"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg, forOrg } = require("../helpers/seed");

let data;
let broker;
let services;

const call = (action, params, opts) => broker.call(action, params, opts);
const riga = { titolo: "Prova", fase: "da-fare" };

async function startBroker(list = services) {
	broker = new ServiceBroker({ logger: false });
	for (const service of list) broker.createService(service);
	await broker.start();
}

beforeAll(() => {
	data = useTempData("ai-company-db-");
	// I percorsi si leggono al caricamento dei moduli: i servizi si caricano dopo.
	services = dbServices();
});

afterAll(() => data.restore());

afterEach(async () => {
	if (broker) await broker.stop();
	broker = null;
});

describe("database SQLite", () => {
	const orgFile = () => path.join(data.dir, "orgs", "qrevely", "org.sqlite");

	it("crea la cartella dati all'avvio e il file dell'organizzazione alla prima richiesta", async () => {
		// La cartella dati non esiste ancora: la crea il servizio di sistema.
		expect(fs.existsSync(data.dir)).toBe(false);
		await startBroker();
		expect(fs.existsSync(path.join(data.dir, "sistema.sqlite"))).toBe(true);

		await seedOrg(call, {
			id: "qrevely",
			name: "QRevely",
			read: [".worktrees/website/website"],
			domains: ["qrevely.com"],
			credentials: [],
			plugin: "claude-seo",
			agents: []
		});
		expect(fs.existsSync(orgFile())).toBe(true);
		const org = await forOrg(call, "qrevely")("db-orgs.get", { id: "qrevely" });
		expect(org.read).toStrictEqual([".worktrees/website/website"]);
		expect(org.domains).toStrictEqual(["qrevely.com"]);
		expect(org.credentials).toStrictEqual([]);
	});

	it("i dati restano dopo un riavvio", async () => {
		await startBroker();
		const documenti = [{ file: "01-a.md", titolo: "A", scelto: true }];
		await forOrg(call, "qrevely")("db-tasks.create", {
			id: "t1",
			orgId: "qrevely",
			titolo: "Prova",
			fase: "analisi",
			documenti
		});
		await broker.stop();

		await startBroker();
		const task = await forOrg(call, "qrevely")("db-tasks.get", { id: "t1" });
		expect(task.titolo).toBe("Prova");
		expect(task.documenti).toStrictEqual(documenti);
		// Anche l'organizzazione del primo test è ancora lì: le tabelle non si ricreano.
		const org = await forOrg(call, "qrevely")("db-orgs.get", { id: "qrevely" });
		expect(org.name).toBe("QRevely");
		expect((await call("db-organizzazioni.get", { id: "qrevely" })).name).toBe("QRevely");
	});

	it("una colonna nuova si aggiunge anche a un org.sqlite di prima", async () => {
		const tasks = services.find(s => s.name === "db-tasks");
		const { inCoda, ...oldFields } = tasks.mixins[0].settings.fields;
		expect(inCoda).toBeDefined();
		// La tabella creata prima che la colonna esistesse.
		for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(orgFile() + suffix, { force: true });
		const { orgDbMixin } = require("../../lib/db");
		await startBroker([{ name: "db-tasks", mixins: [orgDbMixin("tasks", oldFields)] }]);
		await forOrg(call, "qrevely")("db-tasks.create", {
			id: "vecchio",
			orgId: "qrevely",
			titolo: "Vecchio"
		});
		await broker.stop();

		// La colonna arriva alla prima richiesta, non all'avvio.
		await startBroker();
		await forOrg(call, "qrevely")("db-tasks.create", {
			id: "nuovo",
			orgId: "qrevely",
			titolo: "Nuovo",
			inCoda: "consegna"
		});
		const qrevely = forOrg(call, "qrevely");
		expect((await qrevely("db-tasks.get", { id: "nuovo" })).inCoda).toBe("consegna");
		expect((await qrevely("db-tasks.get", { id: "vecchio" })).titolo).toBe("Vecchio");
	});

	it("booleani e numeri", async () => {
		await startBroker();
		const qrevely = forOrg(call, "qrevely");
		const agent = await qrevely("db-agents.create", {
			orgId: "qrevely",
			nome: "seo",
			ruolo: "SEO",
			skill: ["claude-seo"],
			istruzioni: "x"
		});
		const read = await qrevely("db-agents.get", { id: agent.id });
		expect(read.attivo).toBe(true);
		expect(read.skill).toStrictEqual(["claude-seo"]);

		const run = await qrevely("db-runs.create", {
			orgId: "qrevely",
			taskId: "t1",
			agente: "seo",
			phase: "analisi",
			costUsd: 1.537
		});
		const back = await qrevely("db-runs.get", { id: run.id });
		expect(back.costUsd).toBe(1.537);
		expect(back.steps).toBe(0);
		expect(back.ok).toBeNull();
	});

	it("un'apertura fallita non blocca l'organizzazione: la richiesta dopo riprova", async () => {
		const tasks = services.find(s => s.name === "db-tasks");
		const aperti = [];
		await startBroker([
			{
				...tasks,
				hooks: {
					customs: {
						// SQLITE_BUSY oltre l'attesa, disco pieno: la prima apertura fallisce.
						adapterConnected(adapter) {
							aperti.push(adapter);
							if (aperti.length === 1)
								throw new Error("SQLITE_BUSY: database is locked");
						}
					}
				}
			}
		]);
		const qrevely = forOrg(call, "qrevely");
		// Subito un errore, non un'attesa che riprova ogni secondo.
		await expect(qrevely("db-tasks.find", { query: {} })).rejects.toThrow("SQLITE_BUSY");
		const service = broker.getLocalService("db-tasks");
		expect(service.adapters.size).toBe(0);
		// La connessione dell'apertura fallita è chiusa.
		expect(aperti[0].client.client.pool).toBeUndefined();

		const ids = (await qrevely("db-tasks.find", { query: {} })).map(t => t.id);
		expect(ids).toContain("nuovo");
		expect(aperti).toHaveLength(2);
		expect(service.adapters.size).toBe(1);
	});
});

describe("un database per organizzazione", () => {
	beforeEach(async () => {
		data.reset();
		await startBroker();
		await seedOrg(call, { id: "qrevely", name: "QRevely" });
		await seedOrg(call, { id: "altra", name: "Altra" });
	});

	test("ogni organizzazione ha il suo file", async () => {
		await forOrg(call, "qrevely")("db-tasks.create", { ...riga, id: "t1", orgId: "qrevely" });
		expect(fs.existsSync(path.join(data.dir, "orgs/qrevely/org.sqlite"))).toBe(true);
		expect(await forOrg(call, "altra")("db-tasks.find", { query: {} })).toStrictEqual([]);
		expect(
			(await forOrg(call, "qrevely")("db-tasks.find", { query: {} })).map(t => t.id)
		).toStrictEqual(["t1"]);
	});

	test("senza organizzazione non si legge nulla", async () => {
		await expect(call("db-tasks.find", { query: {} })).rejects.toMatchObject({ code: 400 });
	});

	test("un'organizzazione che non c'è: 404 e nessun file", async () => {
		await expect(forOrg(call, "nessuna")("db-tasks.find", {})).rejects.toMatchObject({
			code: 404
		});
		expect(fs.existsSync(path.join(data.dir, "orgs/nessuna"))).toBe(false);
	});

	test("un id che non è un id non diventa un percorso", async () => {
		for (const id of ["../fuori", "QRevely", "a/b"])
			await expect(forOrg(call, id)("db-tasks.find", {})).rejects.toThrow();
		// Con il file aperto SQLite tiene accanto il suo -wal e il suo -shm; in-uso.pid
		// è del servizio istanze, che tiene la cartella dati.
		const files = fs.readdirSync(data.dir).filter(f => !/-(wal|shm)$/.test(f));
		expect(files.sort()).toStrictEqual(["in-uso.pid", "orgs", "sistema.sqlite"]);
		expect(fs.readdirSync(path.join(data.dir, "orgs")).sort()).toStrictEqual([
			"altra",
			"qrevely"
		]);
	});

	test("l'elenco delle organizzazioni sta in sistema.sqlite", async () => {
		expect((await call("db-organizzazioni.find", { sort: "id" })).map(o => o.id)).toStrictEqual(
			["altra", "qrevely"]
		);
	});
});
