"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg } = require("../helpers/seed");
const { ownerCookie, PROPRIETARIO } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-session-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const NO_SESSION = { error: "Accedi per continuare" };
const OWNER = { email: PROPRIETARIO.email, password: PROPRIETARIO.password };

let root;
let broker;
let port;

function request(method, url, headers = {}, body = { titolo: "x", agente: "Sofia" }) {
	const defaults = {
		Host: `127.0.0.1:${port}`,
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" })
	};
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port, method, path: url, headers: { ...defaults, ...headers } },
			res => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", chunk => {
					text += chunk;
				});
				res.on("end", () =>
					resolve({
						status: res.statusCode,
						headers: res.headers,
						text,
						json: () => JSON.parse(text)
					})
				);
			}
		);
		req.on("error", reject);
		req.end(method === "GET" ? "" : JSON.stringify(body));
	});
}

const call = (action, params, opts) => broker.call(action, params, opts);

// Il proprietario in db-utenti, e il suo cookie dopo l'accesso.
const owner = () => ownerCookie(call).then(() => undefined);
const cookie = () => ownerCookie(call);

// Lo stream degli aggiornamenti resta aperto: basta lo stato della risposta.
function streamStatus(headers = {}, url = "/api/events") {
	return new Promise((resolve, reject) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port,
				path: url,
				headers: { Host: `127.0.0.1:${port}`, ...headers }
			},
			res => {
				resolve(res.statusCode);
				res.destroy();
			}
		);
		req.on("error", reject);
	});
}

beforeEach(async () => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-session-")));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(
		path.join(root, "public", "index.html"),
		'<!doctype html><div id="root"></div>'
	);
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta solo tasks.
		dependencies: ["tasks"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	broker.createService({ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } });
	broker.createService({
		name: "runner",
		actions: { execute: () => ({ ok: false, error: "nessun agente nei test" }) }
	});
	await broker.start();
	port = broker.getLocalService("api").server.address().port;
	await seedOrg((action, params, opts) => broker.call(action, params, opts));
});

afterEach(async () => {
	await broker.stop();
	data.reset();
	fs.rmSync(root, { recursive: true, force: true });
});

afterAll(() => data.restore());

describe("la chiave non c'è più", () => {
	test("né lib/key, né il file della chiave, né /api/session", async () => {
		expect(() => require("../../lib/key")).toThrow(/Cannot find module/);
		assert.equal(ApiService.settings.keyFile, undefined);
		assert.equal(process.env.AI_COMPANY_KEY_FILE, undefined);
		const anonymous = await request("GET", `/api/session?chiave=${"0".repeat(64)}`);
		assert.equal(anonymous.status, 401);
		assert.equal(anonymous.headers["set-cookie"], undefined);
		const r = await request("GET", "/api/session", { Cookie: await cookie() });
		assert.equal(r.status, 404);
	});
});

describe("senza la sessione", () => {
	test("le letture dell'API: 401 con il messaggio", async () => {
		const r = await request("GET", "/api/orgs");
		assert.equal(r.status, 401);
		expect(r.json()).toStrictEqual(NO_SESSION);
	});

	test("le scritture dell'API: 401 e nessun task creato", async () => {
		const r = await request("POST", "/api/orgs/qrevely/tasks");
		assert.equal(r.status, 401);
		expect(r.json()).toStrictEqual(NO_SESSION);
		expect(await broker.call("tasks.list", { orgId: "qrevely" })).toStrictEqual([]);
	});

	test("un cookie con un'altra sessione: 401", async () => {
		const r = await request("GET", "/api/orgs", {
			Cookie: `ai_company_sessione=${"A".repeat(43)}`
		});
		assert.equal(r.status, 401);
		const short = await request("GET", "/api/orgs", { Cookie: "ai_company_sessione=abc" });
		assert.equal(short.status, 401);
		// Il cookie della chiave di prima non vale più.
		const old = await request("GET", "/api/orgs", { Cookie: `ai_company=${"0".repeat(64)}` });
		assert.equal(old.status, 401);
	});

	test("lo stream degli aggiornamenti: 401", async () => {
		assert.equal(await streamStatus(), 401);
	});

	test("i controlli su Host vengono prima: 403", async () => {
		const r = await request("GET", "/api/orgs", { Host: "evil.example" });
		assert.equal(r.status, 403);
	});

	test("la pagina dell'app si carica", async () => {
		const r = await request("GET", "/");
		assert.equal(r.status, 200);
		assert.match(r.text, /<div id="root">/);
	});
});

describe("l'accesso", () => {
	test("con una password sbagliata o senza: 401", async () => {
		await owner();
		for (const body of [
			{ email: OWNER.email, password: "non-è-la-password-giusta" },
			{ email: OWNER.email, password: "" },
			{ email: OWNER.email },
			{}
		]) {
			const r = await request("POST", "/api/accesso/entra", {}, body);
			assert.equal(r.status, 401, JSON.stringify(body));
			expect(r.json()).toStrictEqual({ error: "Email o password non corretti" });
			assert.equal(r.headers["set-cookie"], undefined);
		}
	});

	test("con la password giusta: il cookie della sessione", async () => {
		await owner();
		const r = await request("POST", "/api/accesso/entra", {}, OWNER);
		assert.equal(r.status, 200);
		const [line] = r.headers["set-cookie"];
		const [, token] = line.split(";")[0].match(/^ai_company_sessione=([A-Za-z0-9_-]{43})$/);
		assert.match(line, /;\s*HttpOnly/);
		assert.match(line, /;\s*SameSite=Strict/);
		assert.match(line, /;\s*Path=\//);
		assert.match(line, /;\s*Max-Age=2592000/);
		assert.doesNotMatch(r.text, new RegExp(token));
	});

	test("con il cookie l'API risponde, anche lo stream", async () => {
		const value = await cookie();
		const r = await request("GET", "/api/orgs", { Cookie: `x=1; ${value}` });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual([{ id: "qrevely", name: "QRevely" }]);
		assert.equal(await streamStatus({ Cookie: value }), 200);
	});
});

describe("il controllo della sessione non si aggira col percorso", () => {
	// Né maiuscole, né codifiche, né barre doppie, né `..`: senza cookie nessuna
	// di queste arriva a un'azione.
	const READS = [
		"/API/orgs",
		"/Api/orgs",
		"/aPI/orgs/qrevely/tasks",
		"/%2Fapi/orgs",
		"%2Fapi/orgs",
		"/%61pi/orgs",
		"/%41PI/orgs",
		"//api/orgs",
		"/api/../api/orgs",
		"/x/../api/orgs",
		"/api/./orgs",
		"/API/session/../orgs",
		// Le rotte pubbliche dell'accesso non aprono le altre.
		"/api/accesso/../orgs",
		"/api/accesso/invito/../../orgs",
		"/api/accesso/entra/..%2F..%2Forgs",
		"/api/accesso/stato/../../orgs/qrevely/tasks"
	];

	test.each(READS)("GET %s senza cookie: niente dati", async url => {
		const r = await request("GET", url);
		// 400 lo dà Node stesso a un percorso che non comincia con `/`.
		const allowed = url.startsWith("/") ? [401, 404] : [400];
		assert.ok(allowed.includes(r.status), `${url}: ${r.status}`);
		assert.doesNotMatch(r.text, /QRevely/);
	});

	test("lo stream con altre maiuscole: 401", async () => {
		assert.equal(await streamStatus({}, "/Api/events"), 401);
		assert.equal(await streamStatus({}, "/API/EVENTS"), 401);
	});

	test("una scrittura con altre maiuscole: nessun effetto", async () => {
		for (const url of ["/API/orgs/qrevely", "/Api/orgs/qrevely"]) {
			const r = await request("PUT", url);
			assert.ok([401, 404].includes(r.status), `${url}: ${r.status}`);
		}
		const created = await request("POST", "/API/orgs/qrevely/tasks");
		assert.equal(created.status, 401);
		expect(await broker.call("tasks.list", { orgId: "qrevely" })).toStrictEqual([]);
	});

	test("la rotta /api distingue le maiuscole anche con il cookie", async () => {
		const headers = { Cookie: await cookie() };
		assert.equal((await request("GET", "/api/orgs", headers)).status, 200);
		const upper = await request("GET", "/API/orgs", headers);
		assert.equal(upper.status, 404);
		assert.doesNotMatch(upper.text, /QRevely/);
	});

	test("un indirizzo /API… non diventa la pagina", async () => {
		const r = await request("GET", "/API/qualcosa", { Cookie: await cookie() });
		assert.equal(r.status, 404);
		assert.doesNotMatch(r.text, /root/);
	});
});
