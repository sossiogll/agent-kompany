"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg } = require("../helpers/seed");
const { fakePluginHome } = require("../helpers/plugins");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-diary-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const RunnerService = require("../../services/runner.service");

const ORG = "qrevely";
const FAKE = path.join(__dirname, "..", "fake-claude.mjs");

let root;
let broker;
let port;
let wf;
let changed;
// Il cookie del proprietario, che vede ogni organizzazione.
let cookie;

function request(method, url, body) {
	const headers = {
		Host: `127.0.0.1:${port}`,
		Cookie: cookie,
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" })
	};
	return new Promise((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, res => {
			let text = "";
			res.setEncoding("utf8");
			res.on("data", chunk => {
				text += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode, json: () => JSON.parse(text) }));
		});
		req.on("error", reject);
		req.end(body === undefined ? "" : JSON.stringify(body));
	});
}

// Il plugin si cerca in ~/.claude: una casa finta, non quella vera.
const fakeHome = () => fakePluginHome("ai-company-diary-home-", { "claude-seo": ["seo-audit"] });

beforeEach(async () => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-diary-")));
	await startBroker();
	await seedOrg((action, params, opts) => broker.call(action, params, opts));
});

async function startBroker() {
	changed = [];
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	const api = broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta solo tasks.
		dependencies: ["tasks"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, aiRoot: root }
	});
	broker.createService({
		...RunnerService,
		settings: { aiRoot: root, repoRoot: root, bin: FAKE, home: fakeHome() }
	});
	broker.createService({
		name: "ascolta",
		events: { "ai.task.changed": ctx => changed.push(ctx.params) }
	});
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	cookie = await ownerCookie((action, params, opts) => broker.call(action, params, opts));
}

afterEach(async () => {
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

test("un giro lascia run, costo e diario", async () => {
	const created = await request("POST", `/api/orgs/${ORG}/tasks`, {
		titolo: "analizza il sito", agente: "Sofia"
	});
	assert.equal(created.status, 201);
	const { id } = created.json();
	await wf.idle();

	const task = await request("GET", `/api/orgs/${ORG}/tasks/${id}`);
	assert.equal(task.status, 200);
	expect(task.json()).toMatchObject({ fase: "da-confermare", costo: 0.25, ultimo: "" });

	const runs = await request("GET", `/api/orgs/${ORG}/tasks/${id}/runs`);
	assert.equal(runs.status, 200);
	const [run, ...others] = runs.json();
	assert.equal(others.length, 0);
	expect(run).toMatchObject({ phase: "analisi", ok: true, errore: "", costUsd: 0.25 });
	assert.ok(run.steps >= 2, `steps ${run.steps}`);
	assert.ok(run.endedAt >= run.startedAt);
	const texts = run.voci.map(v => v.text);
	assert.ok(texts.includes("Legge la sitemap"), texts.join(" | "));
	assert.ok(texts.includes("Giro finito · 0,25 $"), texts.join(" | "));
	assert.equal(run.steps, run.voci.length);
	assert.ok(texts.every(text => !text.includes("segreto")));
	for (const voce of run.voci)
		expect(Object.keys(voce).sort()).toStrictEqual(["at", "kind", "text"]);

	assert.ok(changed.some(e => e.orgId === ORG && e.id === id));
});

test("i giri di un task che non esiste: 404", async () => {
	const r = await request("GET", `/api/orgs/${ORG}/tasks/2026-01-01-nessuno/runs`);
	assert.equal(r.status, 404);
});

// Un giro rimasto aperto da uno spegnimento brusco non resta «in corso» per
// sempre; uno importato dai registri tiene esito e costo.
test("alla partenza i giri rimasti aperti si chiudono", async () => {
	const call = (action, params, opts) => broker.call(action, params, opts);
	const base = { orgId: ORG, taskId: "2026-11-01-x", agente: "Sofia", phase: "analisi" };
	const open = await forOrg(call, ORG)("db-runs.create", { ...base, startedAt: 1000, steps: 3 });
	const imported = await forOrg(call, ORG)("db-runs.create", {
		...base,
		startedAt: 2000,
		ok: true,
		costUsd: 4.47
	});
	await wf.idle();
	await broker.stop();

	const before = Date.now();
	await startBroker();
	const after = await forOrg(call, ORG)("db-runs.get", { id: open.id });
	expect(after).toMatchObject({
		ok: false,
		errore: "Interrotto: il programma è stato spento",
		steps: 3
	});
	assert.ok(after.endedAt >= before);
	expect(await forOrg(call, ORG)("db-runs.get", { id: imported.id })).toMatchObject({
		endedAt: 2000,
		ok: true,
		costUsd: 4.47
	});
});
