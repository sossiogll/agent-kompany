"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");
const { MoleculerClientError } = require("moleculer").Errors;

const { useTempData, dbServices, forOrg, seedOrg } = require("../helpers/seed");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-api-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const { ORG_MISSING } = require("../../lib/db");
const { serializeDocument } = require("../../lib/document");
const { ORGS_DIR } = require("../../lib/paths");
const { taskDir } = require("../../lib/store");

const ORG = "qrevely";
const GOOD_DOC =
	"## Cosa fare\n\nx\n\n## Dove\n\nx\n\n## Perché\n\nx\n\n## Come verificarlo\n\nx\n";

let root;
let broker;
let api;
let port;
let wf;
// Il cookie del proprietario, che vede ogni organizzazione.
let cookie;

function execute(job) {
	const dir = taskDir(ORGS_DIR, ORG, job.task.id);
	if (job.phase === "analisi") {
		fs.writeFileSync(
			path.join(dir, "work", "proposal.json"),
			JSON.stringify({ summary: "x", documents: [{ file: "01-a.md", title: "A" }] })
		);
	} else {
		fs.writeFileSync(path.join(dir, "deliverables", "01-a.md"), GOOD_DOC);
	}
	return Promise.resolve({ ok: true, error: null });
}

// Al posto del runner vero: stessa azione, nessun claude.
function fakeRunner(run = execute) {
	return { name: "runner", actions: { execute: ctx => run(ctx.params) } };
}

const call = (action, params, opts) => broker.call(action, params, opts);
const listTasks = orgId => call("tasks.list", { orgId });
const getTask = (orgId, id) => call("tasks.get", { orgId, id });

// Dopo lo spegnimento: un broker con i soli servizi dati legge il task salvato.
async function storedTask(id) {
	const reader = new ServiceBroker({ logger: false });
	for (const service of services) reader.createService(service);
	await reader.start();
	try {
		return await forOrg((...args) => reader.call(...args), ORG)("db-tasks.get", { id });
	} finally {
		await reader.stop();
	}
}

async function startBroker({
	runner = fakeRunner(),
	requestTimeout = 10 * 1000,
	seed = true
} = {}) {
	// tasks aspetta i servizi dati: controllarli ogni 10 ms e non ogni secondo.
	broker = new ServiceBroker({ logger: false, requestTimeout, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	api = broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta solo tasks.
		dependencies: ["tasks"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		// I file di prima in root, i task nella cartella dati.
		settings: { ...TasksService.settings, sourceRoot: root }
	});
	broker.createService(runner);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	cookie = await ownerCookie(call);
	if (seed) await seedOrg(call);
}

function request(method, url, { body, headers = {} } = {}) {
	const defaults = {
		Host: `127.0.0.1:${port}`,
		Cookie: cookie,
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" })
	};
	const payload =
		body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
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

const tasksUrl = `/api/orgs/${ORG}/tasks`;

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-api-")));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(
		path.join(root, "public", "index.html"),
		'<!doctype html><title>x</title><div id="root"></div>'
	);
	fs.writeFileSync(path.join(root, "segreto.txt"), "SEGRETO");
});

afterEach(async () => {
	if (broker.started) {
		await wf.idle();
		await broker.stop();
	}
	data.reset();
});

afterAll(() => data.restore());

async function readyTask() {
	const created = (
		await request("POST", tasksUrl, { body: { titolo: "analizza", agente: "Sofia" } })
	).json();
	await wf.idle();
	return created;
}

describe("le API di oggi", () => {
	beforeEach(() => startBroker());

	test("Host estraneo: 403", async () => {
		const r = await request("GET", "/api/orgs", { headers: { Host: "evil.example" } });
		assert.equal(r.status, 403);
	});

	test("Host estraneo anche sulla pagina: 403", async () => {
		const r = await request("GET", "/", { headers: { Host: `evil.example:${port}` } });
		assert.equal(r.status, 403);
		assert.doesNotMatch(r.text, /doctype/);
	});

	// Nei test il sito è quello finto (test/helpers/setup.js): niente Docker.
	test("all'avvio il servizio dei task spegne la 8093, finta nei test", () => {
		assert.equal(fs.readFileSync(path.join(data.dir, "sito-agente.log"), "utf8"), "stop\n");
	});

	test("allo spegnimento il servizio dei task spegne anche la 8093", async () => {
		await wf.idle();
		await broker.stop();
		assert.equal(
			fs.readFileSync(path.join(data.dir, "sito-agente.log"), "utf8"),
			"stop\nstop\n"
		);
	});

	test("le richieste della bacheca non riempiono il terminale", () => {
		assert.ok(ApiService.settings.routes.every(route => route.logging === false));
	});

	test("ascolta solo su 127.0.0.1", () => {
		assert.equal(api.server.address().address, "127.0.0.1");
		assert.equal(ApiService.settings.ip, "127.0.0.1");
	});

	test("localhost è ammesso", async () => {
		const r = await request("GET", "/api/orgs", { headers: { Host: `localhost:${port}` } });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual([{ id: ORG, name: "QRevely" }]);
	});

	test("POST da un altro sito: 403 e nessun task creato", async () => {
		const r = await request("POST", tasksUrl, {
			body: { titolo: "x", agente: "Sofia" },
			headers: { Origin: "https://evil.example" }
		});
		assert.equal(r.status, 403);
		expect(await listTasks(ORG)).toStrictEqual([]);
	});

	test("POST senza Origin: 403", async () => {
		const r = await request("POST", tasksUrl, {
			body: { titolo: "x", agente: "Sofia" },
			headers: { Origin: "" }
		});
		assert.equal(r.status, 403);
		expect(await listTasks(ORG)).toStrictEqual([]);
	});

	test("POST non JSON: 403", async () => {
		const r = await request("POST", tasksUrl, {
			body: '{"titolo":"x"}',
			headers: { "Content-Type": "text/plain" }
		});
		assert.equal(r.status, 403);
		expect(await listTasks(ORG)).toStrictEqual([]);
	});

	test("crea un task e lo rilegge", async () => {
		const created = await request("POST", tasksUrl, {
			body: { titolo: "Controllo sitemap" }
		});
		assert.equal(created.status, 201);
		const id = created.json().id;
		const read = await request("GET", `${tasksUrl}/${id}`);
		assert.equal(read.status, 200);
		assert.equal(read.json().titolo, "Controllo sitemap");
		assert.equal((await request("GET", tasksUrl)).json().length, 1);
	});

	test("dashboard: 14 giorni e il mese; organizzazione mancante 404", async () => {
		await readyTask();
		const r = await request("GET", `/api/orgs/${ORG}/dashboard`);
		assert.equal(r.status, 200);
		const { giorni, mese } = r.json();
		assert.equal(giorni.length, 14);
		assert.equal(giorni.at(-1).giri, 1);
		assert.equal(mese.giri, 1);
		assert.equal((await request("GET", "/api/orgs/nessuna/dashboard")).status, 404);
	});

	// Il servizio dati rifiuta prima di aprire un file: nessuna cartella, nessun
	// database nuovo, e il messaggio arriva com'è.
	// L'id nel messaggio l'ha scritto chi chiede, nell'indirizzo.
	test("organizzazione che non esiste: 404 con il suo id, nessun file", async () => {
		const files = dir => fs.readdirSync(dir, { recursive: true }).map(String).sort();
		const before = files(data.dir);
		const r = await request("GET", "/api/orgs/nessuna/tasks");
		assert.equal(r.status, 404);
		expect(r.json()).toStrictEqual({ error: "Organizzazione non trovata: nessuna" });
		assert.ok(!fs.existsSync(path.join(ORGS_DIR, "nessuna")));
		expect(files(data.dir)).toStrictEqual(before);
		assert.ok(!files(data.dir).some(file => file.includes("nessuna")));
	});

	test("titolo vuoto: 400 con il messaggio", async () => {
		const r = await request("POST", tasksUrl, { body: { titolo: " " } });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Scrivi il titolo" });
	});

	test("titolo, agente e descrizione in markdown arrivano al task", async () => {
		const created = await request("POST", tasksUrl, {
			body: { titolo: "Controllo", agente: "", descrizione: "- **uno**\n- due" }
		});
		assert.equal(created.status, 201);
		const read = (await request("GET", `${tasksUrl}/${created.json().id}`)).json();
		assert.equal(read.titolo, "Controllo");
		assert.equal(read.richiesta, "- **uno**\n- due");
		assert.equal(read.agente, "");
	});

	test("il corpo non sostituisce i parametri del percorso", async () => {
		const r = await request("POST", tasksUrl, {
			body: { titolo: "Controllo", orgId: "altra" }
		});
		assert.equal(r.status, 201);
		assert.equal((await listTasks(ORG)).length, 1);
	});

	test("Backlog: nasce fermo, si sposta in Da fare e torna indietro", async () => {
		const created = await request("POST", tasksUrl, {
			body: { titolo: "Idea", agente: "Sofia", fase: "backlog" }
		});
		assert.equal(created.status, 201);
		const { id } = created.json();
		assert.equal(created.json().fase, "backlog");
		const moved = await request("POST", `${tasksUrl}/${id}/move`, {
			body: { fase: "da-fare" }
		});
		assert.equal(moved.status, 200);
		await wf.idle();
		assert.equal((await request("GET", `${tasksUrl}/${id}`)).json().fase, "da-confermare");
		const back = await request("POST", `${tasksUrl}/${id}/move`, { body: { fase: "backlog" } });
		assert.equal(back.status, 409);
		const wrong = await request("POST", `${tasksUrl}/${id}/move`, { body: { fase: "fatto" } });
		assert.equal(wrong.status, 400);
	});

	test("DELETE toglie il task; un task che non c'è dà 404", async () => {
		const { id } = (
			await request("POST", tasksUrl, { body: { titolo: "Da togliere", fase: "backlog" } })
		).json();
		const r = await request("DELETE", `${tasksUrl}/${id}`);
		assert.equal(r.status, 200);
		assert.equal((await request("GET", `${tasksUrl}/${id}`)).status, 404);
		assert.equal((await request("DELETE", `${tasksUrl}/${id}`)).status, 404);
	});

	test("PATCH assegna l'agente a un task che non lo ha", async () => {
		const id = (await request("POST", tasksUrl, { body: { titolo: "Controllo" } })).json().id;
		const r = await request("PATCH", `${tasksUrl}/${id}`, {
			body: { titolo: "Controllo", agente: "Sofia" }
		});
		assert.equal(r.status, 200);
		assert.equal(r.json().agente, "Sofia");
	});

	test("conferma, documento servito come testo", async () => {
		const { id } = await readyTask();
		const confirmed = await request("POST", `${tasksUrl}/${id}/confirm`, {
			body: { files: ["01-a.md"] }
		});
		assert.equal(confirmed.status, 200);
		await wf.idle();
		const doc = await request("GET", `${tasksUrl}/${id}/deliverables/01-a.md`);
		assert.equal(doc.status, 200);
		assert.match(doc.headers["content-type"], /^text\/plain/);
		assert.equal(doc.headers["x-content-type-options"], "nosniff");
		assert.equal(doc.text, GOOD_DOC);
	});

	test("Chiedi modifiche e Riprova hanno le loro rotte", async () => {
		const { id } = await readyTask();
		const changes = await request("POST", `${tasksUrl}/${id}/changes`, {
			body: { note: "Aggiungi" }
		});
		assert.equal(changes.status, 200);
		await wf.idle();
		const retry = await request("POST", `${tasksUrl}/${id}/retry`);
		assert.equal(retry.status, 409);
		expect(retry.json()).toStrictEqual({ error: "Non c'è nulla da riprovare" });
		const stop = await request("POST", `${tasksUrl}/${id}/stop`);
		assert.equal(stop.status, 409);
		expect(stop.json()).toStrictEqual({ error: "Il task non sta lavorando" });
	});

	test("id o documento con ../ non escono dalla cartella", async () => {
		const { id } = await readyTask();
		for (const url of [
			`${tasksUrl}/..%2F..%2F..%2Fsegreto.txt`,
			`/api/orgs/..%2F..%2Fetc/tasks`,
			`${tasksUrl}/${id}/deliverables/..%2F..%2F..%2F..%2Fsegreto.txt`,
			`${tasksUrl}/${id}/deliverables/%2e%2e%2fwork%2fproposal.json`,
			`${tasksUrl}/%ZZ`
		]) {
			const r = await request("GET", url);
			assert.ok([400, 404].includes(r.status), `${url}: ${r.status}`);
			assert.doesNotMatch(r.text, /SEGRETO/);
		}
	});

	test("un documento che è un link non viene servito", async () => {
		const { id } = await readyTask();
		fs.symlinkSync(
			path.join(root, "segreto.txt"),
			path.join(taskDir(ORGS_DIR, ORG, id), "deliverables", "09-x.md")
		);
		const r = await request("GET", `${tasksUrl}/${id}/deliverables/09-x.md`);
		assert.equal(r.status, 404);
		assert.doesNotMatch(r.text, /SEGRETO/);
	});

	test("un documento dentro una deliverables che è un link non viene servito", async () => {
		const { id } = await readyTask();
		const outside = path.join(root, "fuori");
		fs.mkdirSync(outside);
		fs.writeFileSync(path.join(outside, "01-a.md"), "SEGRETO");
		const deliverables = path.join(taskDir(ORGS_DIR, ORG, id), "deliverables");
		fs.rmdirSync(deliverables);
		fs.symlinkSync(outside, deliverables);
		const r = await request("GET", `${tasksUrl}/${id}/deliverables/01-a.md`);
		assert.equal(r.status, 404);
		assert.doesNotMatch(r.text, /SEGRETO/);
	});

	test("un file statico fuori da public non si raggiunge", async () => {
		const r = await request("GET", "/..%2Fsegreto.txt");
		assert.equal(r.status, 404);
		assert.doesNotMatch(r.text, /SEGRETO/);
	});

	test("un indirizzo dell'app dà la pagina", async () => {
		const r = await request("GET", "/o/qrevely/tasks/qualcosa");
		assert.equal(r.status, 200);
		assert.match(r.headers["content-type"], /^text\/html/);
		assert.match(r.text, /<div id="root">/);
		assert.match(r.headers["content-security-policy"], /default-src 'self'/);
		const api = await request("GET", "/api/inesistente");
		assert.equal(api.status, 404);
		expect(api.json()).toStrictEqual({ error: "Non trovato" });
	});

	test("un file che manca non diventa la pagina", async () => {
		for (const url of ["/assets/manca.js", "/o/qrevely/manca.css"]) {
			const r = await request("GET", url);
			assert.equal(r.status, 404, url);
			expect(r.json()).toStrictEqual({ error: "Non trovato" });
		}
		const post = await request("POST", "/o/qrevely/tasks", { body: {} });
		assert.equal(post.status, 404);
	});

	test("una rotta API sconosciuta: 404 con il messaggio", async () => {
		const r = await request("GET", "/api/greeter/hello");
		assert.equal(r.status, 404);
		expect(r.json()).toStrictEqual({ error: "Non trovato" });
	});

	test("i comunicati non ci sono più: 404 come ogni rotta sconosciuta", async () => {
		const post = await request("POST", `/api/orgs/${ORG}/comunicati`, {
			body: { titolo: "x", testo: "x" }
		});
		assert.equal(post.status, 404);
		expect(post.json()).toStrictEqual({ error: "Non trovato" });
		const del = await request("DELETE", `/api/orgs/${ORG}/comunicati/1`);
		assert.equal(del.status, 404);
		expect(del.json()).toStrictEqual({ error: "Non trovato" });
	});

	test("un corpo oltre 1 MB: 413", async () => {
		const r = await request("POST", tasksUrl, {
			body: { titolo: "x".repeat(1024 * 1024 + 10) }
		});
		assert.equal(r.status, 413);
		expect(r.json()).toStrictEqual({ error: "Richiesta troppo grande" });
		expect(await listTasks(ORG)).toStrictEqual([]);
	});

	test("JSON rotto: 400", async () => {
		const r = await request("POST", tasksUrl, { body: "{rotto" });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "JSON non valido" });
	});

	test("i WorkflowError diventano lo stato giusto", async () => {
		const { id } = await readyTask();
		await request("POST", `${tasksUrl}/${id}/confirm`, { body: { files: ["01-a.md"] } });
		await wf.idle();
		const again = await request("POST", `${tasksUrl}/${id}/confirm`, {
			body: { files: ["01-a.md"] }
		});
		assert.equal(again.status, 409);
		assert.ok(again.json().error);
	});

	test("organizzazione o task inesistenti: 404", async () => {
		assert.equal((await request("GET", "/api/orgs/altra/tasks")).status, 404);
		assert.equal((await request("GET", `${tasksUrl}/non-esiste`)).status, 404);
	});

	test("pagina con CSP", async () => {
		const r = await request("GET", "/");
		assert.equal(r.status, 200);
		assert.match(r.headers["content-type"], /^text\/html/);
		assert.match(r.headers["content-security-policy"], /default-src 'self'/);
		assert.equal(r.headers["x-content-type-options"], "nosniff");
	});

	test("anche le risposte delle API hanno la CSP", async () => {
		const r = await request("GET", "/api/orgs");
		assert.match(r.headers["content-security-policy"], /frame-ancestors 'none'/);
	});
});

// Una richiesta ai servizi dati senza organizzazione è un errore del programma,
// non della bacheca: se capita, arriva con il suo codice e il suo messaggio.
test("un rifiuto del servizio dati senza organizzazione: 400 col suo messaggio", async () => {
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	// I servizi dati e accesso: senza sessione la richiesta non arriva a tasks.
	for (const service of services) broker.createService(service);
	api = broker.createService({
		...ApiService,
		dependencies: ["tasks"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	broker.createService({
		name: "tasks",
		actions: {
			list() {
				throw new MoleculerClientError("Richiesta senza organizzazione", 400, ORG_MISSING);
			}
		}
	});
	await broker.start();
	port = api.server.address().port;
	wf = { idle: async () => {} };
	cookie = await ownerCookie(call);
	const r = await request("GET", tasksUrl);
	assert.equal(r.status, 400);
	expect(r.json()).toStrictEqual({ error: "Richiesta senza organizzazione" });
});

describe("tempi e spegnimento", () => {
	test("una esecuzione più lunga del requestTimeout arriva in fondo", async () => {
		const slow = job => new Promise(resolve => setTimeout(() => resolve(execute(job)), 150));
		await startBroker({ runner: fakeRunner(slow), requestTimeout: 50 });
		const { id } = await readyTask();
		const task = await getTask(ORG, id);
		assert.equal(task.errore, "");
		assert.equal(task.fase, "da-confermare");
	});

	test("allo spegnimento il task in corso resta con un errore", async () => {
		let release;
		const runner = {
			name: "runner",
			actions: {
				execute: () =>
					new Promise(resolve => {
						release = () => resolve({ ok: false, error: "Agente terminato" });
					})
			},
			stopped() {
				release?.();
			}
		};
		await startBroker({ runner });
		const { id } = (
			await request("POST", tasksUrl, { body: { titolo: "analizza", agente: "Sofia" } })
		).json();
		await waitFor(() => release);
		await broker.stop();
		const task = await storedTask(id);
		assert.equal(task.fase, "in-lavorazione");
		assert.equal(task.errore, "Agente terminato");
	});
});

describe("avvio", () => {
	// Prima che i servizi esistano, una richiesta darebbe «Non trovato».
	test("l'api aspetta tasks, orgs, agents, accesso, documenti, pubblicazioni e cervello; nessuno di loro aspetta l'api", () => {
		expect(ApiService.dependencies).toStrictEqual([
			"tasks",
			"orgs",
			"agents",
			"accesso",
			"documenti",
			"pubblicazioni",
			"cervello"
		]);
		for (const name of [
			"tasks",
			"orgs",
			"agents",
			"runner",
			"accesso",
			"documenti",
			"pubblicazioni",
			"cervello"
		]) {
			const schema = require(`../../services/${name}.service`);
			expect(schema.dependencies ?? []).not.toContain("api");
		}
	});

	test("all'avvio importa i file e poi recupera", async () => {
		const id = "2026-11-10-analisi";
		fs.mkdirSync(path.join(root, ORG, "agents"), { recursive: true });
		fs.mkdirSync(path.join(root, ORG, "tasks", id, "work"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ORG, "org.json"),
			JSON.stringify({ name: "QRevely", plugin: "claude-seo" })
		);
		fs.writeFileSync(
			path.join(root, ORG, "agents", "sofia.md"),
			"---\nnome: Sofia\nruolo: SEO\nskill: [seo-audit]\n---\n\nSei Sofia.\n"
		);
		fs.writeFileSync(
			path.join(root, ORG, "tasks", id, "task.md"),
			serializeDocument({
				meta: {
					titolo: "Analisi",
					agente: "Sofia",
					fase: "in-lavorazione",
					lavoro: "analisi",
					sessione: "s-1",
					creato: "2026-11-10T10:00:00.000Z"
				},
				sections: { Richiesta: "@Sofia Analisi" }
			})
		);
		await startBroker({ seed: false });
		const orgs = await request("GET", "/api/orgs");
		expect(orgs.json()).toStrictEqual([{ id: ORG, name: "QRevely" }]);
		const task = (await request("GET", `${tasksUrl}/${id}`)).json();
		assert.equal(task.fase, "in-lavorazione");
		assert.equal(task.errore, "Interrotto: il programma è stato spento durante il lavoro");
		// Recuperato nel database: il task.md vecchio resta com'era.
		const stored = await forOrg(call, ORG)("db-tasks.get", { id });
		assert.equal(stored.errore, task.errore);
		const file = fs.readFileSync(path.join(root, ORG, "tasks", id, "task.md"), "utf8");
		assert.doesNotMatch(file, /Interrotto/);
	});
});
