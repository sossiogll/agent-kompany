"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg, seedUser } = require("../helpers/seed");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-manage-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const AgentsService = require("../../services/agents.service");
const OrgsService = require("../../services/orgs.service");
const { ORGS_DIR } = require("../../lib/paths");
const { taskDir } = require("../../lib/store");

const ORG = "qrevely";
const GOOD_DOC =
	"## Cosa fare\n\nx\n\n## Dove\n\nx\n\n## Perché\n\nx\n\n## Come verificarlo\n\nx\n";

let base;
let repo;
let root;
let home;
let pluginsFile;
let broker;
let api;
let port;
let wf;
let pending;
// Le organizzazioni che la ripresa ha liberato nel runner.
let released;
// Le organizzazioni fermate dal runner, e se in quel momento la loro cartella c'era.
let stops;
// Vero: la ripresa nel runner fallisce (releaseOrg).
let releaseFails;
let events;
let taskEvents;
// Il cookie del proprietario, amministratore di ogni organizzazione.
let cookie;

function write(file, text = "x") {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

function execute(job) {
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
}

// Al posto del runner vero: ogni giro resta appeso finché il test non lo
// sblocca, o finché la pausa della sua organizzazione non lo ferma.
const runner = {
	name: "runner",
	actions: {
		execute: ctx =>
			new Promise(resolve => {
				const go = () => resolve(execute(ctx.params));
				go.orgId = ctx.params.org.id;
				go.taskId = ctx.params.task.id;
				go.stop = () =>
					resolve({ ok: false, error: "Fermato: l'azienda era in pausa", costUsd: null });
				pending.push(go);
			}),
		stopOrg(ctx) {
			const { orgId } = ctx.params;
			stops.push([orgId, fs.existsSync(path.join(ORGS_DIR, orgId))]);
			for (const go of pending.filter(g => g.orgId === ctx.params.orgId)) {
				pending.splice(pending.indexOf(go), 1);
				go.stop();
			}
		},
		releaseOrg(ctx) {
			if (releaseFails) throw new Error("Runner non raggiungibile");
			released.push(ctx.params.orgId);
		}
	}
};

// Chi ascolta gli annunci, come la bacheca attraverso lo stream.
const listener = {
	name: "ascolto",
	events: {
		"ai.org.changed"(ctx) {
			events.push(["org", ctx.params]);
		},
		"ai.agent.changed"(ctx) {
			events.push(["agent", ctx.params]);
		},
		// A parte: i test di prima contano gli annunci di organizzazioni e agenti.
		"ai.task.changed"(ctx) {
			taskEvents.push(ctx.params);
		}
	}
};

const call = (action, params, opts) => broker.call(action, params, opts);

function request(method, url, body, as = cookie) {
	const payload = body === undefined ? "" : JSON.stringify(body);
	const headers = {
		Host: `127.0.0.1:${port}`,
		Cookie: as,
		// Con la lunghezza: Node non manda a pezzi il corpo di un DELETE.
		"Content-Length": Buffer.byteLength(payload),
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
		req.end(payload);
	});
}

async function waitFor(check, ms = 3000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("Attesa scaduta");
		await new Promise(resolve => setTimeout(resolve, 10));
	}
}

async function release() {
	await waitFor(() => pending.length > 0);
	pending.shift()();
	await wf.idle();
}

// Cartelle e credenziali si danno agli agenti: l'organizzazione ha i domini.
const ALTRA = {
	name: "Altra",
	read: [],
	domains: ["altra.it"],
	credentials: []
};
const agentsUrl = `/api/orgs/${ORG}/agents`;
const tasksUrl = `/api/orgs/${ORG}/tasks`;

// Repo git con ai-company dentro, home finta con una credenziale e due plugin.
beforeAll(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-manage-")));
	repo = path.join(base, "repo");
	fs.mkdirSync(repo);
	execFileSync("git", ["init", "-q"], { cwd: repo });
	write(path.join(repo, "website", "index.php"));
	write(path.join(repo, "docs", "a.md"));
	home = path.join(base, "home");
	write(path.join(home, ".config", "claude-seo", "key.json"), "{}");
	write(path.join(home, ".ssh", "id_ed25519"));
	const pluginDir = path.join(base, "plugins", "claude-seo");
	write(path.join(pluginDir, "skills", "seo-audit", "SKILL.md"));
	write(path.join(pluginDir, "skills", "seo-geo", "SKILL.md"));
	const fintoDir = path.join(base, "plugins", "plugin-finto");
	write(path.join(fintoDir, "skills", "bozze", "SKILL.md"));
	pluginsFile = path.join(home, ".claude", "plugins", "installed_plugins.json");
	write(
		pluginsFile,
		JSON.stringify({
			plugins: {
				"claude-seo@mercato": [{ installPath: pluginDir }],
				"plugin-finto@mercato": [{ installPath: fintoDir }]
			}
		})
	);
});

afterAll(() => {
	data.restore();
	fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(async () => {
	root = path.join(repo, "ai-company");
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(path.join(root, "app"), { recursive: true });
	pending = [];
	released = [];
	stops = [];
	releaseFails = false;
	events = [];
	taskEvents = [];
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	api = broker.createService({
		...ApiService,
		// Qui documenti non c'è: l'api aspetta gli altri.
		dependencies: ["tasks", "orgs", "agents", "accesso"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, sourceRoot: root }
	});
	const where = { home, pluginsFile };
	broker.createService({
		...AgentsService,
		settings: { ...AgentsService.settings, ...where }
	});
	broker.createService({
		...OrgsService,
		// ai-company sta nel repo finto: i suoi agenti non la leggono.
		settings: { ...OrgsService.settings, ...where, repoRoot: repo, aiDir: root }
	});
	broker.createService(runner);
	broker.createService(listener);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	// La colonna vecchia del plugin c'è ancora, come nel database di oggi.
	await seedOrg(call, { read: ["website"], domains: ["qrevely.com"], plugin: "claude-seo" });
	cookie = await ownerCookie(call);
});

afterEach(async () => {
	pending.splice(0).forEach(resolve => resolve());
	await wf.idle();
	await broker.stop();
	data.reset();
});

describe("organizzazioni", () => {
	test("crea Altra: 201 con id altra, compare fra le organizzazioni", async () => {
		const r = await request("POST", "/api/orgs", ALTRA);
		assert.equal(r.status, 201);
		expect(r.json()).toStrictEqual({ id: "altra", ...ALTRA });
		expect((await request("GET", "/api/orgs")).json()).toStrictEqual([
			{ id: "altra", name: "Altra" },
			{ id: "qrevely", name: "QRevely" }
		]);
		expect((await request("GET", "/api/orgs/altra")).json()).toStrictEqual({
			id: "altra",
			...ALTRA
		});
		// La sua cartella, con il suo database, nella cartella dati.
		assert.ok(fs.statSync(path.join(ORGS_DIR, "altra", "tasks")).isDirectory());
		assert.ok(fs.existsSync(path.join(ORGS_DIR, "altra", "org.sqlite")));
		expect(events).toContainEqual(["org", { id: "altra" }]);
	});

	// Un'eliminazione in cui togliOrg non è riuscito lascia iscrizioni e inviti
	// senza organizzazione: una nuova con lo stesso id non li eredita.
	test("crea Altra: iscrizioni e inviti rimasti di un'Altra eliminata se ne vanno prima", async () => {
		const marta = await seedUser(call, { nome: "Marta", email: "marta@example.com" });
		await call("db-iscrizioni.create", {
			orgId: "altra",
			utenteId: marta.id,
			ruolo: "amministratore",
			createdAt: Date.now()
		});
		await call("db-inviti.create", {
			id: "c".repeat(64),
			tipo: "invito",
			orgId: "altra",
			email: "vecchio@example.com",
			ruolo: "amministratore",
			createdAt: Date.now(),
			scade: Date.now() + 60000
		});
		await call("db-iscrizioni.create", {
			orgId: ORG,
			utenteId: marta.id,
			ruolo: "lettore",
			createdAt: Date.now()
		});
		assert.equal((await request("POST", "/api/orgs", ALTRA)).status, 201);
		expect(await call("db-iscrizioni.find", { query: { orgId: "altra" } })).toStrictEqual([]);
		expect(await call("db-inviti.find", { query: { orgId: "altra" } })).toStrictEqual([]);
		// Quelle delle altre organizzazioni restano.
		assert.equal((await call("db-iscrizioni.find", { query: { orgId: ORG } })).length, 1);
	});

	test("rifare Altra: 409", async () => {
		assert.equal((await request("POST", "/api/orgs", ALTRA)).status, 201);
		const r = await request("POST", "/api/orgs", { ...ALTRA, name: "altra!" });
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({ error: "Esiste già un'organizzazione con questo nome" });
	});

	test("una cartella delle organizzazioni con lo stesso nome: 409", async () => {
		fs.mkdirSync(path.join(ORGS_DIR, "vecchia"));
		const r = await request("POST", "/api/orgs", { ...ALTRA, name: "Vecchia" });
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({ error: "Esiste già un'organizzazione con questo nome" });
	});

	test.each(["App", "web", "Data", "???"])("nome riservato %p: 409", async name => {
		const r = await request("POST", "/api/orgs", { ...ALTRA, name });
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({ error: "Nome non ammesso" });
	});

	test("permessi non validi alla creazione: 400 con tutti gli errori", async () => {
		const r = await request("POST", "/api/orgs", {
			...ALTRA,
			read: ["website"],
			domains: ["*"]
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({
			error: "Le cartelle ora si danno a ogni agente, negli accessi del suo modulo\nDominio non valido: *"
		});
		assert.equal((await request("GET", "/api/orgs/altra")).status, 404);
		assert.ok(!fs.existsSync(path.join(ORGS_DIR, "altra")));
	});

	test("PUT con una credenziale: 400 e organizzazione invariata", async () => {
		const before = (await request("GET", `/api/orgs/${ORG}`)).json();
		const r = await request("PUT", `/api/orgs/${ORG}`, {
			...before,
			read: [],
			credentials: ["~/.ssh/id_ed25519"]
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({
			error: "Le credenziali ora si danno a ogni agente, negli accessi del suo modulo"
		});
		expect((await request("GET", `/api/orgs/${ORG}`)).json()).toStrictEqual(before);
		expect(events).toStrictEqual([]);
	});

	test("PUT valido: cambiano nome e permessi, l'id resta", async () => {
		const r = await request("PUT", `/api/orgs/${ORG}`, {
			id: "altro-id",
			name: "QRevely srl",
			read: [],
			domains: ["qrevely.com", "WWW.qrevely.com"],
			credentials: []
		});
		assert.equal(r.status, 200);
		const expected = {
			id: ORG,
			name: "QRevely srl",
			read: [],
			domains: ["qrevely.com", "www.qrevely.com"],
			credentials: []
		};
		expect(r.json()).toStrictEqual(expected);
		expect((await request("GET", `/api/orgs/${ORG}`)).json()).toStrictEqual(expected);
		// Anche l'elenco delle organizzazioni ha il nome nuovo.
		expect((await request("GET", "/api/orgs")).json()).toStrictEqual([
			{ id: ORG, name: "QRevely srl" }
		]);
		assert.equal((await request("GET", "/api/orgs/altro-id")).status, 404);
		expect(events).toContainEqual(["org", { id: ORG }]);
	});

	// Nome e permessi in una scrittura sola dell'organizzazione, poi l'elenco:
	// il nome non resta a metà fra le due se una fallisce.
	test("PUT: una sola scrittura dell'organizzazione con nome e permessi, poi l'elenco", async () => {
		const spy = jest.spyOn(broker, "call");
		try {
			const r = await request("PUT", `/api/orgs/${ORG}`, {
				name: "QRevely srl",
				read: [],
				domains: ["qrevely.com"],
				credentials: []
			});
			assert.equal(r.status, 200);
			const writes = spy.mock.calls
				.filter(([action]) => /^db-(orgs|organizzazioni)\.update$/.test(action))
				.map(([action, params]) => [action, params]);
			expect(writes).toStrictEqual([
				[
					"db-orgs.update",
					{
						id: ORG,
						name: "QRevely srl",
						read: [],
						domains: ["qrevely.com"],
						credentials: []
					}
				],
				["db-organizzazioni.update", { id: ORG, name: "QRevely srl" }]
			]);
		} finally {
			spy.mockRestore();
		}
	});

	// Il plugin è dell'agente: un campo plugin si ignora, senza errore, e la
	// colonna vecchia resta com'è.
	test("PUT con un plugin: ignorato, assente da GET e dal diff", async () => {
		const r = await request("PUT", `/api/orgs/${ORG}`, {
			name: "QRevely",
			read: [],
			domains: ["qrevely.com"],
			credentials: [],
			plugin: "non-installato"
		});
		assert.equal(r.status, 200);
		const expected = {
			id: ORG,
			name: "QRevely",
			read: [],
			domains: ["qrevely.com"],
			credentials: []
		};
		expect(r.json()).toStrictEqual(expected);
		expect((await request("GET", `/api/orgs/${ORG}`)).json()).toStrictEqual(expected);
		const [row] = await forOrg(call, ORG)("db-orgs.find", { query: { id: ORG } });
		assert.equal(row.plugin, "claude-seo");
		const diff = await request("POST", `/api/orgs/${ORG}/permissions/diff`, {
			...expected,
			plugin: "altro"
		});
		expect(diff.json()).toStrictEqual({
			aggiunti: { read: [], domains: [], credentials: [] },
			tolti: { read: [], domains: [], credentials: [] },
			errors: []
		});
		const created = await request("POST", "/api/orgs", { ...ALTRA, plugin: "altro" });
		assert.equal(created.status, 201);
		expect(created.json()).toStrictEqual({ id: "altra", ...ALTRA });
	});

	test("diff: il dominio aggiunto, senza salvare", async () => {
		const r = await request("POST", `/api/orgs/${ORG}/permissions/diff`, {
			read: [],
			domains: ["qrevely.com", "altra.it", "*"],
			credentials: []
		});
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({
			aggiunti: { read: [], domains: ["altra.it"], credentials: [] },
			tolti: { read: ["website"], domains: [], credentials: [] },
			errors: ["Dominio non valido: *"]
		});
		assert.deepEqual((await request("GET", `/api/orgs/${ORG}`)).json().domains, [
			"qrevely.com"
		]);
	});

	test("organizzazione inesistente: 404", async () => {
		assert.equal((await request("GET", "/api/orgs/nessuna")).status, 404);
		assert.equal((await request("PUT", "/api/orgs/nessuna", ALTRA)).status, 404);
		const diff = await request("POST", "/api/orgs/nessuna/permissions/diff", ALTRA);
		assert.equal(diff.status, 404);
	});

	test("i plugin installati con le loro skill", async () => {
		const r = await request("GET", "/api/plugins");
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual([
			{ id: "claude-seo", skills: ["seo-audit", "seo-geo"] },
			{ id: "plugin-finto", skills: ["bozze"] }
		]);
	});

	test("le scritture vogliono l'origine locale", async () => {
		const r = await new Promise((resolve, reject) => {
			const req = http.request(
				{
					host: "127.0.0.1",
					port,
					method: "POST",
					path: "/api/orgs",
					headers: {
						Host: `127.0.0.1:${port}`,
						Origin: "https://evil.example",
						"Content-Type": "application/json"
					}
				},
				res => {
					res.resume();
					res.on("end", () => resolve(res.statusCode));
				}
			);
			req.on("error", reject);
			req.end(JSON.stringify(ALTRA));
		});
		assert.equal(r, 403);
		assert.equal((await request("GET", "/api/orgs/altra")).status, 404);
	});
});

describe("agenti", () => {
	const MARCO = {
		nome: "Marco",
		ruolo: "Contenuti",
		istruzioni: "Sei Marco.",
		plugins: ["claude-seo"],
		skill: ["claude-seo:seo-geo"],
		attivo: true
	};

	test("crea Marco con una skill valida: 201, compare fra gli agenti", async () => {
		const r = await request("POST", agentsUrl, MARCO);
		assert.equal(r.status, 201);
		const marco = {
			nome: "Marco",
			ruolo: "Contenuti",
			plugins: ["claude-seo"],
			skill: ["claude-seo:seo-geo"],
			fornitore: "claude",
			modello: "",
			sviluppo: false,
			rispondeA: "",
			avviaDaSe: false,
			decide: false,
			sottoposti: [],
			permessi: {
				ricerca: false,
				letturaWeb: false,
				domini: [],
				browser: { attivo: false, siti: [] },
				cartelle: [],
				sitiLocali: [],
				credenziali: [],
				pubblicazioni: false
			},
			attivo: true,
			stato: "libero",
			lavoro: null,
			spesoMese: 0
		};
		expect(r.json()).toStrictEqual(marco);
		expect((await request("GET", agentsUrl)).json().map(a => a.nome)).toStrictEqual([
			"Marco",
			"Sofia"
		]);
		// Il dettaglio ha anche le istruzioni, per il modulo di modifica.
		expect((await request("GET", `${agentsUrl}/Marco`)).json()).toStrictEqual({
			...marco,
			istruzioni: "Sei Marco.",
			tasks: []
		});
		const [row] = await forOrg(call, ORG)("db-agents.find", {
			query: { orgId: ORG, nome: "Marco" }
		});
		assert.equal(row.istruzioni, "Sei Marco.");
		expect(events).toContainEqual(["agent", { orgId: ORG, nome: "Marco" }]);
	});

	test("una skill che il plugin non ha: 400", async () => {
		const r = await request("POST", agentsUrl, {
			...MARCO,
			skill: ["claude-seo:seo-geo", "claude-seo:inventata"]
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Skill non disponibile: claude-seo:inventata" });
		assert.equal((await request("GET", `${agentsUrl}/Marco`)).status, 404);
	});

	test.each([
		["senza il nome del plugin", "seo-geo"],
		["di un plugin non scelto", "plugin-finto:bozze"],
		["presa da un altro plugin", "plugin-finto:seo-geo"]
	])("una skill %s: 400", async (_, name) => {
		const r = await request("POST", agentsUrl, { ...MARCO, skill: [name] });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: `Skill non disponibile: ${name}` });
	});

	test("un plugin non installato: 400", async () => {
		const r = await request("POST", agentsUrl, {
			...MARCO,
			plugins: ["claude-seo", "inventato"]
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Plugin non installato: inventato" });
		assert.equal((await request("GET", `${agentsUrl}/Marco`)).status, 404);
	});

	test.each([[[]], [undefined]])("nessun plugin (%p): 400", async plugins => {
		const r = await request("POST", agentsUrl, { ...MARCO, plugins, skill: [] });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Scegli almeno un plugin" });
	});

	test("due plugin con le loro skill; in modifica non si tolgono tutti", async () => {
		const r = await request("POST", agentsUrl, {
			...MARCO,
			plugins: ["claude-seo", "plugin-finto"],
			skill: ["claude-seo:seo-geo", "plugin-finto:bozze"]
		});
		assert.equal(r.status, 201);
		expect(r.json().plugins).toStrictEqual(["claude-seo", "plugin-finto"]);
		expect(r.json().skill).toStrictEqual(["claude-seo:seo-geo", "plugin-finto:bozze"]);
		const none = await request("PUT", `${agentsUrl}/Marco`, { plugins: [] });
		assert.equal(none.status, 400);
		expect(none.json()).toStrictEqual({ error: "Scegli almeno un plugin" });
		// Togliere un plugin senza togliere le sue skill non passa.
		const left = await request("PUT", `${agentsUrl}/Marco`, { plugins: ["claude-seo"] });
		assert.equal(left.status, 400);
		expect(left.json()).toStrictEqual({ error: "Skill non disponibile: plugin-finto:bozze" });
		// Solo attivo: plugin e skill restano come sono.
		const off = await request("PUT", `${agentsUrl}/Marco`, { attivo: false });
		assert.equal(off.status, 200);
		expect(off.json().plugins).toStrictEqual(["claude-seo", "plugin-finto"]);
	});

	test("nome doppio senza badare alle maiuscole: 409", async () => {
		assert.equal((await request("POST", agentsUrl, MARCO)).status, 201);
		const r = await request("POST", agentsUrl, { ...MARCO, nome: "marco" });
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({ error: "Esiste già un agente con questo nome" });
	});

	// Un agente chiamato come chi dirige l'azienda farebbe sembrare sue le
	// proprie proposte.
	test.each(["Alessandro", "alessandro", "ALESSANDRO"])(
		"nome di agente riservato %p: 400",
		async nome => {
			const r = await request("POST", agentsUrl, { ...MARCO, nome });
			assert.equal(r.status, 400);
			expect(r.json()).toStrictEqual({ error: "Il nome Alessandro è riservato" });
			assert.equal((await request("GET", `${agentsUrl}/${nome}`)).status, 404);
		}
	);

	// Anche i caratteri invisibili: «Marco» con uno zero-width è un altro nome
	// che si legge uguale.
	test.each(["", "Marco Rossi", "@marco", "x".repeat(41), "../x", "Marco\u200b", "\u202eocraM"])(
		"nome non valido %p: 400",
		async nome => {
			const r = await request("POST", agentsUrl, { ...MARCO, nome });
			assert.equal(r.status, 400);
		}
	);

	test("il modello: si sceglie, si cambia, si toglie; uno sconosciuto è 400", async () => {
		const created = await request("POST", agentsUrl, {
			...MARCO,
			modello: "claude-sonnet-5-5"
		});
		assert.equal(created.status, 201);
		assert.equal(created.json().modello, "claude-sonnet-5-5");
		const changed = await request("PUT", `${agentsUrl}/Marco`, { modello: "claude-opus-5-5" });
		assert.equal(changed.json().modello, "claude-opus-5-5");
		// Un PUT senza modello lo lascia com'è.
		const kept = await request("PUT", `${agentsUrl}/Marco`, { ruolo: "Altro" });
		assert.equal(kept.json().modello, "claude-opus-5-5");
		const bad = await request("PUT", `${agentsUrl}/Marco`, { modello: "gpt-5" });
		assert.equal(bad.status, 400);
		expect(bad.json()).toStrictEqual({ error: "Modello non valido: gpt-5" });
		const cleared = await request("PUT", `${agentsUrl}/Marco`, { modello: "" });
		assert.equal(cleared.json().modello, "");
	});

	test("«Sviluppo sul sito»: spento di base, si accende, si spegne; un valore non booleano è 400", async () => {
		const plain = await request("POST", agentsUrl, MARCO);
		assert.equal(plain.json().sviluppo, false);
		const on = await request("PUT", `${agentsUrl}/Marco`, { sviluppo: true });
		assert.equal(on.status, 200);
		assert.equal(on.json().sviluppo, true);
		// Un PUT senza il campo lo lascia com'è.
		const kept = await request("PUT", `${agentsUrl}/Marco`, { ruolo: "Altro" });
		assert.equal(kept.json().sviluppo, true);
		const bad = await request("PUT", `${agentsUrl}/Marco`, { sviluppo: "si" });
		assert.equal(bad.status, 400);
		expect(bad.json()).toStrictEqual({ error: "Sviluppo non valido" });
		const off = await request("PUT", `${agentsUrl}/Marco`, { sviluppo: false });
		assert.equal(off.json().sviluppo, false);
	});

	test("un agente creato con sviluppo true lo ha acceso", async () => {
		const created = await request("POST", agentsUrl, { ...MARCO, sviluppo: true });
		assert.equal(created.status, 201);
		assert.equal(created.json().sviluppo, true);
		const bad = await request("POST", agentsUrl, { ...MARCO, nome: "Luca", sviluppo: "si" });
		assert.equal(bad.status, 400);
		expect(bad.json()).toStrictEqual({ error: "Sviluppo non valido" });
	});

	describe("permessi", () => {
		const SPENTI = {
			ricerca: false,
			letturaWeb: false,
			domini: [],
			browser: { attivo: false, siti: [] },
			cartelle: [],
			sitiLocali: [],
			credenziali: [],
			pubblicazioni: false
		};

		test("un agente nuovo senza permessi li ha tutti spenti; uno di prima ha la ricerca", async () => {
			const created = await request("POST", agentsUrl, MARCO);
			expect(created.json().permessi).toStrictEqual(SPENTI);
			const [row] = await forOrg(call, ORG)("db-agents.find", {
				query: { orgId: ORG, nome: "Marco" }
			});
			expect(row.permessi).toStrictEqual(SPENTI);
			// Sofia viene dal database di prima, senza il campo.
			expect((await request("GET", `${agentsUrl}/Sofia`)).json().permessi).toStrictEqual({
				...SPENTI,
				ricerca: true,
				letturaWeb: true
			});
		});

		test("si scelgono alla creazione e si cambiano una voce alla volta", async () => {
			const permessi = {
				ricerca: true,
				letturaWeb: true,
				domini: ["API.example.com"],
				browser: { attivo: true, siti: ["qrevely.com"] },
				// Una delega da una bacheca vecchia si ignora.
				delega: ["sofia"]
			};
			const created = await request("POST", agentsUrl, { ...MARCO, permessi });
			assert.equal(created.status, 201);
			const saved = {
				ricerca: true,
				letturaWeb: true,
				domini: ["api.example.com"],
				browser: { attivo: true, siti: ["qrevely.com"] },
				cartelle: [],
				sitiLocali: [],
				credenziali: [],
				pubblicazioni: false
			};
			expect(created.json().permessi).toStrictEqual(saved);
			const changed = await request("PUT", `${agentsUrl}/Marco`, {
				permessi: { ricerca: false }
			});
			assert.equal(changed.status, 200);
			expect(changed.json().permessi).toStrictEqual({ ...saved, ricerca: false });
			// Un PUT senza permessi li lascia come sono.
			const kept = await request("PUT", `${agentsUrl}/Marco`, { ruolo: "Altro" });
			expect(kept.json().permessi).toStrictEqual({ ...saved, ricerca: false });
			// L'interruttore Pubblicazioni si accende da solo, gli altri restano.
			const acceso = await request("PUT", `${agentsUrl}/Marco`, {
				permessi: { pubblicazioni: true }
			});
			assert.equal(acceso.status, 200);
			expect(acceso.json().permessi).toStrictEqual({
				...saved,
				ricerca: false,
				pubblicazioni: true
			});
			const bad = await request("PUT", `${agentsUrl}/Marco`, {
				permessi: { pubblicazioni: "sì" }
			});
			assert.equal(bad.status, 400);
			expect(bad.json()).toStrictEqual({ error: "Pubblicazioni non valido" });
		});

		test("400 con tutti gli errori, e niente cambia", async () => {
			await request("POST", agentsUrl, MARCO);
			const bad = await request("PUT", `${agentsUrl}/Marco`, {
				permessi: {
					ricerca: "sì",
					domini: ["localhost", "ok.it"],
					browser: { attivo: true, siti: ["*.qrevely.com"] },
					delega: ["Marco", "Ignoto"]
				}
			});
			assert.equal(bad.status, 400);
			expect(bad.json().error.split("\n")).toStrictEqual([
				"Permesso di ricerca sul web non valido",
				"Dominio non valido: localhost",
				"Sito non valido: *.qrevely.com (i sottodomini sono già compresi)"
			]);
			expect((await request("GET", `${agentsUrl}/Marco`)).json().permessi).toStrictEqual(
				SPENTI
			);
			const notObject = await request("POST", agentsUrl, {
				...MARCO,
				nome: "Luca",
				permessi: "tutti"
			});
			assert.equal(notObject.status, 400);
			expect(notObject.json()).toStrictEqual({ error: "Permessi non validi" });
		});
	});

	test("un agente nuovo risponde a un altro già dalla creazione", async () => {
		const created = await request("POST", agentsUrl, {
			...MARCO,
			rispondeA: "sofia",
			avviaDaSe: true
		});
		assert.equal(created.status, 201);
		assert.equal(created.json().rispondeA, "Sofia");
		assert.equal(created.json().avviaDaSe, true);
		expect((await request("GET", `${agentsUrl}/Sofia`)).json().sottoposti).toStrictEqual([
			"Marco"
		]);
		const self = await request("POST", agentsUrl, {
			...MARCO,
			nome: "Luca",
			rispondeA: "Luca"
		});
		assert.equal(self.status, 400);
		expect(self.json()).toStrictEqual({ error: "Luca non può rispondere a sé stesso" });
		assert.equal(
			(await request("POST", agentsUrl, { ...MARCO, nome: "Dea", avviaDaSe: "si" })).status,
			400
		);
	});

	test("un agente tolto fa salire chi rispondeva a lui, e lo annuncia", async () => {
		await request("POST", agentsUrl, { ...MARCO, rispondeA: "Sofia" });
		await request("POST", agentsUrl, { ...MARCO, nome: "Luca", rispondeA: "Marco" });
		events.length = 0;
		assert.equal((await request("DELETE", `${agentsUrl}/Marco`)).status, 200);
		assert.equal((await request("GET", `${agentsUrl}/Luca`)).json().rispondeA, "Sofia");
		expect(events).toContainEqual(["agent", { orgId: ORG, nome: "Luca" }]);
	});

	test("i modelli fra cui scegliere", async () => {
		const r = await request("GET", "/api/models");
		assert.equal(r.status, 200);
		expect(r.json().map(m => m.id)).toStrictEqual([
			"claude-opus-5-5",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
			"claude-fable-5-1"
		]);
		assert.equal(r.json()[0].label, "Opus 5.5");
	});

	test("PUT cambia ruolo, istruzioni e skill, non il nome", async () => {
		await request("POST", agentsUrl, MARCO);
		const r = await request("PUT", `${agentsUrl}/Marco`, {
			nome: "Luca",
			ruolo: "Analisi",
			istruzioni: "Sei Marco, analista.",
			plugins: ["claude-seo"],
			skill: ["claude-seo:seo-audit"],
			attivo: true
		});
		assert.equal(r.status, 200);
		assert.equal(r.json().nome, "Marco");
		assert.equal(r.json().ruolo, "Analisi");
		expect(r.json().skill).toStrictEqual(["claude-seo:seo-audit"]);
		assert.equal((await request("GET", `${agentsUrl}/Luca`)).status, 404);
		const bad = await request("PUT", `${agentsUrl}/Marco`, { ...MARCO, skill: ["x"] });
		assert.equal(bad.status, 400);
		assert.equal((await request("PUT", `${agentsUrl}/Nessuno`, MARCO)).status, 404);
	});

	test("DELETE con un task in coda: 409; riattivato, il task in coda parte", async () => {
		await request("POST", agentsUrl, MARCO);
		const { id } = (
			await request("POST", tasksUrl, { titolo: "analizza", agente: "Marco" })
		).json();
		await release();
		assert.equal((await request("GET", `${tasksUrl}/${id}`)).json().fase, "da-confermare");

		const off = await request("PUT", `${agentsUrl}/Marco`, { ...MARCO, attivo: false });
		assert.equal(off.status, 200);
		assert.equal(off.json().stato, "disattivato");
		await request("POST", `${tasksUrl}/${id}/confirm`, { files: ["01-a.md"] });
		await wf.idle();
		assert.equal(pending.length, 0);

		const del = await request("DELETE", `${agentsUrl}/Marco`);
		assert.equal(del.status, 409);
		expect(del.json()).toStrictEqual({ error: "L'agente ha task in corso o in coda" });

		const on = await request("PUT", `${agentsUrl}/Marco`, { ...MARCO, attivo: true });
		assert.equal(on.status, 200);
		await release();
		const task = (await request("GET", `${tasksUrl}/${id}`)).json();
		assert.equal(task.fase, "fatto");
		assert.equal(task.attesa, "");
	});

	test("DELETE di un agente libero: sparisce", async () => {
		await request("POST", agentsUrl, MARCO);
		events.length = 0;
		const r = await request("DELETE", `${agentsUrl}/Marco`);
		assert.equal(r.status, 200);
		assert.equal((await request("GET", `${agentsUrl}/Marco`)).status, 404);
		expect(events).toStrictEqual([["agent", { orgId: ORG, nome: "Marco" }]]);
		assert.equal((await request("DELETE", `${agentsUrl}/Marco`)).status, 404);
	});

	test("DELETE con un task al lavoro: 409", async () => {
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
		await waitFor(() => pending.length > 0);
		const r = await request("DELETE", `${agentsUrl}/Sofia`);
		assert.equal(r.status, 409);
	});
});

describe("azienda: missione e obiettivi", () => {
	const aziendaUrl = `/api/orgs/${ORG}/azienda`;

	test("di base: niente missione né obiettivi, e non in pausa", async () => {
		const r = await request("GET", aziendaUrl);
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({
			missione: "",
			obiettivi: [],
			pausa: false
		});
		assert.equal((await request("GET", "/api/orgs/nessuna/azienda")).status, 404);
	});

	test("missione e obiettivi: si salvano, tornano uguali, gli id li dà il programma", async () => {
		const r = await request("PUT", aziendaUrl, {
			missione: "QR facili per tutti.",
			obiettivi: [{ titolo: "100 clienti", scadenza: "2026-12-31" }]
		});
		assert.equal(r.status, 200);
		const saved = {
			missione: "QR facili per tutti.",
			obiettivi: [
				{
					id: "ob-1",
					titolo: "100 clienti",
					descrizione: "",
					stato: "attivo",
					scadenza: "2026-12-31",
					destinatari: [],
					responsabile: "",
					traguardo: null,
					cadenza: "manuale",
					giorno: "lun",
					idoneoDal: "",
					ultimoTentativo: ""
				}
			],
			pausa: false
		};
		// La vista aggiunge ultima misura, punti, punto aperto, prossimo e avviso.
		const vista = {
			...saved,
			obiettivi: saved.obiettivi.map(o => ({
				...o,
				ultimo: null,
				punti: [],
				aperto: null,
				prossimo: "",
				avviso: ""
			}))
		};
		expect(r.json()).toStrictEqual(vista);
		expect((await request("GET", aziendaUrl)).json()).toStrictEqual(vista);
		expect(events).toStrictEqual([["org", { id: ORG }]]);
		// I permessi dell'organizzazione non cambiano, e GET dell'organizzazione resta com'era.
		expect(Object.keys((await request("GET", `/api/orgs/${ORG}`)).json()).sort()).toStrictEqual(
			["credentials", "domains", "id", "name", "read"]
		);

		const again = await request("PUT", aziendaUrl, {
			missione: "QR facili per tutti.",
			obiettivi: [{ ...saved.obiettivi[0], stato: "raggiunto" }, { titolo: "Sito veloce" }]
		});
		expect(again.json().obiettivi.map(o => [o.id, o.stato])).toStrictEqual([
			["ob-1", "raggiunto"],
			["ob-2", "attivo"]
		]);
	});

	test("oltre i limiti: 400 con i messaggi, nulla salvato, nessun annuncio", async () => {
		const r = await request("PUT", aziendaUrl, {
			missione: "x".repeat(4001),
			obiettivi: [{ titolo: "x".repeat(121) }]
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({
			error: "La missione è lunga al massimo 4000 caratteri\nObiettivo 1: il titolo è lungo al massimo 120 caratteri"
		});
		expect((await request("GET", aziendaUrl)).json().missione).toBe("");
		expect(events).toStrictEqual([]);
	});

	test("un obiettivo nuovo non riprende l'id di uno eliminato che ha punti o task", async () => {
		await request("PUT", aziendaUrl, {
			missione: "M",
			obiettivi: [{ titolo: "Uno" }, { titolo: "Due" }, { titolo: "Tre" }]
		});
		const db = forOrg(call, ORG);
		// ob-3 ha un punto; un task porta ob-5 (un obiettivo eliminato prima).
		await db("db-punti.create", {
			orgId: ORG,
			obiettivoId: "ob-3",
			at: "2026-11-09T07:00:00.000Z",
			agente: "Sofia",
			valore: 31,
			resoconto: "Il resoconto di prima",
			taskId: "",
			esito: "ok"
		});
		await db("db-tasks.create", {
			id: "2026-11-09-punto-vecchio",
			orgId: ORG,
			titolo: "Punto: vecchio",
			agente: "Sofia",
			fase: "fatto",
			tipo: "punto",
			obiettivoId: "ob-5"
		});
		// Prima si elimina ob-3, poi, con un altro salvataggio, se ne aggiunge uno.
		const tolto = await request("PUT", aziendaUrl, {
			missione: "M",
			obiettivi: [
				{ id: "ob-1", titolo: "Uno" },
				{ id: "ob-2", titolo: "Due" }
			]
		});
		assert.equal(tolto.status, 200);
		const r = await request("PUT", aziendaUrl, {
			missione: "M",
			obiettivi: [...tolto.json().obiettivi, { titolo: "Nuovo" }]
		});
		assert.equal(r.status, 200);
		const nuovo = r.json().obiettivi[2];
		expect(nuovo).toMatchObject({ id: "ob-6", titolo: "Nuovo", ultimo: null, punti: [] });
		expect(nuovo.aperto).toBeNull();
	});

	test("segnaTentativo scrive solo l'ultimo tentativo, anche con un salvataggio insieme", async () => {
		await request("PUT", aziendaUrl, {
			missione: "M",
			obiettivi: [{ titolo: "100 clienti" }, { titolo: "Sito veloce" }]
		});
		events.length = 0;
		const at = "2026-11-16T07:01:00.000Z";
		// Il salvataggio parte prima e legge gli obiettivi: il tentativo che
		// arriva mentre salva non si perde.
		await Promise.all([
			call("orgs.saveAzienda", {
				orgId: ORG,
				missione: "M",
				obiettivi: [
					{ id: "ob-1", titolo: "100 clienti nuovi" },
					{ id: "ob-2", titolo: "Sito veloce" }
				]
			}),
			call("orgs.segnaTentativo", { orgId: ORG, id: "ob-1", at })
		]);
		const { obiettivi } = (await request("GET", aziendaUrl)).json();
		expect(obiettivi.map(o => [o.titolo, o.ultimoTentativo])).toStrictEqual([
			["100 clienti nuovi", at],
			["Sito veloce", ""]
		]);
		expect(events).toContainEqual(["org", { id: ORG }]);
		await assert.rejects(call("orgs.segnaTentativo", { orgId: "nessuna", id: "ob-1", at }));
	});
});

describe("pausa dell'azienda", () => {
	const pausaUrl = `/api/orgs/${ORG}/pausa`;
	const FERMATO = "Fermato: l'azienda era in pausa";
	const statoDi = async nome =>
		(await request("GET", agentsUrl)).json().find(a => a.nome === nome).stato;

	test("Ferma: il giro in corso si ferma, l'agente è in pausa, la pausa è salvata", async () => {
		const { id } = (
			await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
		).json();
		await waitFor(() => pending.length > 0);
		assert.equal(await statoDi("Sofia"), "al-lavoro");
		events.length = 0;

		const r = await request("POST", pausaUrl, { pausa: true });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({ pausa: true });
		expect(events).toStrictEqual([["org", { id: ORG }]]);
		await wf.idle();
		const task = (await request("GET", `${tasksUrl}/${id}`)).json();
		assert.equal(task.errore, FERMATO);
		assert.equal((await request("GET", `/api/orgs/${ORG}/azienda`)).json().pausa, true);
		assert.equal(await statoDi("Sofia"), "in-pausa");
		const sofia = (await request("GET", `${agentsUrl}/Sofia`)).json();
		assert.equal(sofia.stato, "in-pausa");

		// Un agente disattivato resta «disattivato» anche in pausa.
		await forOrg(call, ORG)("db-agents.create", {
			orgId: ORG,
			nome: "Luca",
			ruolo: "Social",
			plugins: [],
			skill: [],
			istruzioni: "",
			attivo: false
		});
		assert.equal(await statoDi("Luca"), "disattivato");

		// In pausa un task nuovo aspetta, senza errore.
		const next = (
			await request("POST", tasksUrl, { titolo: "ancora", agente: "Sofia" })
		).json();
		await wf.idle();
		assert.equal(pending.length, 0);
		assert.equal(next.errore, "");

		// Riprendi e rilancia: il fermato riparte per primo, poi quello in coda.
		const back = await request("POST", pausaUrl, { pausa: false, rilancia: true });
		assert.equal(back.status, 200);
		expect(back.json()).toStrictEqual({ pausa: false });
		assert.equal((await request("GET", `/api/orgs/${ORG}/azienda`)).json().pausa, false);
		expect(released).toStrictEqual([ORG]);
		// Sofia lavora un giro alla volta: il secondo parte quando il primo finisce.
		for (const taskId of [id, next.id]) {
			await waitFor(() => pending.length > 0);
			assert.equal(pending[0].taskId, taskId);
			pending.shift()();
		}
		await wf.idle();
		assert.equal((await request("GET", `${tasksUrl}/${id}`)).json().fase, "da-confermare");
		assert.equal((await request("GET", `${tasksUrl}/${next.id}`)).json().fase, "da-confermare");
		assert.equal(await statoDi("Sofia"), "aspetta-te");
	});

	test("valori non validi: 400; organizzazione inesistente: 404", async () => {
		for (const body of [{}, { pausa: "sì" }, { pausa: 1 }, { pausa: false, rilancia: "sì" }]) {
			const r = await request("POST", pausaUrl, body);
			assert.equal(r.status, 400, JSON.stringify(body));
		}
		assert.equal((await request("GET", `/api/orgs/${ORG}/azienda`)).json().pausa, false);
		assert.equal(
			(await request("POST", "/api/orgs/nessuna/pausa", { pausa: true })).status,
			404
		);
	});
});

describe("eliminare un'organizzazione", () => {
	const NOME_ESATTO = "Scrivi il nome esatto dell'organizzazione";
	const cestino = () => path.join(data.dir, "cestino");
	const inCestino = () => (fs.existsSync(cestino()) ? fs.readdirSync(cestino()) : []);

	// Le righe di un database SQLite fuori dal programma, come nel cestino.
	function rowsOf(file, sql) {
		const sqlite3 = require("sqlite3");
		return new Promise((resolve, reject) => {
			const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, error => {
				if (error) reject(error);
			});
			db.all(sql, (error, rows) => {
				db.close();
				if (error) reject(error);
				else resolve(rows);
			});
		});
	}

	// Un utente con una sessione e un'iscrizione: il suo cookie.
	async function personCookie(utente, orgId, ruolo) {
		const { newToken } = require("../../lib/accesso");
		const person = await seedUser(call, utente);
		const now = Date.now();
		await call("db-iscrizioni.create", { orgId, utenteId: person.id, ruolo, createdAt: now });
		const { token, hash } = newToken();
		await call("db-sessioni.create", {
			id: hash,
			utenteId: person.id,
			createdAt: now,
			usataAt: now
		});
		return { person, cookie: `ai_company_sessione=${token}` };
	}

	// I servizi dati con un adattatore aperto sul database di `orgId`.
	const openOn = orgId =>
		[
			"db-orgs",
			"db-agents",
			"db-tasks",
			"db-runs",
			"db-activity",
			"db-documenti",
			"db-cartelle"
		].filter(name =>
			[...broker.getLocalService(name).adapters.keys()].some(hash =>
				hash.startsWith(`${orgId}:`)
			)
		);

	beforeEach(async () => {
		assert.equal((await request("POST", "/api/orgs", ALTRA)).status, 201);
	});

	test("il proprietario elimina Altra: la cartella va nel cestino, l'elenco non la ha, i suoi task 404", async () => {
		const { person } = await personCookie(
			{ nome: "Marta", email: "marta@example.com" },
			"altra",
			"membro"
		);
		await call("db-iscrizioni.create", {
			orgId: ORG,
			utenteId: person.id,
			ruolo: "lettore",
			createdAt: Date.now()
		});
		await call("db-inviti.create", {
			id: "a".repeat(64),
			tipo: "invito",
			orgId: "altra",
			email: "nuovo@example.com",
			ruolo: "membro",
			createdAt: Date.now(),
			scade: Date.now() + 60000
		});
		assert.equal((await request("GET", "/api/orgs/altra/tasks")).status, 200);
		assert.ok(openOn("altra").length > 0);
		// Anche l'archivio dei documenti ha aperto il database di Altra.
		for (const name of ["db-documenti", "db-cartelle"])
			await call(`${name}.find`, { query: { orgId: "altra" } }, { meta: { orgId: "altra" } });
		expect(openOn("altra")).toEqual(expect.arrayContaining(["db-documenti", "db-cartelle"]));
		events.length = 0;

		const r = await request("DELETE", "/api/orgs/altra", { conferma: "Altra" });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({ id: "altra" });

		assert.ok(!fs.existsSync(path.join(ORGS_DIR, "altra")));
		const [moved, ...others] = inCestino();
		expect(others).toStrictEqual([]);
		assert.match(moved, /^altra-\d{4}-\d{2}-\d{2}-\d{6}$/);
		assert.ok(fs.statSync(path.join(cestino(), moved, "tasks")).isDirectory());
		assert.ok(fs.existsSync(path.join(cestino(), moved, "org.sqlite")));

		expect((await request("GET", "/api/orgs")).json()).toStrictEqual([
			{ id: ORG, name: "QRevely" }
		]);
		assert.equal((await request("GET", "/api/orgs/altra/tasks")).status, 404);
		expect(openOn("altra")).toStrictEqual([]);
		// Iscrizioni e inviti di Altra se ne vanno; quelli di QRevely restano.
		expect(await call("db-iscrizioni.find", { query: { orgId: "altra" } })).toStrictEqual([]);
		expect(await call("db-inviti.find", { query: { orgId: "altra" } })).toStrictEqual([]);
		assert.equal((await call("db-iscrizioni.find", { query: { orgId: ORG } })).length, 1);
		expect(events).toContainEqual(["org", { id: "altra" }]);
		// Il runner l'ha fermata e poi liberata: lo stesso nome può tornare, non in pausa.
		expect(stops).toStrictEqual([["altra", true]]);
		expect(released).toStrictEqual(["altra"]);

		const again = await request("POST", "/api/orgs", ALTRA);
		assert.equal(again.status, 201);
		assert.equal((await request("GET", "/api/orgs/altra/azienda")).json().pausa, false);
		assert.equal((await request("GET", "/api/orgs/altra/tasks")).status, 200);
	});

	test("un giro in corso si ferma prima che la cartella si sposti", async () => {
		const { id } = (
			await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
		).json();
		await waitFor(() => pending.length > 0);

		const r = await request("DELETE", `/api/orgs/${ORG}`, { conferma: "QRevely" });
		assert.equal(r.status, 200);
		expect(stops).toStrictEqual([[ORG, true]]);
		expect(pending).toStrictEqual([]);
		expect(wf.queueState()).toStrictEqual({ running: [], queued: [] });
		// L'esito del giro è scritto nel database prima dello spostamento.
		const [moved] = inCestino().filter(name => name.startsWith(`${ORG}-`));
		const file = path.join(cestino(), moved, "org.sqlite");
		const [task] = await rowsOf(file, `SELECT errore FROM tasks WHERE id = '${id}'`);
		assert.equal(task.errore, "Fermato: l'azienda era in pausa");
		const runs = await rowsOf(file, "SELECT endedAt, ok FROM runs");
		assert.equal(runs.length, 1);
		assert.ok(runs[0].endedAt > 0);
		assert.equal(runs[0].ok, 0);
		assert.equal((await request("GET", tasksUrl)).status, 404);
	});

	test("l'amministratore che non è il proprietario: 403, l'organizzazione resta", async () => {
		const { cookie: anna } = await personCookie(
			{ nome: "Anna", email: "anna@example.com" },
			"altra",
			"amministratore"
		);
		const r = await request("DELETE", "/api/orgs/altra", { conferma: "Altra" }, anna);
		assert.equal(r.status, 403);
		assert.ok(fs.existsSync(path.join(ORGS_DIR, "altra", "org.sqlite")));
		expect(inCestino()).toStrictEqual([]);
		assert.equal((await request("GET", "/api/orgs/altra/tasks", undefined, anna)).status, 200);
		expect(stops).toStrictEqual([]);
	});

	test("il nome sbagliato o mancante: 400, l'organizzazione resta", async () => {
		for (const body of [{}, { conferma: "altra" }, { conferma: "Altr" }, { conferma: 1 }]) {
			const r = await request("DELETE", "/api/orgs/altra", body);
			assert.equal(r.status, 400, JSON.stringify(body));
			expect(r.json()).toStrictEqual({ error: NOME_ESATTO });
		}
		assert.ok(fs.existsSync(path.join(ORGS_DIR, "altra", "org.sqlite")));
		expect(inCestino()).toStrictEqual([]);
		expect(stops).toStrictEqual([]);
		assert.equal(
			(await request("DELETE", "/api/orgs/nessuna", { conferma: "Nessuna" })).status,
			404
		);
	});

	test("se lo spostamento non riesce l'organizzazione torna nell'elenco, intera", async () => {
		const { person, cookie: marta } = await personCookie(
			{ nome: "Marta", email: "marta@example.com" },
			"altra",
			"membro"
		);
		const invito = {
			id: "b".repeat(64),
			tipo: "invito",
			orgId: "altra",
			email: "nuovo@example.com",
			ruolo: "lettore",
			createdAt: Date.now(),
			scade: Date.now() + 60000
		};
		await call("db-inviti.create", invito);
		// Il cestino è un file: la cartella non si crea e lo spostamento fallisce.
		fs.mkdirSync(data.dir, { recursive: true });
		fs.writeFileSync(cestino(), "non una cartella");
		const r = await request("DELETE", "/api/orgs/altra", { conferma: "Altra" });
		assert.equal(r.status, 500);
		// Le persone restano: l'iscrizione di Marta, l'invito aperto.
		expect(
			(await call("db-iscrizioni.find", { query: { orgId: "altra" } })).map(row => [
				row.utenteId,
				row.ruolo
			])
		).toStrictEqual([[person.id, "membro"]]);
		expect(
			(await call("db-inviti.find", { query: { orgId: "altra" } })).map(row => row.id)
		).toStrictEqual([invito.id]);
		assert.equal((await request("GET", "/api/orgs/altra/tasks", undefined, marta)).status, 200);
		expect((await request("GET", "/api/orgs")).json()).toStrictEqual([
			{ id: "altra", name: "Altra" },
			{ id: ORG, name: "QRevely" }
		]);
		assert.ok(fs.existsSync(path.join(ORGS_DIR, "altra", "org.sqlite")));
		const altra = await request("GET", "/api/orgs/altra");
		assert.equal(altra.status, 200);
		assert.equal(altra.json().name, "Altra");
		assert.equal((await request("GET", "/api/orgs/altra/tasks")).status, 200);
	});

	test("se dopo lo spostamento il runner non libera l'id: 200 lo stesso, e l'annuncio parte", async () => {
		releaseFails = true;
		events.length = 0;
		const r = await request("DELETE", "/api/orgs/altra", { conferma: "Altra" });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({ id: "altra" });
		assert.ok(!fs.existsSync(path.join(ORGS_DIR, "altra")));
		assert.equal(inCestino().length, 1);
		expect(events).toContainEqual(["org", { id: "altra" }]);
	});
});
