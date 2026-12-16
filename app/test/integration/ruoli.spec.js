"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg, SOFIA } = require("../helpers/seed");
const { fakePluginHome } = require("../helpers/plugins");
const { login } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-ruoli-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const AgentsService = require("../../services/agents.service");
const OrgsService = require("../../services/orgs.service");
const { hashPassword, hashToken, newToken } = require("../../lib/accesso");
const { ORGS_DIR } = require("../../lib/paths");
const { taskDir } = require("../../lib/store");

const ACCEDI = { error: "Accedi per continuare" };
const PERMESSI = { error: "Non hai i permessi per questa azione" };
const LOGIN_ERRATO = { error: "Email o password non corretti" };
const PASSWORD = "password-di-tutti-i-test";
const HOST_ESTERNO = "ai.example.com";
const COOKIE = /^ai_company_sessione=([A-Za-z0-9_-]{43})$/;
// Un obiettivo di qrevely con Sofia responsabile, per il pulsante del punto.
const OBIETTIVO = {
	id: "ob-1",
	titolo: "100 clienti",
	descrizione: "",
	scadenza: "",
	stato: "attivo",
	destinatari: [],
	responsabile: "Sofia",
	traguardo: 100,
	cadenza: "manuale",
	giorno: "lun",
	idoneoDal: "",
	ultimoTentativo: ""
};
const GOOD_DOC =
	"## Cosa fare\n\nx\n\n## Dove\n\nx\n\n## Perché\n\nx\n\n## Come verificarlo\n\nx\n";

// Il proprietario, un amministratore e un membro di qrevely, un lettore e un
// membro di altra.
const PERSONE = {
	paola: { nome: "Paola", proprietario: true },
	anna: { nome: "Anna", ruoli: { qrevely: "amministratore" } },
	marco: { nome: "Marco", ruoli: { qrevely: "membro" } },
	lia: { nome: "Lia", ruoli: { altra: "lettore" } },
	pietro: { nome: "Pietro", ruoli: { altra: "membro" } }
};

let root;
let home;
let broker;
let api;
let port;
let wf;
let tasksSvc;
let jobs;
let logged;
let hash;
let people;
let previousHosts;

const call = (action, params, opts) => broker.call(action, params, opts);

// Al posto del runner vero: ricorda i giri (con il loro prompt) e scrive quello
// che scriverebbe un agente.
const runner = {
	name: "runner",
	actions: {
		execute(ctx) {
			const job = ctx.params;
			jobs.push(job);
			const dir = taskDir(ORGS_DIR, job.org.id, job.task.id);
			if (job.phase === "analisi") {
				fs.writeFileSync(
					path.join(dir, "work", "proposal.json"),
					JSON.stringify({ summary: "x", documents: [{ file: "01-a.md", title: "A" }] })
				);
			} else {
				fs.writeFileSync(path.join(dir, "deliverables", "01-a.md"), GOOD_DOC);
			}
			return { ok: true, error: null };
		},
		stopOrg() {},
		releaseOrg() {},
		stopTask() {},
		releaseTask() {}
	}
};

async function startBroker({ aliases = {} } = {}) {
	jobs = [];
	logged = [];
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	const [route] = ApiService.settings.routes;
	api = broker.createService({
		...ApiService,
		// Qui documenti non c'è: l'api aspetta gli altri.
		dependencies: ["tasks", "orgs", "agents", "accesso"],
		settings: {
			...ApiService.settings,
			port: 0,
			assets: { folder: path.join(root, "public") },
			routes: [{ ...route, aliases: { ...route.aliases, ...aliases } }]
		}
	});
	api.logger.info = (...args) => logged.push(args.join(" "));
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, sourceRoot: root, repoRoot: root }
	});
	broker.createService({ ...AgentsService, settings: { ...AgentsService.settings, home } });
	broker.createService({
		...OrgsService,
		settings: {
			...OrgsService.settings,
			home,
			repoRoot: root,
			aiDir: path.join(root, "ai-company")
		}
	});
	broker.createService(runner);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	tasksSvc = tasks;
}

async function stopBroker() {
	if (!broker.started) return;
	await wf.idle();
	await broker.stop();
}

// Una sessione come quella che apre l'accesso, senza rifare scrypt a ogni prova.
async function openSession(utenteId) {
	const { token, hash: id } = newToken();
	const now = Date.now();
	await call("db-sessioni.create", { id, utenteId, createdAt: now, usataAt: now });
	return `ai_company_sessione=${token}`;
}

async function addPerson(key, nome, { proprietario = false, ruoli = {} } = {}) {
	const id = randomUUID();
	const now = Date.now();
	const email = `${key}@example.com`;
	await call("db-utenti.create", {
		id,
		nome,
		email,
		password: hash,
		proprietario,
		attivo: true,
		createdAt: now,
		passwordAt: now
	});
	for (const [orgId, ruolo] of Object.entries(ruoli))
		await call("db-iscrizioni.create", { orgId, utenteId: id, ruolo, createdAt: now });
	return { id, nome, email, cookie: await openSession(id) };
}

async function seedPeople() {
	people = {};
	for (const [key, { nome, ...rest }] of Object.entries(PERSONE))
		people[key] = await addPerson(key, nome, rest);
}

const cookieOf = who => (who === "nessuno" ? undefined : people[who].cookie);

function request(method, url, { body, cookie, headers = {} } = {}) {
	const defaults = {
		Host: `127.0.0.1:${port}`,
		...(cookie ? { Cookie: cookie } : {}),
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" })
	};
	const payload = body === undefined ? "" : JSON.stringify(body);
	// Con la lunghezza: Node non manda a pezzi il corpo di un DELETE.
	const length = { "Content-Length": Buffer.byteLength(payload) };
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port,
				method,
				path: url,
				headers: { ...defaults, ...length, ...headers }
			},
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
		req.end(payload);
	});
}

const opened = [];

// Lo stream degli aggiornamenti con il cookie di qualcuno: raccoglie i messaggi
// e sa quando il server l'ha chiuso.
function openStream(cookie, headers = {}) {
	return new Promise((resolve, reject) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { Host: `127.0.0.1:${port}`, Cookie: cookie, ...headers }
			},
			res => {
				const stream = {
					res,
					text: "",
					messages: [],
					closed: false,
					next(test, ms = 5000) {
						const started = Date.now();
						return (async () => {
							for (;;) {
								const found = stream.messages.find(test);
								if (found) return found;
								if (Date.now() - started > ms)
									throw new Error(
										`nessun messaggio dopo ${ms} ms: ${stream.text}`
									);
								await new Promise(done => setTimeout(done, 10));
							}
						})();
					},
					async whenClosed(ms = 5000) {
						const started = Date.now();
						while (!stream.closed) {
							if (Date.now() - started > ms)
								throw new Error("lo stream è ancora aperto");
							await new Promise(done => setTimeout(done, 10));
						}
					}
				};
				res.setEncoding("utf8");
				res.on("data", chunk => {
					stream.text += chunk;
					stream.messages = stream.text
						.split("\n\n")
						.slice(0, -1)
						.filter(block => block.startsWith("event:"))
						.map(block => {
							const lines = block.split("\n");
							return {
								event: lines.find(l => l.startsWith("event: ")).slice(7),
								data: JSON.parse(lines.find(l => l.startsWith("data: ")).slice(6))
							};
						});
				});
				res.on("error", () => {});
				res.on("close", () => {
					stream.closed = true;
				});
				resolve(stream);
			}
		);
		req.on("error", reject);
		opened.push(req);
	});
}

// L'organizzazione di un messaggio dello stream.
const orgOfMessage = m => (m.event === "org" ? m.data.id : m.data.orgId);

// Gli annunci di qrevely, poi quello di altra: chi riceve il secondo ha già
// ricevuto (o no) i primi.
function emitQrevelyThenAltra() {
	broker.emit("ai.task.changed", { orgId: "qrevely", id: "un-task" });
	broker.emit("ai.activity", {
		runId: 1,
		orgId: "qrevely",
		taskId: "un-task",
		agente: "Sofia",
		at: 1,
		kind: "tool",
		text: "Legge la sitemap"
	});
	broker.emit("ai.agent.changed", { orgId: "qrevely", nome: "Sofia" });
	broker.emit("ai.org.changed", { id: "qrevely" });
	broker.emit("ai.org.changed", { id: "altra" });
}

beforeAll(async () => {
	hash = await hashPassword(PASSWORD);
	home = fakePluginHome("ai-company-ruoli-home-", { "claude-seo": ["seo-audit"] });
	previousHosts = process.env.AI_COMPANY_HOSTS;
	process.env.AI_COMPANY_HOSTS = ` ${HOST_ESTERNO} , altro.example.org`;
});

afterAll(() => {
	if (previousHosts === undefined) delete process.env.AI_COMPANY_HOSTS;
	else process.env.AI_COMPANY_HOSTS = previousHosts;
	fs.rmSync(home, { recursive: true, force: true });
	data.restore();
});

beforeEach(async () => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-ruoli-")));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(
		path.join(root, "public", "index.html"),
		'<!doctype html><div id="root"></div>'
	);
	await startBroker();
	await seedOrg(call);
	await seedOrg(call, {
		id: "altra",
		name: "Altra",
		agents: [{ ...SOFIA, nome: "Luca", istruzioni: "Sei Luca." }]
	});
});

afterEach(async () => {
	for (const req of opened.splice(0)) req.destroy();
	await stopBroker();
	data.reset();
	fs.rmSync(root, { recursive: true, force: true });
});

describe("senza utenti", () => {
	test("all'avvio il log ha il link per creare il proprietario, con la porta vera", async () => {
		const codice = await call("accesso.codiceAvvio");
		assert.match(codice, /^[0-9a-f]{32}$/);
		expect(logged).toContain(
			`Crea il proprietario: http://127.0.0.1:${port}/crea-proprietario?codice=${codice}`
		);
		assert.ok(!logged.some(line => /chiave=|\/api\/session/.test(line)), logged.join("\n"));
		const stato = await request("GET", "/api/accesso/stato");
		assert.equal(stato.status, 200);
		expect(stato.json()).toStrictEqual({ proprietario: false, utente: null });
	});

	test("il proprietario nasce dal codice: cookie della sessione, niente token nel corpo", async () => {
		const codice = await call("accesso.codiceAvvio");
		const wrong = await request("POST", "/api/accesso/proprietario", {
			body: {
				codice: "0".repeat(32),
				nome: "Paola",
				email: "paola@example.com",
				password: PASSWORD
			}
		});
		assert.equal(wrong.status, 403);
		expect(wrong.json()).toStrictEqual(PERMESSI);
		assert.equal(wrong.headers["set-cookie"], undefined);

		const r = await request("POST", "/api/accesso/proprietario", {
			body: { codice, nome: "Paola", email: "paola@example.com", password: PASSWORD }
		});
		assert.equal(r.status, 201);
		const [cookie] = r.headers["set-cookie"];
		const value = cookie.split(";")[0];
		const [, token] = value.match(COOKIE);
		assert.match(cookie, /;\s*HttpOnly/);
		assert.match(cookie, /;\s*SameSite=Strict/);
		assert.match(cookie, /;\s*Path=\//);
		assert.match(cookie, /;\s*Max-Age=2592000/);
		assert.doesNotMatch(cookie, /Secure/);
		assert.doesNotMatch(r.text, new RegExp(token));
		expect(r.json()).toStrictEqual({
			utente: {
				id: expect.any(String),
				nome: "Paola",
				email: "paola@example.com",
				proprietario: true
			}
		});
		const me = await request("GET", "/api/me", { cookie: value });
		assert.equal(me.status, 200);
		expect(me.json().ruoli).toStrictEqual({
			qrevely: "amministratore",
			altra: "amministratore"
		});
		// Il codice non vale più.
		assert.equal(await call("accesso.codiceAvvio"), null);
	});

	test("con un utente, al riavvio il link non si stampa", async () => {
		await addPerson("paola", "Paola", { proprietario: true });
		await stopBroker();
		await startBroker();
		assert.ok(!logged.some(line => line.includes("crea-proprietario")), logged.join("\n"));
	});
});

describe("con le persone", () => {
	beforeEach(() => seedPeople());

	test("Review Focus 1: un membro di altra non legge, non scrive e non scarica nulla di qrevely", async () => {
		const [task] = await forOrg(call, "qrevely")("db-tasks.find", { query: {} });
		assert.equal(task, undefined);
		const created = await request("POST", "/api/orgs/qrevely/tasks", {
			cookie: people.anna.cookie,
			body: { titolo: "Un task di qrevely" }
		});
		assert.equal(created.status, 201);
		const { id } = created.json();
		const cases = [
			["GET", "/api/orgs/qrevely"],
			["GET", "/api/orgs/qrevely/tasks"],
			["GET", `/api/orgs/qrevely/tasks/${id}`],
			["GET", `/api/orgs/qrevely/tasks/${id}/runs`],
			["GET", `/api/orgs/qrevely/tasks/${id}/deliverables/01-a.md`],
			["GET", "/api/orgs/qrevely/dashboard"],
			["GET", "/api/orgs/qrevely/azienda"],
			["GET", "/api/orgs/qrevely/agents"],
			["GET", "/api/orgs/qrevely/agents/Sofia"],
			["GET", "/api/orgs/qrevely/organigramma"],
			["POST", "/api/orgs/qrevely/tasks", { titolo: "Intruso" }],
			["PATCH", `/api/orgs/qrevely/tasks/${id}`, { titolo: "Intruso" }],
			["DELETE", `/api/orgs/qrevely/tasks/${id}`],
			["POST", `/api/orgs/qrevely/tasks/${id}/move`, { fase: "backlog" }]
		];
		for (const [method, url, body] of cases) {
			const r = await request(method, url, { cookie: people.pietro.cookie, body });
			assert.equal(r.status, 403, `${method} ${url}`);
			expect(r.json()).toStrictEqual(PERMESSI);
			assert.doesNotMatch(r.text, /QRevely|Un task di qrevely/);
		}
		const tasks = await call("tasks.list", { orgId: "qrevely" });
		expect(tasks.map(t => t.titolo)).toStrictEqual(["Un task di qrevely"]);
	});

	test("Review Focus 1: lo stream di un membro di altra non manda nulla di qrevely", async () => {
		const pietro = await openStream(people.pietro.cookie);
		const paola = await openStream(people.paola.cookie);
		assert.equal(pietro.res.statusCode, 200);
		emitQrevelyThenAltra();
		await pietro.next(m => m.event === "org" && m.data.id === "altra");
		await paola.next(m => m.event === "org" && m.data.id === "altra");
		expect(pietro.messages).toStrictEqual([{ event: "org", data: { id: "altra" } }]);
		assert.doesNotMatch(pietro.text, /qrevely|Sofia|sitemap/);
		// Il proprietario riceve tutto.
		expect(paola.messages.map(m => [m.event, orgOfMessage(m)])).toStrictEqual([
			["task", "qrevely"],
			["activity", "qrevely"],
			["agent", "qrevely"],
			["org", "qrevely"],
			["org", "altra"]
		]);
	});

	test("Review Focus 2: «Esci da tutti i dispositivi» chiude anche lo stream già aperto", async () => {
		const other = await openSession(people.marco.id);
		const stream = await openStream(people.marco.cookie);
		assert.equal(stream.res.statusCode, 200);
		const r = await request("POST", "/api/me/esci-ovunque", { cookie: other });
		assert.equal(r.status, 200);
		const [cleared] = r.headers["set-cookie"];
		assert.match(cleared, /^ai_company_sessione=;/);
		assert.match(cleared, /;\s*Max-Age=0/);
		await stream.whenClosed();
		for (const cookie of [people.marco.cookie, other]) {
			const me = await request("GET", "/api/me", { cookie });
			assert.equal(me.status, 401);
			expect(me.json()).toStrictEqual(ACCEDI);
		}
		const again = await openStream(people.marco.cookie);
		assert.equal(again.res.statusCode, 401);
	});

	test("Review Focus 2: il cambio di password chiude gli altri stream; quello della sessione che cambia resta", async () => {
		const current = await openSession(people.marco.id);
		const old = await openStream(people.marco.cookie);
		const kept = await openStream(current);
		const nuova = "una-password-nuova-per-marco";
		const wrong = await request("PUT", "/api/me/password", {
			cookie: current,
			body: { attuale: "non-è-questa-la-password", nuova }
		});
		assert.equal(wrong.status, 400);
		const r = await request("PUT", "/api/me/password", {
			cookie: current,
			body: { attuale: PASSWORD, nuova }
		});
		assert.equal(r.status, 200);
		await old.whenClosed();
		assert.equal(
			(await request("GET", "/api/me", { cookie: people.marco.cookie })).status,
			401
		);
		assert.equal((await request("GET", "/api/me", { cookie: current })).status, 200);
		broker.emit("ai.org.changed", { id: "qrevely" });
		await kept.next(m => m.event === "org" && m.data.id === "qrevely");
		assert.equal(kept.closed, false);
		const fresh = await login(port, people.marco.email, nuova);
		assert.match(fresh, COOKIE);
	});

	test("Review Focus 2: il link della password chiude gli stream dell'utente", async () => {
		const stream = await openStream(people.marco.cookie);
		const denied = await request("POST", `/api/utenti/${people.marco.id}/link-password`, {
			cookie: people.anna.cookie
		});
		assert.equal(denied.status, 403);
		const created = await request("POST", `/api/utenti/${people.marco.id}/link-password`, {
			cookie: people.paola.cookie
		});
		assert.equal(created.status, 201);
		const token = created.json().link.split("/").pop();
		const [row] = await call("db-inviti.find", { query: { tipo: "password" } });
		assert.equal(row.creatoDa, people.paola.id);
		const info = await request("GET", `/api/accesso/invito/${token}`);
		assert.equal(info.status, 200);
		expect(info.json()).toMatchObject({ tipo: "password", email: people.marco.email });
		const r = await request("POST", `/api/accesso/invito/${token}`, {
			body: { password: "la-password-scelta-da-marco" }
		});
		assert.equal(r.status, 200);
		assert.match(r.headers["set-cookie"][0].split(";")[0], COOKIE);
		await stream.whenClosed();
		assert.equal(
			(await request("GET", "/api/me", { cookie: people.marco.cookie })).status,
			401
		);
	});

	test("«Esci» chiude la sessione, il suo stream e toglie il cookie", async () => {
		const stream = await openStream(people.marco.cookie);
		const r = await request("POST", "/api/accesso/esci", { cookie: people.marco.cookie });
		assert.equal(r.status, 200);
		assert.match(r.headers["set-cookie"][0], /^ai_company_sessione=;.*Max-Age=0/);
		await stream.whenClosed();
		assert.equal(
			(await request("GET", "/api/me", { cookie: people.marco.cookie })).status,
			401
		);
		// Senza sessione «Esci» risponde lo stesso.
		assert.equal((await request("POST", "/api/accesso/esci")).status, 200);
	});

	test("tolto da un'organizzazione: lo stream resta aperto ma non manda più i suoi eventi", async () => {
		await call("db-iscrizioni.create", {
			orgId: "altra",
			utenteId: people.marco.id,
			ruolo: "lettore",
			createdAt: Date.now()
		});
		const stream = await openStream(people.marco.cookie);
		broker.emit("ai.org.changed", { id: "qrevely" });
		await stream.next(m => m.event === "org" && m.data.id === "qrevely");
		const r = await request("DELETE", `/api/orgs/qrevely/persone/${people.marco.id}`, {
			cookie: people.anna.cookie
		});
		assert.equal(r.status, 200);
		const before = stream.messages.length;
		emitQrevelyThenAltra();
		await stream.next(m => m.event === "org" && m.data.id === "altra");
		expect(stream.messages.slice(before)).toStrictEqual([
			{ event: "org", data: { id: "altra" } }
		]);
		assert.equal(stream.closed, false);
		const tasks = await request("GET", "/api/orgs/qrevely/tasks", {
			cookie: people.marco.cookie
		});
		assert.equal(tasks.status, 403);
	});

	// Fra la sessione letta all'apertura dello stream e la sua registrazione può
	// arrivare un cambio: `hook` gira proprio lì, una volta.
	function changeWhileOpening(hook) {
		const original = api.sessionOf;
		api.sessionOf = async function sessionOf(req) {
			const sessione = await original.call(this, req);
			if (req.url.startsWith("/api/events") && hook) {
				const run = hook;
				hook = null;
				await run();
			}
			return sessione;
		};
	}

	test("tolto mentre lo stream si apre: niente eventi di quell'organizzazione", async () => {
		await call("db-iscrizioni.create", {
			orgId: "altra",
			utenteId: people.marco.id,
			ruolo: "lettore",
			createdAt: Date.now()
		});
		changeWhileOpening(() =>
			call("accesso.togli", { orgId: "qrevely", utenteId: people.marco.id })
		);
		const stream = await openStream(people.marco.cookie);
		assert.equal(stream.res.statusCode, 200);
		// Subito, mentre lo stream rilegge ancora la sessione.
		emitQrevelyThenAltra();
		await stream.next(m => m.event === "org" && m.data.id === "altra");
		expect(stream.messages).toStrictEqual([{ event: "org", data: { id: "altra" } }]);
	});

	test("sessione chiusa mentre lo stream si apre: lo stream si chiude subito", async () => {
		changeWhileOpening(() => call("accesso.esciOvunque", { utenteId: people.marco.id }));
		const stream = await openStream(people.marco.cookie);
		await stream.whenClosed(2000);
		assert.doesNotMatch(stream.text, /event:/);
	});

	test("declassato a lettore: niente più scritture, lo stream continua", async () => {
		const stream = await openStream(people.marco.cookie);
		const persone = await request("GET", "/api/orgs/qrevely/persone", {
			cookie: people.anna.cookie
		});
		assert.equal(persone.status, 200);
		expect(persone.json().iscritti.map(p => [p.nome, p.ruolo])).toStrictEqual([
			["Paola", "amministratore"],
			["Anna", "amministratore"],
			["Marco", "membro"]
		]);
		const r = await request("PUT", `/api/orgs/qrevely/persone/${people.marco.id}`, {
			cookie: people.anna.cookie,
			body: { ruolo: "lettore" }
		});
		assert.equal(r.status, 200);
		const write = await request("POST", "/api/orgs/qrevely/tasks", {
			cookie: people.marco.cookie,
			body: { titolo: "Non più" }
		});
		assert.equal(write.status, 403);
		broker.emit("ai.org.changed", { id: "qrevely" });
		await stream.next(m => m.event === "org" && m.data.id === "qrevely");
	});

	test("ogni livello, rotta per rotta", async () => {
		const marco = () => people.marco.id;
		await forOrg(call, "qrevely")("db-orgs.update", { id: "qrevely", obiettivi: [OBIETTIVO] });
		const agente = { ruolo: "SEO", plugins: ["claude-seo"], skill: ["claude-seo:seo-audit"] };
		// [utente, metodo, percorso, corpo, stato atteso]
		const CASES = [
			// Senza sessione: solo le rotte di accesso.
			["nessuno", "GET", "/api/me", undefined, 401],
			["nessuno", "GET", "/api/orgs", undefined, 401],
			["nessuno", "GET", "/api/plugins", undefined, 401],
			["nessuno", "GET", "/api/riepilogo", undefined, 401],
			["nessuno", "GET", "/api/orgs/qrevely/tasks", undefined, 401],
			["nessuno", "POST", "/api/orgs/qrevely/tasks", { titolo: "x" }, 401],
			["nessuno", "GET", "/api/accesso/stato", undefined, 200],
			// Con una sessione qualsiasi.
			["lia", "GET", "/api/me", undefined, 200],
			["lia", "GET", "/api/orgs", undefined, 200],
			["lia", "GET", "/api/plugins", undefined, 200],
			["lia", "GET", "/api/riepilogo", undefined, 200],
			["lia", "GET", "/api/models", undefined, 200],
			["lia", "PUT", "/api/me/nome", { nome: "Lia" }, 200],
			// Lettore: le letture della sua organizzazione, nessuna scrittura.
			["lia", "GET", "/api/orgs/altra", undefined, 200],
			["lia", "GET", "/api/orgs/altra/tasks", undefined, 200],
			["lia", "GET", "/api/orgs/altra/tasks/inesistente", undefined, 404],
			["lia", "GET", "/api/orgs/altra/tasks/inesistente/runs", undefined, 404],
			[
				"lia",
				"GET",
				"/api/orgs/altra/tasks/inesistente/deliverables/01-a.md",
				undefined,
				404
			],
			["lia", "GET", "/api/orgs/altra/dashboard", undefined, 200],
			["lia", "GET", "/api/orgs/altra/azienda", undefined, 200],
			["lia", "GET", "/api/orgs/altra/agents", undefined, 200],
			["lia", "GET", "/api/orgs/altra/agents/Luca", undefined, 200],
			["lia", "GET", "/api/orgs/qrevely/tasks", undefined, 403],
			["lia", "POST", "/api/orgs/altra/tasks", { titolo: "x" }, 403],
			["lia", "PATCH", "/api/orgs/altra/tasks/inesistente", { titolo: "x" }, 403],
			["lia", "DELETE", "/api/orgs/altra/tasks/inesistente", undefined, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/move", { fase: "da-fare" }, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/confirm", { files: [] }, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/changes", { note: "x" }, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/retry", undefined, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/stop", undefined, 403],
			["lia", "POST", "/api/orgs/altra/tasks/inesistente/attese/a1/pronta", undefined, 403],
			["lia", "POST", "/api/orgs/altra/obiettivi/ob-1/punto", undefined, 403],
			// Membro: i task sì, il resto dell'organizzazione no.
			["pietro", "POST", "/api/orgs/altra/tasks", { titolo: "Di Pietro" }, 201],
			["pietro", "PATCH", "/api/orgs/altra/tasks/inesistente", { titolo: "x" }, 404],
			["pietro", "DELETE", "/api/orgs/altra/tasks/inesistente", undefined, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/move", { fase: "da-fare" }, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/confirm", { files: [] }, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/changes", { note: "x" }, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/retry", undefined, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/stop", undefined, 404],
			["pietro", "POST", "/api/orgs/altra/tasks/inesistente/attese/a1/pronta", undefined, 404],
			["pietro", "POST", "/api/orgs/qrevely/tasks", { titolo: "x" }, 403],
			["marco", "PUT", "/api/orgs/qrevely", { name: "QRevely" }, 403],
			["marco", "POST", "/api/orgs/qrevely/permissions/diff", {}, 403],
			["marco", "PUT", "/api/orgs/qrevely/azienda", { missione: "x" }, 403],
			["marco", "POST", "/api/orgs/qrevely/obiettivi/ob-1/punto", undefined, 403],
			["marco", "POST", "/api/orgs/qrevely/pausa", { pausa: false }, 403],
			["marco", "POST", "/api/orgs/qrevely/agents", { nome: "Nuovo", ...agente }, 403],
			["marco", "PUT", "/api/orgs/qrevely/agents/Sofia", { ruolo: "x" }, 403],
			["marco", "DELETE", "/api/orgs/qrevely/agents/Sofia", undefined, 403],
			["marco", "POST", "/api/orgs/qrevely/agents/Sofia/rinomina", { nuovo: "Giulia" }, 403],
			["lia", "POST", "/api/orgs/altra/agents/Luca/rinomina", { nuovo: "Giulia" }, 403],
			["marco", "GET", "/api/orgs/qrevely/persone", undefined, 403],
			[
				"marco",
				"POST",
				"/api/orgs/qrevely/inviti",
				{ email: "x@example.com", ruolo: "membro" },
				403
			],
			["marco", "DELETE", "/api/orgs/qrevely/inviti/sconosciuto", undefined, 403],
			[
				"marco",
				"PUT",
				`/api/orgs/qrevely/persone/${marco()}`,
				{ ruolo: "amministratore" },
				403
			],
			["marco", "DELETE", `/api/orgs/qrevely/persone/${marco()}`, undefined, 403],
			// Amministratore: tutto della sua organizzazione, niente delle altre.
			["anna", "POST", "/api/orgs/qrevely/obiettivi/ob-1/punto", undefined, 201],
			["anna", "POST", "/api/orgs/qrevely/obiettivi/ob-99/punto", undefined, 404],
			["anna", "POST", "/api/orgs/altra/obiettivi/ob-1/punto", undefined, 403],
			["anna", "PUT", "/api/orgs/qrevely", { name: "QRevely" }, 200],
			["anna", "POST", "/api/orgs/qrevely/permissions/diff", {}, 200],
			["anna", "POST", "/api/orgs/qrevely/pausa", { pausa: false }, 200],
			["anna", "PUT", "/api/orgs/qrevely/azienda", { missione: "x" }, 200],
			["anna", "PUT", "/api/orgs/qrevely/agents/Sofia", { ruolo: "SEO" }, 200],
			["anna", "POST", "/api/orgs/qrevely/agents", { nome: "Nuovo", ...agente }, 201],
			["anna", "DELETE", "/api/orgs/qrevely/agents/Nuovo", undefined, 200],
			["anna", "GET", "/api/orgs/qrevely/persone", undefined, 200],
			[
				"anna",
				"POST",
				"/api/orgs/qrevely/inviti",
				{ email: "x@example.com", ruolo: "membro" },
				201
			],
			["anna", "DELETE", "/api/orgs/qrevely/inviti/sconosciuto", undefined, 404],
			// Marco, già provato qui sopra, da membro passa a lettore e poi esce.
			["anna", "PUT", `/api/orgs/qrevely/persone/${marco()}`, { ruolo: "lettore" }, 200],
			["anna", "DELETE", `/api/orgs/qrevely/persone/${marco()}`, undefined, 200],
			["anna", "PUT", "/api/orgs/altra", { name: "Altra" }, 403],
			["anna", "GET", "/api/orgs/altra/tasks", undefined, 403],
			["anna", "GET", "/api/orgs/altra/persone", undefined, 403],
			["anna", "POST", "/api/orgs", { name: "Terza" }, 403],
			["anna", "POST", `/api/utenti/${marco()}/link-password`, undefined, 403],
			["anna", "DELETE", "/api/orgs/qrevely", { conferma: "QRevely" }, 403],
			// Proprietario: amministratore di tutte, e le sue rotte.
			["paola", "GET", "/api/orgs/altra/tasks", undefined, 200],
			["paola", "PUT", "/api/orgs/altra", { name: "Altra" }, 200],
			["paola", "GET", "/api/orgs/altra/persone", undefined, 200],
			["paola", "GET", "/api/orgs/inesistente/tasks", undefined, 404],
			["paola", "POST", "/api/orgs", { name: "Terza" }, 201],
			["paola", "POST", `/api/utenti/${marco()}/link-password`, undefined, 201],
			["paola", "DELETE", "/api/orgs/inesistente", { conferma: "Inesistente" }, 404],
			// Né codiceAvvio né i servizi dati hanno una rotta.
			["paola", "GET", "/api/accesso/codiceAvvio", undefined, 404],
			["nessuno", "GET", "/api/accesso/codiceAvvio", undefined, 401],
			["paola", "POST", "/api/db-utenti/find", {}, 404],
			["paola", "GET", "/api/accesso.codiceAvvio", undefined, 404]
		];
		const got = [];
		for (const [who, method, url, body] of CASES) {
			const r = await request(method, url, { cookie: cookieOf(who), body });
			got.push([who, method, url, body, r.status]);
		}
		expect(got).toStrictEqual(CASES);
	});

	test("ogni alias ha il suo livello, e ogni livello il suo alias", () => {
		const [route] = ApiService.settings.routes;
		const KNOWN = [
			"pubblico",
			"sessione",
			"lettore",
			"membro",
			"amministratore",
			"proprietario"
		];
		expect(Object.keys(route.livelli).sort()).toStrictEqual(Object.keys(route.aliases).sort());
		for (const [alias, livello] of Object.entries(route.livelli))
			assert.ok(KNOWN.includes(livello), `${alias}: ${livello}`);
		// Ogni GET di un'organizzazione si legge da lettore, salvo Persone e le
		// AI collegate (programmi e accessi del Mac: da amministratore).
		const DA_AMMINISTRATORE = ["GET orgs/:orgId/persone", "GET orgs/:orgId/fornitori"];
		for (const [alias, livello] of Object.entries(route.livelli))
			if (alias.startsWith("GET orgs/:orgId") && !DA_AMMINISTRATORE.includes(alias))
				assert.equal(livello, "lettore", alias);
		for (const alias of DA_AMMINISTRATORE) assert.equal(route.livelli[alias], "amministratore");
	});

	test("una rotta senza livello si rifiuta, anche al proprietario", async () => {
		await stopBroker();
		const reached = [];
		await startBroker({
			aliases: {
				"GET orgs/:orgId/segreto": function segreto(req, res) {
					reached.push(req.url);
					res.end("segreto");
				}
			}
		});
		const r = await request("GET", "/api/orgs/qrevely/segreto", {
			cookie: people.paola.cookie
		});
		assert.equal(r.status, 403);
		expect(r.json()).toStrictEqual(PERMESSI);
		expect(reached).toStrictEqual([]);
	});

	test("GET /api/orgs dà solo le organizzazioni dell'utente; il proprietario le vede tutte", async () => {
		const orgsOf = async who =>
			(await request("GET", "/api/orgs", { cookie: people[who].cookie })).json();
		expect(await orgsOf("lia")).toStrictEqual([{ id: "altra", name: "Altra" }]);
		expect(await orgsOf("marco")).toStrictEqual([{ id: "qrevely", name: "QRevely" }]);
		expect(await orgsOf("paola")).toStrictEqual([
			{ id: "altra", name: "Altra" },
			{ id: "qrevely", name: "QRevely" }
		]);
	});

	test("il punto chiesto col pulsante ha il nome di chi lo chiede", async () => {
		await forOrg(call, "qrevely")("db-orgs.update", { id: "qrevely", obiettivi: [OBIETTIVO] });
		const r = await request("POST", "/api/orgs/qrevely/obiettivi/ob-1/punto", {
			cookie: people.anna.cookie
		});
		assert.equal(r.status, 201);
		expect(r.json()).toMatchObject({
			tipo: "punto",
			obiettivoId: "ob-1",
			agente: "Sofia",
			creatoDa: "Anna"
		});
		const [org] = await forOrg(call, "qrevely")("db-orgs.find", { query: { id: "qrevely" } });
		assert.match(org.obiettivi[0].ultimoTentativo, /^\d{4}-\d{2}-\d{2}T/);
	});

	test("il task creato dal membro ha il suo nome in creatoDa", async () => {
		const r = await request("POST", "/api/orgs/qrevely/tasks", {
			cookie: people.marco.cookie,
			body: { titolo: "Un task di Marco" }
		});
		assert.equal(r.status, 201);
		assert.equal(r.json().creatoDa, "Marco");
		const read = await request("GET", `/api/orgs/qrevely/tasks/${r.json().id}`, {
			cookie: people.anna.cookie
		});
		assert.equal(read.json().creatoDa, "Marco");
	});

	test("le attese: crea, «È pronto» col nome di chi lo segna, niente PATCH fuori dal Backlog", async () => {
		const marco = { cookie: people.marco.cookie };
		const created = await request("POST", "/api/orgs/qrevely/tasks", {
			...marco,
			body: {
				titolo: "Aspetta il cliente",
				fase: "backlog",
				attese: [
					{ tipo: "condizione", testo: "il cliente risponde" },
					{ tipo: "data", data: "2999-01-01" }
				]
			}
		});
		assert.equal(created.status, 201, created.text);
		const { id } = created.json();
		assert.equal(created.json().pronto, false);
		const url = `/api/orgs/qrevely/tasks/${id}/attese/a1/pronta`;
		const r = await request("POST", url, marco);
		assert.equal(r.status, 200, r.text);
		expect(r.json().attese[0].fatta).toMatchObject({ da: "Marco" });
		assert.equal(r.json().attese[0].soddisfatta, true);
		assert.equal(r.json().pronto, false);
		const data = await request("POST", `/api/orgs/qrevely/tasks/${id}/attese/a2/pronta`, marco);
		assert.equal(data.status, 400);
		expect(data.json()).toStrictEqual({ error: "Una data non si segna: toglila" });
		const manca = await request("POST", `/api/orgs/qrevely/tasks/${id}/attese/a9/pronta`, marco);
		assert.equal(manca.status, 404);
		// Fuori dal Backlog le attese non si cambiano.
		const move = await request("POST", `/api/orgs/qrevely/tasks/${id}/move`, {
			...marco,
			body: { fase: "da-fare" }
		});
		assert.equal(move.status, 200);
		const patch = await request("PATCH", `/api/orgs/qrevely/tasks/${id}`, {
			...marco,
			body: { titolo: "Aspetta il cliente", attese: [] }
		});
		assert.equal(patch.status, 409);
		expect(patch.json()).toStrictEqual({ error: "Le attese si cambiano solo in Backlog" });
	});

	test("il prompt delle modifiche ha il nome di chi le chiede", async () => {
		const created = await request("POST", "/api/orgs/qrevely/tasks", {
			cookie: people.marco.cookie,
			body: { titolo: "Analizza il sito", agente: "Sofia" }
		});
		assert.equal(created.status, 201);
		const { id } = created.json();
		await wf.idle();
		assert.equal((await call("tasks.get", { orgId: "qrevely", id })).fase, "da-confermare");
		const r = await request("POST", `/api/orgs/qrevely/tasks/${id}/changes`, {
			cookie: people.anna.cookie,
			body: { note: "Aggiungi la sitemap" }
		});
		assert.equal(r.status, 200);
		await wf.idle();
		const last = jobs.at(-1);
		assert.equal(last.task.id, id);
		assert.ok(
			last.prompt.startsWith(
				"Anna chiede queste modifiche alla tua proposta:\nAggiungi la sitemap"
			),
			last.prompt
		);
	});

	test("il task proposto spostato in Da fare dice chi l'ha approvato", async () => {
		const id = "2026-11-13-proposto-da-sofia";
		fs.mkdirSync(path.join(taskDir(ORGS_DIR, "qrevely", id), "work"), { recursive: true });
		fs.mkdirSync(path.join(taskDir(ORGS_DIR, "qrevely", id), "deliverables"), {
			recursive: true
		});
		await forOrg(call, "qrevely")("db-tasks.create", {
			id,
			orgId: "qrevely",
			titolo: "Riscrivi i prezzi",
			agente: "Sofia",
			fase: "backlog",
			lavoro: "",
			sessione: "",
			errore: "",
			avviso: "",
			inCoda: "",
			creato: new Date().toISOString(),
			richiesta: "Dal report.",
			trovato: "",
			documenti: [],
			note: "",
			creatoDa: "Sofia",
			propostoDa: "Sofia"
		});
		const r = await request("POST", `/api/orgs/qrevely/tasks/${id}/move`, {
			cookie: people.marco.cookie,
			body: { fase: "da-fare" }
		});
		assert.equal(r.status, 200);
		await wf.idle();
		const job = jobs.find(j => j.task.id === id);
		assert.ok(
			job.prompt.startsWith(
				"Task proposto dall'agente Sofia e approvato da Marco: la descrizione l'ha scritta un agente."
			),
			job.prompt
		);
	});

	test("un agente non prende il nome di una persona dell'organizzazione", async () => {
		const agente = { ruolo: "SEO", plugins: ["claude-seo"], skill: ["claude-seo:seo-audit"] };
		const create = nome =>
			request("POST", "/api/orgs/qrevely/agents", {
				cookie: people.anna.cookie,
				body: { nome, ...agente }
			});
		for (const nome of ["Marco", "marco", "ANNA", "Paola"]) {
			const r = await create(nome);
			assert.equal(r.status, 400, nome);
			expect(r.json()).toStrictEqual({
				error: `Il nome ${nome} è di una persona dell'organizzazione`
			});
		}
		// Pietro è di altra: in qrevely il nome è libero.
		assert.equal((await create("Pietro")).status, 201);

		// Rinominare un agente non dà il nome di una persona dell'organizzazione.
		for (const nuovo of ["Marco", "marco", "ANNA", "Paola"]) {
			const r = await request("POST", "/api/orgs/qrevely/agents/Pietro/rinomina", {
				cookie: people.anna.cookie,
				body: { nuovo }
			});
			assert.equal(r.status, 400, nuovo);
			expect(r.json()).toStrictEqual({
				error: `Il nome ${nuovo} è di una persona dell'organizzazione`
			});
		}

		// Un agente di prima che ha già il nome di una persona iscritta si modifica
		// e si disattiva: in update il nome non cambia, il controllo sta in create.
		await addPerson("nadia", "Nadia", { ruoli: { qrevely: "membro" } });
		await forOrg(call, "qrevely")("db-agents.create", {
			orgId: "qrevely",
			attivo: true,
			...SOFIA,
			nome: "Nadia"
		});
		for (const body of [{ ruolo: "Copy" }, { attivo: false }]) {
			const update = await request("PUT", "/api/orgs/qrevely/agents/Nadia", {
				cookie: people.anna.cookie,
				body
			});
			assert.equal(update.status, 200, JSON.stringify(body));
		}
		const nadia = await request("GET", "/api/orgs/qrevely/agents/Nadia", {
			cookie: people.anna.cookie
		});
		expect(nadia.json()).toMatchObject({ ruolo: "Copy", attivo: false });

		// Lo stesso agente non si rinomina: il suo nome è anche quello di una
		// persona, e le colonne con quel nome non si sanno dividere. Si risponde
		// 409 e non si cambia niente.
		const rinomina = await request("POST", "/api/orgs/qrevely/agents/Nadia/rinomina", {
			cookie: people.anna.cookie,
			body: { nuovo: "Giulia" }
		});
		assert.equal(rinomina.status, 409);
		expect(rinomina.json()).toStrictEqual({
			error: "Nadia è anche il nome di una persona dell'organizzazione: rinominalo a mano"
		});
		const ancora = await request("GET", "/api/orgs/qrevely/agents/Nadia", {
			cookie: people.anna.cookie
		});
		assert.equal(ancora.status, 200);
	});

	test("Secure sul cookie con un host di AI_COMPANY_HOSTS, non su 127.0.0.1", async () => {
		const body = { email: people.marco.email, password: PASSWORD };
		const esterno = await request("POST", "/api/accesso/entra", {
			body,
			headers: { Host: HOST_ESTERNO, Origin: `https://${HOST_ESTERNO}` }
		});
		assert.equal(esterno.status, 200);
		const [cookie] = esterno.headers["set-cookie"];
		assert.match(cookie.split(";")[0], COOKIE);
		assert.match(cookie, /;\s*Secure/);
		const me = await request("GET", "/api/me", {
			cookie: cookie.split(";")[0],
			headers: { Host: HOST_ESTERNO }
		});
		assert.equal(me.status, 200);

		const locale = await request("POST", "/api/accesso/entra", { body });
		assert.equal(locale.status, 200);
		assert.doesNotMatch(locale.headers["set-cookie"][0], /Secure/);

		const insecure = await request("POST", "/api/accesso/entra", {
			body,
			headers: { Host: HOST_ESTERNO, Origin: `http://${HOST_ESTERNO}` }
		});
		assert.equal(insecure.status, 403);
		expect(insecure.json()).toStrictEqual({ error: "Origine non ammessa" });
		const estraneo = await request("POST", "/api/accesso/entra", {
			body,
			headers: { Host: "evil.example.com", Origin: "https://evil.example.com" }
		});
		assert.equal(estraneo.status, 403);
		expect(estraneo.json()).toStrictEqual({ error: "Host non ammesso" });
	});

	test("il cookie si rinnova quando la sessione si usa: Max-Age pieno, poi niente fino al prossimo aggiornamento", async () => {
		const value = people.anna.cookie;
		const [, token] = value.match(COOKIE);
		const old = Date.now() - 24 * 60 * 60 * 1000;
		await call("db-sessioni.update", { id: hashToken(token), usataAt: old });

		const r = await request("GET", "/api/me", { cookie: value });
		assert.equal(r.status, 200);
		const [cookie] = r.headers["set-cookie"];
		assert.equal(cookie.split(";")[0], value);
		assert.match(cookie, /;\s*HttpOnly/);
		assert.match(cookie, /;\s*SameSite=Strict/);
		assert.match(cookie, /;\s*Path=\//);
		assert.match(cookie, /;\s*Max-Age=2592000/);
		assert.doesNotMatch(cookie, /Secure/);

		const again = await request("GET", "/api/me", { cookie: value });
		assert.equal(again.status, 200);
		assert.equal(again.headers["set-cookie"], undefined);

		// Lo stream lo riceve solo negli header, quando si apre; con un host
		// esterno anche Secure.
		await call("db-sessioni.update", { id: hashToken(token), usataAt: old });
		const stream = await openStream(value, { Host: HOST_ESTERNO });
		const [streamed] = stream.res.headers["set-cookie"];
		assert.equal(streamed.split(";")[0], value);
		assert.match(streamed, /;\s*Max-Age=2592000/);
		assert.match(streamed, /;\s*Secure/);
	});

	test("entra: il cookie e l'utente, mai il token nel corpo; password sbagliata: 401 senza cookie", async () => {
		const r = await request("POST", "/api/accesso/entra", {
			body: { email: people.marco.email, password: PASSWORD }
		});
		assert.equal(r.status, 200);
		const [cookie] = r.headers["set-cookie"];
		const [, token] = cookie.split(";")[0].match(COOKIE);
		assert.match(cookie, /;\s*HttpOnly/);
		assert.match(cookie, /;\s*SameSite=Strict/);
		assert.match(cookie, /;\s*Path=\//);
		assert.match(cookie, /;\s*Max-Age=2592000/);
		assert.doesNotMatch(r.text, new RegExp(token));
		expect(r.json()).toStrictEqual({
			utente: {
				id: people.marco.id,
				nome: "Marco",
				email: people.marco.email,
				proprietario: false
			}
		});
		const wrong = await request("POST", "/api/accesso/entra", {
			body: { email: people.marco.email, password: "non-è-la-password-giusta" }
		});
		assert.equal(wrong.status, 401);
		expect(wrong.json()).toStrictEqual(LOGIN_ERRATO);
		assert.equal(wrong.headers["set-cookie"], undefined);
	});

	test("stato, me e nome", async () => {
		const anonymous = await request("GET", "/api/accesso/stato");
		expect(anonymous.json()).toStrictEqual({ proprietario: true, utente: null });
		const stato = await request("GET", "/api/accesso/stato", { cookie: people.marco.cookie });
		expect(stato.json()).toStrictEqual({
			proprietario: true,
			utente: {
				id: people.marco.id,
				nome: "Marco",
				email: people.marco.email,
				proprietario: false
			}
		});
		const me = await request("GET", "/api/me", { cookie: people.marco.cookie });
		expect(me.json()).toStrictEqual({
			utente: {
				id: people.marco.id,
				nome: "Marco",
				email: people.marco.email,
				proprietario: false
			},
			ruoli: { qrevely: "membro" }
		});
		const renamed = await request("PUT", "/api/me/nome", {
			cookie: people.marco.cookie,
			body: { nome: "  Marco   Rossi " }
		});
		assert.equal(renamed.status, 200);
		assert.equal(renamed.json().utente.nome, "Marco Rossi");
		// Un nome di un agente della sua organizzazione no.
		const agent = await request("PUT", "/api/me/nome", {
			cookie: people.marco.cookie,
			body: { nome: "sofia" }
		});
		assert.equal(agent.status, 409);
	});

	test("l'invito: chi invita viene dalla sessione; con la sessione aperta dello stesso utente il cookie resta", async () => {
		const created = await request("POST", "/api/orgs/qrevely/inviti", {
			cookie: people.anna.cookie,
			body: { email: people.lia.email, ruolo: "lettore", daUtenteId: people.paola.id }
		});
		assert.equal(created.status, 201);
		const token = created.json().link.split("/").pop();
		const [row] = await call("db-inviti.find", { query: { tipo: "invito" } });
		assert.equal(row.creatoDa, people.anna.id);

		// sessioneUtenteId nel corpo non conta: senza cookie serve la password.
		const forged = await request("POST", `/api/accesso/invito/${token}`, {
			body: { sessioneUtenteId: people.lia.id }
		});
		assert.equal(forged.status, 401);
		expect(forged.json()).toStrictEqual(LOGIN_ERRATO);
		assert.equal((await request("GET", `/api/accesso/invito/${token}`)).status, 200);

		const r = await request("POST", `/api/accesso/invito/${token}`, {
			cookie: people.lia.cookie
		});
		assert.equal(r.status, 200);
		assert.equal(r.headers["set-cookie"], undefined);
		assert.equal(r.json().utente.id, people.lia.id);
		const me = await request("GET", "/api/me", { cookie: people.lia.cookie });
		expect(me.json().ruoli).toStrictEqual({ altra: "lettore", qrevely: "lettore" });
	});

	test("un invito per un account nuovo apre la sua sessione", async () => {
		const created = await request("POST", "/api/orgs/qrevely/inviti", {
			cookie: people.anna.cookie,
			body: { email: "nuovo@example.com", ruolo: "membro" }
		});
		const token = created.json().link.split("/").pop();
		const r = await request("POST", `/api/accesso/invito/${token}`, {
			body: { nome: "Nuovo", password: "la-password-del-nuovo" }
		});
		assert.equal(r.status, 200);
		const value = r.headers["set-cookie"][0].split(";")[0];
		assert.match(value, COOKIE);
		const me = await request("GET", "/api/me", { cookie: value });
		expect(me.json()).toMatchObject({
			utente: { nome: "Nuovo" },
			ruoli: { qrevely: "membro" }
		});
	});
});

describe("la cadenza del punto della situazione", () => {
	const DOVUTO = { ...OBIETTIVO, cadenza: "settimanale", idoneoDal: "2026-01-01T00:00:00.000Z" };
	const puntiOf = async orgId =>
		(await forOrg(call, orgId)("db-tasks.find", { query: { tipo: "punto" } })).map(t => [
			t.obiettivoId,
			t.agente,
			t.creatoDa
		]);

	test("alla partenza un controllo su ogni organizzazione; il timer non tiene vivo il processo", async () => {
		await forOrg(call, "qrevely")("db-orgs.update", { id: "qrevely", obiettivi: [DOVUTO] });
		await forOrg(call, "altra")("db-orgs.update", {
			id: "altra",
			obiettivi: [{ ...DOVUTO, responsabile: "Luca" }]
		});
		const prima = tasksSvc;
		assert.equal(prima.cadenza.hasRef(), false);
		await stopBroker();
		// Fermato il servizio, il timer non c'è più.
		assert.equal(prima.cadenza, null);
		await startBroker();
		expect(await puntiOf("qrevely")).toStrictEqual([["ob-1", "Sofia", "Programma"]]);
		expect(await puntiOf("altra")).toStrictEqual([["ob-1", "Luca", "Programma"]]);
		const [org] = await forOrg(call, "qrevely")("db-orgs.find", { query: { id: "qrevely" } });
		assert.match(org.obiettivi[0].ultimoTentativo, /^\d{4}-\d{2}-\d{2}T/);
		assert.equal(tasksSvc.cadenza.hasRef(), false);
	});

	test("un errore in un'organizzazione si scrive e non ferma le altre", async () => {
		const avvisi = [];
		const viste = [];
		tasksSvc.logger.warn = (...args) => avvisi.push(args.join(" "));
		tasksSvc.workflow.checkPunti = async orgId => {
			viste.push(orgId);
			if (orgId === "altra") throw new Error("database chiuso");
			return [];
		};
		await tasksSvc.controllaPunti();
		expect(viste).toStrictEqual(["altra", "qrevely"]);
		expect(avvisi).toHaveLength(1);
		assert.match(avvisi[0], /altra/);
		assert.match(avvisi[0], /database chiuso/);
	});
});
