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
const data = useTempData("ai-company-events-db-");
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
let opened;
// Il cookie del proprietario, che riceve gli eventi di ogni organizzazione.
let cookie;

const hostHeader = () => `127.0.0.1:${port}`;

function post(url, body) {
	const headers = {
		Host: hostHeader(),
		Cookie: cookie,
		Origin: `http://${hostHeader()}`,
		"Content-Type": "application/json"
	};
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port, method: "POST", path: url, headers },
			res => {
				res.resume();
				res.on("end", () => resolve(res.statusCode));
			}
		);
		req.on("error", reject);
		req.end(JSON.stringify(body));
	});
}

// Una connessione allo stream: raccoglie i messaggi `event:`/`data:` e tutto il
// testo ricevuto. Ogni connessione aperta si chiude a fine test.
function openStream({ host = hostHeader() } = {}) {
	return new Promise((resolve, reject) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { Host: host, Cookie: cookie }
			},
			res => {
				const stream = {
					res,
					text: "",
					messages: [],
					waiting: [],
					// Aspetta il primo messaggio che soddisfa `test`.
					next(test, ms = 5000) {
						return new Promise((done, fail) => {
							const timer = setTimeout(
								() =>
									fail(
										new Error(`nessun messaggio dopo ${ms} ms: ${stream.text}`)
									),
								ms
							);
							const check = () => {
								const found = stream.messages.find(test);
								if (!found) return false;
								clearTimeout(timer);
								done(found);
								return true;
							};
							if (!check()) stream.waiting.push(check);
						});
					}
				};
				res.setEncoding("utf8");
				res.on("data", chunk => {
					stream.text += chunk;
					const blocks = stream.text.split("\n\n");
					stream.messages = blocks
						.slice(0, -1)
						.filter(block => block.startsWith("event:"))
						.map(block => {
							const lines = block.split("\n");
							const event = lines.find(l => l.startsWith("event: ")).slice(7);
							const data = lines.find(l => l.startsWith("data: ")).slice(6);
							return { event, data: JSON.parse(data) };
						});
					stream.waiting = stream.waiting.filter(check => !check());
				});
				res.on("error", () => {});
				opened.push(req);
				resolve(stream);
			}
		);
		req.on("error", reject);
		opened.push(req);
	});
}

// Il plugin si cerca in ~/.claude: una casa finta, non quella vera.
const fakeHome = () => fakePluginHome("ai-company-events-home-", { "claude-seo": ["seo-audit"] });

beforeEach(async () => {
	opened = [];
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-events-")));
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	const api = broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta solo tasks.
		dependencies: ["tasks"],
		settings: {
			...ApiService.settings,
			port: 0,
			pingMs: 50,
			assets: { folder: path.join(root, "public") }
		}
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, aiRoot: root }
	});
	broker.createService({
		...RunnerService,
		settings: { aiRoot: root, repoRoot: root, bin: FAKE, home: fakeHome() }
	});
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	const call = (action, params, opts) => broker.call(action, params, opts);
	await seedOrg(call);
	cookie = await ownerCookie(call);
});

afterEach(async () => {
	for (const req of opened) req.destroy();
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

test("riceve il cambio di un task", async () => {
	const stream = await openStream();
	expect(stream.res.statusCode).toBe(200);
	expect(stream.res.headers["content-type"]).toMatch(/^text\/event-stream/);
	expect(stream.res.headers["cache-control"]).toBe("no-cache");
	expect(stream.res.headers["x-content-type-options"]).toBe("nosniff");

	// Nessun agente: il task si salva e basta, senza far partire un giro.
	const status = await post(`/api/orgs/${ORG}/tasks`, { titolo: "Un task per la bacheca" });
	expect(status).toBe(201);
	const message = await stream.next(m => m.event === "task");
	expect(message.data.orgId).toBe(ORG);
	expect(typeof message.data.id).toBe("string");
	expect(Object.keys(message.data).sort()).toStrictEqual(["id", "orgId"]);
});

test("riceve il diario", async () => {
	const stream = await openStream();
	const status = await post(`/api/orgs/${ORG}/tasks`, { titolo: "analizza il sito", agente: "Sofia" });
	expect(status).toBe(201);
	const message = await stream.next(
		m => m.event === "activity" && m.data.text === "Legge la sitemap"
	);
	expect(message.data).toMatchObject({ orgId: ORG, agente: "Sofia", kind: "tool" });
	expect(Object.keys(message.data).sort()).toStrictEqual([
		"agente",
		"at",
		"kind",
		"orgId",
		"runId",
		"taskId",
		"text"
	]);
});

test("riceve il cambio di un agente e di un'organizzazione", async () => {
	const stream = await openStream();
	broker.emit("ai.agent.changed", { orgId: ORG, nome: "Sofia" });
	broker.emit("ai.org.changed", { id: ORG });
	const agent = await stream.next(m => m.event === "agent");
	expect(agent.data).toStrictEqual({ orgId: ORG, nome: "Sofia" });
	const org = await stream.next(m => m.event === "org");
	expect(org.data).toStrictEqual({ id: ORG });
});

test("ogni connessione aperta riceve il messaggio, una chiusa non fa danni", async () => {
	const [first, second, closed] = await Promise.all([openStream(), openStream(), openStream()]);
	closed.res.destroy();
	await new Promise(resolve => closed.res.once("close", resolve));
	broker.emit("ai.org.changed", { id: ORG });
	await first.next(m => m.event === "org");
	await second.next(m => m.event === "org");
});

test("un commento di ping tiene vivo lo stream, ogni 25 s di base", async () => {
	expect(ApiService.settings.pingMs).toBe(25000);
	const stream = await openStream();
	const started = Date.now();
	while (!stream.text.includes(": ping\n\n")) {
		assert.ok(Date.now() - started < 3000, "nessun ping");
		await new Promise(resolve => setTimeout(resolve, 20));
	}
});

test("Host sbagliato: 403", async () => {
	const result = await new Promise((resolve, reject) => {
		http.get(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { Host: "evil.example:4700" }
			},
			res => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", chunk => {
					text += chunk;
				});
				res.on("end", () =>
					resolve({ status: res.statusCode, type: res.headers["content-type"], text })
				);
			}
		).on("error", reject);
	});
	assert.equal(result.status, 403);
	expect(result.type).toMatch(/^application\/json/);
	expect(JSON.parse(result.text)).toStrictEqual({ error: "Host non ammesso" });
});

test("lo spegnimento non resta appeso a uno stream aperto", async () => {
	const stream = await openStream();
	const closed = new Promise(resolve => stream.res.once("close", resolve));
	const started = Date.now();
	await broker.stop();
	assert.ok(Date.now() - started < 6000, `stop in ${Date.now() - started} ms`);
	await closed;
});
