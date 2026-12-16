"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg } = require("../helpers/seed");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-importer-db-");
const services = dbServices();
const { importFromFiles } = require("../../lib/importer");
const { ORGS_DIR } = require("../../lib/paths");

let root;
let dir;
let broker;

function writeTask(id, fields, work = {}) {
	const taskDir = path.join(root, "qrevely", "tasks", id);
	fs.mkdirSync(path.join(taskDir, "work"), { recursive: true });
	fs.mkdirSync(path.join(taskDir, "deliverables"), { recursive: true });
	fs.writeFileSync(path.join(taskDir, "task.md"), fields);
	for (const [name, lines] of Object.entries(work)) {
		fs.writeFileSync(
			path.join(taskDir, "work", name),
			lines.map(line => JSON.stringify(line)).join("\n") + "\n"
		);
	}
}

const call = (action, params, opts) => broker.call(action, params, opts);
const qrevely = (action, params) => forOrg(call, "qrevely")(action, params);

beforeAll(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-importer-"));
	// I file di prima, nella cartella ai-company.
	root = path.join(dir, "ai");
	fs.mkdirSync(path.join(root, "qrevely", "agents"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "qrevely", "org.json"),
		JSON.stringify({
			name: "QRevely",
			read: ["website"],
			domains: ["qrevely.com"],
			credentials: [],
			plugin: "claude-seo"
		})
	);
	fs.writeFileSync(
		path.join(root, "qrevely", "agents", "sofia.md"),
		"---\nnome: Sofia\nruolo: SEO e GEO\nskill: [seo-audit, seo-geo]\n---\n\nSei Sofia.\n"
	);
	writeTask(
		"2026-11-01-fatto",
		[
			"---",
			"titolo: Fatto",
			"agente: Sofia",
			"fase: fatto",
			"lavoro: analisi",
			"sessione: s-1",
			"creato: 2026-11-01T10:00:00.000Z",
			"---",
			"",
			"## Richiesta",
			"",
			"@Sofia fai",
			"",
			"## Cosa ha trovato",
			"",
			"Molto.",
			"",
			"## Documenti proposti",
			"",
			"- [x] 01-a.md — Primo",
			"- [x] 02-b.md — Secondo",
			""
		].join("\n"),
		{
			"run-1000.jsonl": [
				{ type: "assistant" },
				{ type: "result", is_error: false, total_cost_usd: 1 },
				{ type: "result", is_error: false, total_cost_usd: 4.47 }
			]
		}
	);
	writeTask(
		"2026-11-02-da-confermare",
		[
			"---",
			"titolo: Da confermare",
			"agente: Sofia",
			"fase: da-confermare",
			"sessione: s-2",
			"creato: 2026-11-02T10:00:00.000Z",
			"---",
			"",
			"## Richiesta",
			"",
			"@Sofia altro",
			""
		].join("\n")
	);

	// La copia del repo dello sviluppatore e un link: non passano.
	const fatto = path.join(root, "qrevely", "tasks", "2026-11-01-fatto");
	fs.mkdirSync(path.join(fatto, "repo"));
	fs.writeFileSync(path.join(fatto, "repo", "README.md"), "x");
	fs.writeFileSync(path.join(fatto, "deliverables", "01-a.md"), "x");
	fs.symlinkSync(os.homedir(), path.join(fatto, "work", "casa"));

	const broker0 = new ServiceBroker({ logger: false });
	for (const service of services) broker0.createService(service);
	await broker0.start();
	broker = broker0;
});

afterAll(async () => {
	await broker.stop();
	data.restore();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("importazione dai file", () => {
	it("importa organizzazione, agente e task in ogni fase", async () => {
		const result = await importFromFiles({ sourceRoot: root, aiRoot: ORGS_DIR, call });
		expect(result).toStrictEqual({ imported: true, orgs: 1, agents: 1, tasks: 2 });
		expect(await call("db-organizzazioni.find", {})).toMatchObject([
			{ id: "qrevely", name: "QRevely" }
		]);

		const fatto = await qrevely("db-tasks.get", { id: "2026-11-01-fatto" });
		expect(fatto.orgId).toBe("qrevely");
		expect(fatto.fase).toBe("fatto");
		expect(fatto.sessione).toBe("s-1");
		expect(fatto.documenti).toStrictEqual([
			{ file: "01-a.md", titolo: "Primo", scelto: true },
			{ file: "02-b.md", titolo: "Secondo", scelto: true }
		]);
		const aperto = await qrevely("db-tasks.get", { id: "2026-11-02-da-confermare" });
		expect(aperto.fase).toBe("da-confermare");
		expect(aperto.sessione).toBe("s-2");

		const org = await qrevely("db-orgs.get", { id: "qrevely" });
		expect(org.read).toStrictEqual(["website"]);
		expect(org.plugin).toBe("claude-seo");
		const agents = await qrevely("db-agents.find", { query: { orgId: "qrevely" } });
		expect(agents).toHaveLength(1);
		expect(agents[0]).toMatchObject({
			nome: "Sofia",
			ruolo: "SEO e GEO",
			skill: ["seo-audit", "seo-geo"],
			istruzioni: "Sei Sofia.",
			attivo: true
		});
	});

	it("costo dall'ultimo risultato di ogni registro", async () => {
		const runs = await qrevely("db-runs.find", { query: { taskId: "2026-11-01-fatto" } });
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({
			orgId: "qrevely",
			agente: "Sofia",
			phase: "analisi",
			sessione: "s-1",
			costUsd: 4.47,
			startedAt: 1000,
			// Il registro non dice quando è finito: un giro importato non è in corso.
			endedAt: 1000,
			ok: true
		});
	});

	it("le cartelle dei task passano nella cartella dati, senza repo/ né link", () => {
		const task = path.join(ORGS_DIR, "qrevely", "tasks", "2026-11-01-fatto");
		expect(fs.readdirSync(path.join(task, "work")).sort()).toStrictEqual(["run-1000.jsonl"]);
		expect(fs.readdirSync(path.join(task, "deliverables"))).toStrictEqual(["01-a.md"]);
		expect(fs.existsSync(path.join(task, "task.md"))).toBe(true);
		expect(fs.existsSync(path.join(task, "repo"))).toBe(false);
		// I file di prima restano dove sono.
		expect(fs.existsSync(path.join(root, "qrevely", "tasks", "2026-11-01-fatto", "repo"))).toBe(
			true
		);
	});

	it("non riparte con il database già pieno", async () => {
		const before = await qrevely("db-tasks.count");
		const result = await importFromFiles({ sourceRoot: root, aiRoot: ORGS_DIR, call });
		expect(result).toMatchObject({ imported: false });
		expect(await qrevely("db-tasks.count")).toBe(before);
	});
});

describe("importazione con un task rotto", () => {
	let brokenRoot;
	let warn;

	beforeAll(async () => {
		brokenRoot = path.join(dir, "ai-rotto");
		fs.cpSync(root, brokenRoot, { recursive: true });
		writeTaskAt(
			brokenRoot,
			"qrevely",
			"2026-11-03-rotto",
			"---\ntitolo: Rotto\nfase: boh\n---\n"
		);
		// Di nuovo nessuna organizzazione: né l'elenco né le cartelle.
		await call("db-organizzazioni.remove", { id: "qrevely" });
		fs.rmSync(path.join(ORGS_DIR, "qrevely"), { recursive: true, force: true });
	});

	function writeTaskAt(base, org, id, text) {
		const taskDir = path.join(base, org, "tasks", id);
		fs.mkdirSync(path.join(taskDir, "work"), { recursive: true });
		fs.writeFileSync(path.join(taskDir, "task.md"), text);
	}

	beforeEach(() => {
		warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => warn.mockRestore());

	it("un task.md rotto non ferma l'importazione", async () => {
		const result = await importFromFiles({ sourceRoot: brokenRoot, aiRoot: ORGS_DIR, call });
		expect(result).toStrictEqual({ imported: true, orgs: 1, agents: 1, tasks: 2 });
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain("2026-11-03-rotto");
	});
});
