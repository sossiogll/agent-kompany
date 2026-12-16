"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg, seedUser } = require("../helpers/seed");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-agents-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const AgentsService = require("../../services/agents.service");
const OrgsService = require("../../services/orgs.service");
const DocumentiService = require("../../services/documenti.service");
const { documentiDir, taskDir } = require("../../lib/store");
const { ORGS_DIR } = require("../../lib/paths");

const ORG = "qrevely";
const ATTESA = "L'agente Sofia è disattivato: il task partirà quando lo riattivi";
const GOOD_DOC =
	"## Cosa fare\n\nx\n\n## Dove\n\nx\n\n## Perché\n\nx\n\n## Come verificarlo\n\nx\n";

let root;
let broker;
let api;
let port;
let wf;
let pending;
let autoRelease;
// Il cookie del proprietario, amministratore di ogni organizzazione.
let cookie;
// Gli eventi del broker dall'avvio della prova: [nome, parametri].
let eventi;

function execute(job) {
	const dir = taskDir(root, job.org.id, job.task.id);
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

// Al posto del runner vero: ogni giro resta appeso finché il test non lo sblocca.
const runner = {
	name: "runner",
	actions: {
		execute: ctx =>
			autoRelease
				? execute(ctx.params)
				: new Promise(resolve => {
						pending.push(() => resolve(execute(ctx.params)));
					})
	}
};

const call = (action, params, opts) => broker.call(action, params, opts);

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
			res.on("end", () =>
				resolve({ status: res.statusCode, text, json: () => JSON.parse(text) })
			);
		});
		req.on("error", reject);
		req.end(body === undefined ? "" : JSON.stringify(body));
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

async function setActive(nome, attivo) {
	const [agent] = await forOrg(call, ORG)("db-agents.find", { query: { orgId: ORG, nome } });
	await forOrg(call, ORG)("db-agents.update", { id: agent.id, attivo });
}

const agentsUrl = `/api/orgs/${ORG}/agents`;
const tasksUrl = `/api/orgs/${ORG}/tasks`;

async function sofia() {
	const r = await request("GET", agentsUrl);
	assert.equal(r.status, 200);
	return r.json().find(a => a.nome === "Sofia");
}

beforeEach(async () => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-agents-")));
	pending = [];
	autoRelease = false;
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	api = broker.createService({
		...ApiService,
		dependencies: ["tasks", "agents", "orgs"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, aiRoot: root }
	});
	broker.createService(AgentsService);
	broker.createService({
		...OrgsService,
		settings: { ...OrgsService.settings, aiRoot: root }
	});
	broker.createService(DocumentiService);
	broker.createService(runner);
	eventi = [];
	broker.createService({
		name: "cattura",
		events: {
			"ai.**": ctx => {
				eventi.push([ctx.eventName, ctx.params]);
			}
		}
	});
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	await seedOrg(call);
	cookie = await ownerCookie(call);
});

afterEach(async () => {
	autoRelease = true;
	pending.splice(0).forEach(resolve => resolve());
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

test("stato degli agenti", async () => {
	expect(await sofia()).toStrictEqual({
		nome: "Sofia",
		ruolo: "SEO",
		plugins: ["claude-seo"],
		skill: ["claude-seo:seo-audit"],
		fornitore: "claude",
		modello: "",
		sviluppo: false,
		rispondeA: "",
		avviaDaSe: false,
		decide: false,
		sottoposti: [],
		permessi: {
			ricerca: true,
			letturaWeb: true,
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
	});

	const { id } = (
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
	).json();
	await waitFor(() => pending.length > 0);
	let agent = await sofia();
	assert.equal(agent.stato, "al-lavoro");
	assert.equal(agent.lavoro.taskId, id);
	assert.equal(agent.lavoro.titolo, "analizza");
	assert.equal(agent.lavoro.phase, "analisi");
	assert.ok(!Number.isNaN(Date.parse(agent.lavoro.since)));

	pending.shift()();
	await wf.idle();
	agent = await sofia();
	assert.equal(agent.stato, "aspetta-te");
	assert.equal(agent.lavoro, null);

	const confirmed = await request("POST", `${tasksUrl}/${id}/confirm`, { files: ["01-a.md"] });
	assert.equal(confirmed.status, 200);
	await release();
	agent = await sofia();
	assert.equal(agent.stato, "libero");
	assert.equal((await request("GET", `${tasksUrl}/${id}`)).json().fase, "fatto");

	await setActive("Sofia", false);
	agent = await sofia();
	assert.equal(agent.stato, "disattivato");
	assert.equal(agent.attivo, false);
});

test("in coda: due giri già in corso, Sofia aspetta il suo turno", async () => {
	for (const nome of ["Marco", "Luca"]) {
		await forOrg(call, ORG)("db-agents.create", { orgId: ORG, nome, skill: [], attivo: true });
		await request("POST", tasksUrl, { titolo: "lavora", agente: nome });
	}
	await waitFor(() => pending.length === 2);
	await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
	const states = Object.fromEntries(
		(await request("GET", agentsUrl)).json().map(a => [a.nome, a.stato])
	);
	expect(states).toStrictEqual({ Luca: "al-lavoro", Marco: "al-lavoro", Sofia: "in-coda" });
	pending.shift()();
	await waitFor(() => pending.length === 2);
	assert.equal((await sofia()).stato, "al-lavoro");
});

test("con un giro fermo per i piani da confermare, Sofia aspetta te e non è in coda", async () => {
	for (const titolo of ["uno", "due"]) {
		await request("POST", tasksUrl, { titolo, agente: "Sofia" });
		await release();
	}
	const { id } = (await request("POST", tasksUrl, { titolo: "tre", agente: "Sofia" })).json();
	await wf.idle();
	assert.equal(pending.length, 0);
	assert.equal((await sofia()).stato, "aspetta-te");
	expect((await request("GET", tasksUrl)).json().find(t => t.id === id)).toMatchObject({
		aspettaPiani: true
	});
});

test("un task in attesa per agente disattivato lo dice nel dettaglio", async () => {
	const { id } = (
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
	).json();
	await release();
	await setActive("Sofia", false);
	await request("POST", `${tasksUrl}/${id}/confirm`, { files: ["01-a.md"] });
	await wf.idle();
	const task = (await request("GET", `${tasksUrl}/${id}`)).json();
	assert.equal(task.fase, "da-confermare");
	assert.equal(task.errore, "");
	assert.equal(task.attesa, ATTESA);
	assert.equal((await sofia()).stato, "disattivato");

	await setActive("Sofia", true);
	assert.equal((await sofia()).stato, "in-coda");
	wf.resume(ORG, "Sofia");
	await release();
	assert.equal((await request("GET", `${tasksUrl}/${id}`)).json().attesa, "");
});

test("il dettaglio di un agente ha i suoi task", async () => {
	const { id } = (
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
	).json();
	await release();
	await request("POST", tasksUrl, { titolo: "senza agente" });
	const r = await request("GET", `${agentsUrl}/Sofia`);
	assert.equal(r.status, 200);
	expect(r.json()).toStrictEqual({
		nome: "Sofia",
		ruolo: "SEO",
		istruzioni: "Sei Sofia.",
		plugins: ["claude-seo"],
		skill: ["claude-seo:seo-audit"],
		fornitore: "claude",
		modello: "",
		sviluppo: false,
		rispondeA: "",
		avviaDaSe: false,
		decide: false,
		sottoposti: [],
		permessi: {
			ricerca: true,
			letturaWeb: true,
			domini: [],
			browser: { attivo: false, siti: [] },
			cartelle: [],
			sitiLocali: [],
			credenziali: [],
			pubblicazioni: false
		},
		attivo: true,
		stato: "aspetta-te",
		lavoro: null,
		spesoMese: 0,
		tasks: [{ id, titolo: "analizza", fase: "da-confermare" }]
	});
});

async function addAgent(nome, extra = {}) {
	await forOrg(call, ORG)("db-agents.create", { orgId: ORG, nome, attivo: true, ...extra });
}

describe("gerarchia", () => {
	test("rispondeA e avviaDaSe si scrivono, decide e sottoposti si leggono", async () => {
		await addAgent("Leo");
		const put = await request("PUT", `${agentsUrl}/Leo`, { rispondeA: "sofia" });
		assert.equal(put.status, 200);
		assert.equal(put.json().rispondeA, "Sofia");
		assert.equal(put.json().decide, false);
		expect(put.json().sottoposti).toStrictEqual([]);

		const capo = (await request("GET", `${agentsUrl}/Sofia`)).json();
		assert.equal(capo.decide, true);
		expect(capo.sottoposti).toStrictEqual(["Leo"]);
		assert.equal(capo.rispondeA, "");
		assert.equal(capo.avviaDaSe, false);
		const list = (await request("GET", agentsUrl)).json();
		expect(list.find(a => a.nome === "Sofia").sottoposti).toStrictEqual(["Leo"]);

		// Un ciclo non passa, e niente cambia.
		const ciclo = await request("PUT", `${agentsUrl}/Sofia`, { rispondeA: "Leo" });
		assert.equal(ciclo.status, 400);
		assert.match(ciclo.json().error, /Sofia non può rispondere a Leo: è nel suo ramo/);
		assert.equal((await request("GET", `${agentsUrl}/Sofia`)).json().rispondeA, "");

		// Un nome che non c'è, o un valore che non è testo.
		assert.equal(
			(await request("PUT", `${agentsUrl}/Leo`, { rispondeA: "Ignoto" })).status,
			400
		);
		assert.equal((await request("PUT", `${agentsUrl}/Leo`, { rispondeA: 3 })).status, 400);

		// Vuoto: torna alla direzione.
		const su = await request("PUT", `${agentsUrl}/Leo`, { rispondeA: "" });
		assert.equal(su.json().rispondeA, "");

		// Avvia senza approvazione: solo un booleano.
		const bad = await request("PUT", `${agentsUrl}/Leo`, { avviaDaSe: "si" });
		assert.equal(bad.status, 400);
		expect(bad.json()).toStrictEqual({ error: "Avvio senza approvazione non valido" });
		const ok = await request("PUT", `${agentsUrl}/Leo`, { avviaDaSe: true });
		assert.equal(ok.status, 200);
		assert.equal(ok.json().avviaDaSe, true);
		// Un PUT senza i due campi li lascia come sono.
		const kept = await request("PUT", `${agentsUrl}/Leo`, { ruolo: "Altro" });
		assert.equal(kept.json().avviaDaSe, true);
	});

	test("la delega che una bacheca vecchia manda ancora si ignora", async () => {
		const r = await request("PUT", `${agentsUrl}/Sofia`, {
			permessi: { ricerca: false, delega: ["Marco"] }
		});
		assert.equal(r.status, 200);
		expect(r.json().permessi).not.toHaveProperty("delega");
		assert.equal(r.json().permessi.ricerca, false);
	});

	test("eliminato chi decide, i sottoposti salgono", async () => {
		await addAgent("Leo", { rispondeA: "Sofia" });
		await addAgent("Ada", { rispondeA: "Leo" });
		assert.equal((await request("GET", `${agentsUrl}/Ada`)).json().rispondeA, "Leo");
		const del = await request("DELETE", `${agentsUrl}/Leo`);
		assert.equal(del.status, 200);
		assert.equal((await request("GET", `${agentsUrl}/Ada`)).json().rispondeA, "Sofia");
		expect((await request("GET", `${agentsUrl}/Sofia`)).json().sottoposti).toStrictEqual([
			"Ada"
		]);
		// Chi era in cima: i suoi sottoposti tornano alla direzione.
		await request("DELETE", `${agentsUrl}/Sofia`);
		assert.equal((await request("GET", `${agentsUrl}/Ada`)).json().rispondeA, "");
	});
});

describe("organigramma", () => {
	const organigrammaUrl = `/api/orgs/${ORG}/organigramma`;

	// Una persona con la sua iscrizione e una sessione, come fa l'accesso.
	async function persona(nome, ruolo) {
		const { newToken } = require("../../lib/accesso");
		const user = await seedUser(call, { nome, email: `${nome.toLowerCase()}@example.com` });
		await call("db-iscrizioni.create", {
			orgId: ORG,
			utenteId: user.id,
			ruolo,
			createdAt: Date.now()
		});
		const { token, hash } = newToken();
		const now = Date.now();
		await call("db-sessioni.create", {
			id: hash,
			utenteId: user.id,
			createdAt: now,
			usataAt: now
		});
		return `ai_company_sessione=${token}`;
	}

	test("un lettore legge la direzione (proprietario e amministratori, in ordine) e gli agenti", async () => {
		await persona("Zeno", "amministratore");
		await persona("Bea", "amministratore");
		await persona("Mia", "membro");
		const lettore = await persona("Lia", "lettore");
		await addAgent("Leo", { rispondeA: "Sofia", avviaDaSe: false });
		cookie = lettore;

		const r = await request("GET", organigrammaUrl);
		assert.equal(r.status, 200);
		const { direzione, agenti } = r.json();
		expect(direzione).toStrictEqual(["Alessandro", "Bea", "Zeno"]);
		expect(agenti.map(a => a.nome).sort()).toStrictEqual(["Leo", "Sofia"]);
		const leo = agenti.find(a => a.nome === "Leo");
		assert.equal(leo.rispondeA, "Sofia");
		assert.equal(leo.decide, false);
		const capo = agenti.find(a => a.nome === "Sofia");
		assert.equal(capo.rispondeA, "");
		assert.equal(capo.decide, true);
		expect(capo.sottoposti).toStrictEqual(["Leo"]);
		assert.equal(typeof capo.stato, "string");
	});
});

describe("obiettivi e agenti", () => {
	const aziendaUrl = `/api/orgs/${ORG}/azienda`;
	const salva = obiettivi => request("PUT", aziendaUrl, { missione: "", obiettivi });
	const leggi = async () => (await request("GET", aziendaUrl)).json().obiettivi;

	test("eliminato il responsabile, l'obiettivo resta senza responsabile e manuale", async () => {
		await addAgent("Leo");
		const put = await salva([
			{ titolo: "Visitatori", responsabile: "Leo", cadenza: "settimanale", traguardo: 50 },
			{ titolo: "Solo Leo", destinatari: ["Leo"] },
			{ titolo: "Leo e Sofia", destinatari: ["leo", "Sofia"], responsabile: "Sofia" }
		]);
		assert.equal(put.status, 200);
		assert.notEqual(put.json().obiettivi[0].idoneoDal, "");
		const del = await request("DELETE", `${agentsUrl}/Leo`);
		assert.equal(del.status, 200);
		const [uno, solo, due] = await leggi();
		expect(uno).toMatchObject({
			responsabile: "",
			cadenza: "manuale",
			idoneoDal: "",
			stato: "attivo",
			traguardo: 50
		});
		expect(solo).toMatchObject({ destinatari: [], stato: "in-pausa" });
		expect(due).toMatchObject({
			destinatari: ["Sofia"],
			stato: "attivo",
			responsabile: "Sofia"
		});
	});

	test("destinatario che non c'è: 400, e nulla si salva", async () => {
		const r = await salva([{ titolo: "Uno", destinatari: ["Nessuno"] }]);
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Obiettivo 1: agente non trovato: Nessuno" });
		expect(await leggi()).toStrictEqual([]);
	});

	test("riattivato il responsabile, idoneoDal riparte da ora", async () => {
		const put = await salva([{ titolo: "Uno", responsabile: "Sofia", cadenza: "settimanale" }]);
		const prima = put.json().obiettivi[0].idoneoDal;
		assert.notEqual(prima, "");
		await new Promise(resolve => setTimeout(resolve, 5));
		// Un PUT che non lo riattiva non tocca idoneoDal.
		await setActive("Sofia", false);
		assert.equal((await leggi())[0].idoneoDal, prima);
		const r = await request("PUT", `${agentsUrl}/Sofia`, { attivo: true });
		assert.equal(r.status, 200);
		const dopo = (await leggi())[0].idoneoDal;
		assert.ok(Date.parse(dopo) > Date.parse(prima), `${dopo} dopo ${prima}`);
	});

	test("riattivato: idoneoDal si rinfresca prima che i giri ripartano", async () => {
		await salva([{ titolo: "Uno", responsabile: "Sofia", cadenza: "settimanale" }]);
		await setActive("Sofia", false);
		const ordine = [];
		const original = broker.call.bind(broker);
		const spy = jest.spyOn(broker, "call").mockImplementation((action, ...rest) => {
			if (action === "tasks.resume" || action === "orgs.rinfrescaIdoneita")
				ordine.push(action);
			return original(action, ...rest);
		});
		try {
			const r = await request("PUT", `${agentsUrl}/Sofia`, { attivo: true });
			assert.equal(r.status, 200);
		} finally {
			spy.mockRestore();
		}
		expect(ordine).toStrictEqual(["orgs.rinfrescaIdoneita", "tasks.resume"]);
	});
});

test("agente o organizzazione inesistenti: 404", async () => {
	assert.equal((await request("GET", `${agentsUrl}/Ignoto`)).status, 404);
	assert.equal((await request("GET", "/api/orgs/altra/agents")).status, 404);
	assert.equal((await request("GET", "/api/orgs/altra/agents/Sofia")).status, 404);
});

test("stesso nome in due organizzazioni: stati separati", async () => {
	await seedOrg(call, { id: "altra", name: "Altra" });
	await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
	await waitFor(() => pending.length > 0);
	assert.equal((await sofia()).stato, "al-lavoro");
	const there = (await request("GET", "/api/orgs/altra/agents")).json();
	assert.equal(there[0].stato, "libero");
	pending.shift()();
	await wf.idle();
});

test("la lista dei task ha passi, ultimo e numeroDocumenti", async () => {
	const idle = (await call("tasks.create", { orgId: ORG, titolo: "niente" })).id;
	const { id } = (
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" })
	).json();
	await waitFor(() => pending.length > 0);
	const [run] = await forOrg(call, ORG)("db-runs.find", { query: { orgId: ORG, taskId: id } });
	const emit = text =>
		broker.emit("ai.activity", {
			runId: run.id,
			orgId: ORG,
			taskId: id,
			agente: "Sofia",
			at: Date.now(),
			kind: "tool",
			text
		});
	emit("Legge la sitemap");
	emit("Controlla i titoli");
	const list = async () => (await request("GET", tasksUrl)).json();
	// L'evento arriva al servizio un attimo dopo.
	let tasks = await list();
	for (let n = 0; n < 100 && tasks.find(t => t.id === id).ultimo === ""; n++) {
		await new Promise(resolve => setTimeout(resolve, 10));
		tasks = await list();
	}
	expect(tasks.find(t => t.id === id)).toMatchObject({
		passi: 2,
		ultimo: "Controlla i titoli",
		numeroDocumenti: 0
	});

	pending.shift()();
	await wf.idle();
	tasks = await list();
	expect(tasks.find(t => t.id === id)).toMatchObject({
		passi: 0,
		ultimo: "",
		numeroDocumenti: 1
	});
	expect(tasks.find(t => t.id === idle)).toMatchObject({
		passi: 0,
		ultimo: "",
		numeroDocumenti: 0
	});
});

test("la lista dei task ha il costo dei giri, null se nessuno ne ha uno", async () => {
	const conGiri = (await call("tasks.create", { orgId: ORG, titolo: "con giri" })).id;
	const senzaCosto = (await call("tasks.create", { orgId: ORG, titolo: "senza costo" })).id;
	const nuovo = (await call("tasks.create", { orgId: ORG, titolo: "nuovo" })).id;
	const run = (taskId, costUsd, orgId = ORG) =>
		forOrg(call, orgId)("db-runs.create", {
			orgId,
			taskId,
			agente: "Sofia",
			phase: "analisi",
			startedAt: Date.now(),
			endedAt: Date.now(),
			ok: true,
			costUsd
		});
	await run(conGiri, 0.1);
	await run(conGiri, 0.2);
	await run(conGiri, null);
	await run(senzaCosto, null);
	// Lo stesso id in un'altra organizzazione non si somma.
	await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
	await run(conGiri, 5, "altra");

	const tasks = (await request("GET", tasksUrl)).json();
	const costo = id => tasks.find(t => t.id === id).costo;
	expect(costo(conGiri)).toBe(0.3);
	expect(costo(senzaCosto)).toBeNull();
	expect(costo(nuovo)).toBeNull();
});

describe("speso del mese", () => {
	const utc = (y, m, d, h, min) => Date.UTC(y, m - 1, d, h, min);
	const run = (agente, startedAt, costUsd) =>
		forOrg(call, ORG)("db-runs.create", {
			orgId: ORG,
			taskId: "t",
			agente,
			phase: "analisi",
			startedAt,
			endedAt: startedAt + 1,
			ok: true,
			costUsd
		});

	async function speso(now) {
		agentsService.settings.now = () => now;
		return (await sofia()).spesoMese;
	}

	let agentsService;
	beforeEach(() => {
		agentsService = broker.getLocalService("agents");
	});

	test("il confine del mese segue Roma, non UTC", async () => {
		// 31 ottobre 23:30 a Roma (UTC+1 dal 25 ottobre) = 22:30 UTC: ottobre.
		await run("Sofia", utc(2026, 10, 31, 22, 30), 1);
		// 1 novembre 00:30 a Roma = 31 ottobre 23:30 UTC: novembre.
		await run("Sofia", utc(2026, 10, 31, 23, 30), 0.25);
		await run("Sofia", utc(2026, 11, 5, 10, 0), 0.5);
		await run("Marco", utc(2026, 11, 5, 10, 0), 9);
		expect(await speso(utc(2026, 11, 11, 12, 0))).toBe(0.75);
		expect(await speso(utc(2026, 10, 20, 12, 0))).toBe(1);
	});

	test("estate: a mezzanotte a Roma c'è UTC+2", async () => {
		// 30 giugno 22:30 UTC = 1 luglio 00:30 a Roma.
		await run("Sofia", utc(2026, 6, 30, 22, 30), 2);
		await run("Sofia", utc(2026, 6, 30, 21, 30), 3);
		expect(await speso(utc(2026, 7, 2, 12, 0))).toBe(2);
	});

	test("zero senza giri, o con giri senza costo", async () => {
		expect(await speso(utc(2026, 11, 11, 12, 0))).toBe(0);
		await run("Sofia", utc(2026, 11, 3, 12, 0), null);
		expect(await speso(utc(2026, 11, 11, 12, 0))).toBe(0);
	});

	test("le somme non portano code di virgola mobile", async () => {
		await run("Sofia", utc(2026, 11, 3, 12, 0), 0.1);
		await run("Sofia", utc(2026, 11, 4, 12, 0), 0.2);
		expect(await speso(utc(2026, 11, 11, 12, 0))).toBe(0.3);
	});
});

describe("rinomina di un dipendente", () => {
	const rinomina = (nome, nuovo) => request("POST", `${agentsUrl}/${nome}/rinomina`, { nuovo });
	const aziendaUrl = `/api/orgs/${ORG}/azienda`;
	const org = forOrg(call, ORG);

	// Un task senza agente (con la sua cartella), poi cambiato nel database.
	async function addTask(extra = {}) {
		const { id } = (await request("POST", tasksUrl, { titolo: extra.titolo ?? "Task" })).json();
		await org("db-tasks.update", { id, agente: "Sofia", fase: "fatto", ...extra });
		return { id };
	}

	// Gli eventi emessi dal broker, quelli del tipo `nome`.
	const visti = nome => eventi.filter(([evento]) => evento === nome).map(([, dati]) => dati);

	test("Sofia diventa Giulia: i task, gli obiettivi e gli eventi seguono", async () => {
		const task = await addTask({
			richiesta: "Chiedi a @sofia di guardare.",
			creatoDa: "Sofia"
		});
		const altro = await addTask({ agente: "", titolo: "Senza agente" });
		await request("PUT", aziendaUrl, {
			missione: "",
			obiettivi: [{ titolo: "Visitatori", responsabile: "Sofia", destinatari: ["Sofia"] }]
		});
		eventi.length = 0;

		const r = await rinomina("Sofia", "Giulia");
		assert.equal(r.status, 200, r.text);
		const dopo = r.json();
		assert.equal(dopo.nome, "Giulia");
		assert.equal(dopo.ruolo, "SEO");
		assert.equal(dopo.stato, "libero");

		assert.equal((await request("GET", `${agentsUrl}/Giulia`)).status, 200);
		assert.equal((await request("GET", `${agentsUrl}/Sofia`)).status, 404);
		const agent = (await request("GET", `${agentsUrl}/Giulia`)).json();
		expect(agent.tasks).toStrictEqual([{ id: task.id, titolo: "Task", fase: "fatto" }]);
		expect(agent.istruzioni).toBe("Sei Giulia.");
		const t = (await request("GET", `${tasksUrl}/${task.id}`)).json();
		assert.equal(t.agente, "Giulia");
		assert.equal(t.creatoDa, "Giulia");
		assert.equal(t.richiesta, "Chiedi a @Giulia di guardare.");
		assert.equal((await request("GET", `${tasksUrl}/${altro.id}`)).json().agente, "");
		expect((await request("GET", aziendaUrl)).json().obiettivi[0]).toMatchObject({
			responsabile: "Giulia",
			destinatari: ["Giulia"]
		});

		// Il nuovo nome è sotto l'organizzazione, per chi sta ad ascoltare.
		expect(visti("ai.agent.changed")).toEqual(
			expect.arrayContaining([
				{ orgId: ORG, nome: "Sofia" },
				{ orgId: ORG, nome: "Giulia" }
			])
		);
		expect(visti("ai.task.changed")).toStrictEqual([{ orgId: ORG, id: task.id }]);
		expect(visti("ai.documenti.changed")).toStrictEqual([{ orgId: ORG }]);
		expect(visti("ai.cervello.changed")).toStrictEqual([{ orgId: ORG }]);
		expect(visti("ai.org.changed")).toStrictEqual([{ id: ORG }]);
	});

	test("documenti/indice.md si riscrive: l'autore nuovo, non il vecchio", async () => {
		const { id } = await org("db-documenti.create", {
			orgId: ORG,
			titolo: "Analisi",
			file: "analisi.md",
			formato: "md",
			autore: "Sofia",
			autoreTipo: "dipendente",
			creato: Date.UTC(2026, 10, 18, 10),
			modificato: Date.UTC(2026, 10, 18, 10),
			modificatoDa: "Sofia"
		});
		// L'indice di prima, scritto con il nome vecchio.
		await call("documenti.riscriviIndice", { orgId: ORG });
		const indice = path.join(documentiDir(ORGS_DIR, ORG), "indice.md");
		expect(fs.readFileSync(indice, "utf8")).toContain(`file: ${id}/analisi.md`);
		expect(fs.readFileSync(indice, "utf8")).toContain("autore: Sofia");
		eventi.length = 0;

		assert.equal((await rinomina("Sofia", "Giulia")).status, 200);
		const dopo = fs.readFileSync(indice, "utf8");
		expect(dopo).toContain("autore: Giulia");
		expect(dopo).not.toContain("autore: Sofia");
		// Un solo annuncio dei documenti, quello dell'archivio.
		expect(visti("ai.documenti.changed")).toStrictEqual([{ orgId: ORG }]);
	});

	test("ogni rifiuto col suo testo, e nulla cambia", async () => {
		await addAgent("Marco");
		const casi = [
			["", 400, "Nome non valido: solo lettere, cifre, - e _, al più 40"],
			["due parole", 400, "Nome non valido: solo lettere, cifre, - e _, al più 40"],
			["x".repeat(41), 400, "Nome non valido: solo lettere, cifre, - e _, al più 40"],
			["Alessandro", 400, "Il nome Alessandro è riservato"],
			["ALESSANDRO", 400, "Il nome Alessandro è riservato"],
			["Marco", 409, "Esiste già un agente con questo nome"],
			["marco", 409, "Esiste già un agente con questo nome"],
			["Sofia", 400, "È già il suo nome"]
		];
		for (const [nuovo, status, error] of casi) {
			const r = await rinomina("Sofia", nuovo);
			assert.equal(r.status, status, nuovo);
			expect(r.json()).toStrictEqual({ error });
		}
		assert.equal((await rinomina("Sofia", undefined)).status, 400);
		assert.equal((await rinomina("Sofia", 7)).status, 400);
		assert.equal((await request("GET", `${agentsUrl}/Sofia`)).status, 200);
		expect(visti("ai.agent.changed")).toStrictEqual([]);
	});

	test("il nome di una persona dell'organizzazione è rifiutato", async () => {
		// Il proprietario si chiama «Alessandro»: gli altri nomi di persona
		// stanno in ruoli.spec, dove ci sono le iscrizioni.
		const r = await rinomina("Sofia", "alessandro");
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Il nome Alessandro è riservato" });
	});

	test("cambiare solo le maiuscole è ammesso", async () => {
		const task = await addTask();
		const r = await rinomina("Sofia", "SOFIA");
		assert.equal(r.status, 200);
		assert.equal(r.json().nome, "SOFIA");
		assert.equal((await request("GET", `${agentsUrl}/Sofia`)).status, 404);
		assert.equal((await request("GET", `${tasksUrl}/${task.id}`)).json().agente, "SOFIA");
	});

	test("un dipendente che non c'è: 404", async () => {
		const r = await rinomina("Nessuno", "Giulia");
		assert.equal(r.status, 404);
	});

	test("con un giro in corso: 409, e il nome resta", async () => {
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
		await waitFor(() => pending.length > 0);
		const r = await rinomina("Sofia", "Giulia");
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({
			error: "Sofia sta lavorando: rinominalo quando ha finito il giro"
		});
		assert.equal((await request("GET", `${agentsUrl}/Sofia`)).status, 200);
		assert.equal((await request("GET", `${agentsUrl}/Giulia`)).status, 404);
	});

	test("in coda ma non in corso: 409 come per uno in corso", async () => {
		for (const nome of ["Marco", "Luca"]) {
			await addAgent(nome, { skill: [] });
			await request("POST", tasksUrl, { titolo: "lavora", agente: nome });
		}
		await waitFor(() => pending.length === 2);
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
		assert.equal((await sofia()).stato, "in-coda");
		const r = await rinomina("Sofia", "Giulia");
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({
			error: "Sofia sta lavorando: rinominalo quando ha finito il giro"
		});
	});

	test("finito il giro si può rinominare", async () => {
		await request("POST", tasksUrl, { titolo: "analizza", agente: "Sofia" });
		await release();
		assert.equal((await rinomina("Sofia", "Giulia")).status, 200);
	});

	test("un salvataggio degli obiettivi insieme alla rinomina non riporta il vecchio nome", async () => {
		const put = await request("PUT", aziendaUrl, {
			missione: "",
			obiettivi: [{ titolo: "Visitatori", responsabile: "Sofia", destinatari: ["Sofia"] }]
		});
		const [ob] = put.json().obiettivi;
		const salva = (titolo, nome) =>
			request("PUT", aziendaUrl, {
				missione: "",
				obiettivi: [{ ...ob, titolo, responsabile: nome, destinatari: [nome] }]
			});
		// Prima il salvataggio, prima la rinomina: nell'uno e nell'altro caso
		// il responsabile finisce col nome nuovo (o il salvataggio, che porta
		// ancora il nome vecchio, è rifiutato).
		for (const [i, [nome, nuovo]] of [
			["Sofia", "Giulia"],
			["Giulia", "Sara"]
		].entries()) {
			const [a, b] =
				i === 0
					? await Promise.all([salva("Uno", nome), rinomina(nome, nuovo)])
					: await Promise.all([rinomina(nome, nuovo), salva("Due", nome)]);
			assert.ok([200, 400].includes(a.status));
			assert.ok([200, 400].includes(b.status));
			const [dopo] = (await request("GET", aziendaUrl)).json().obiettivi;
			expect(dopo.responsabile).toBe(nuovo);
			expect(dopo.destinatari).toStrictEqual([nuovo]);
		}
	});

	test("un tentativo segnato dal flusso insieme alla rinomina non riporta il vecchio nome", async () => {
		const put = await request("PUT", aziendaUrl, {
			missione: "",
			obiettivi: [{ titolo: "Uno", responsabile: "Sofia", destinatari: ["Sofia"] }]
		});
		const [ob] = put.json().obiettivi;
		// segnaTentativo sta solo nella coda degli obiettivi (arriva dal flusso dei
		// task): è lui che leggerebbe il nome vecchio e lo riscriverebbe.
		const at = "2026-11-18T10:00:00.000Z";
		const [, r] = await Promise.all([
			Promise.all(
				Array.from({ length: 20 }, () =>
					call("orgs.segnaTentativo", { orgId: ORG, id: ob.id, at })
				)
			),
			rinomina("Sofia", "Giulia")
		]);
		assert.equal(r.status, 200, r.text);
		const [dopo] = (await request("GET", aziendaUrl)).json().obiettivi;
		expect(dopo.responsabile).toBe("Giulia");
		expect(dopo.destinatari).toStrictEqual(["Giulia"]);
		expect(dopo.ultimoTentativo).toBe(at);
	});

	test("una rinomina non cambia da quando un obiettivo è in scadenza", async () => {
		const put = await request("PUT", aziendaUrl, {
			missione: "",
			obiettivi: [{ titolo: "Uno", responsabile: "Sofia", cadenza: "settimanale" }]
		});
		const prima = put.json().obiettivi[0].idoneoDal;
		assert.notEqual(prima, "");
		assert.equal((await rinomina("Sofia", "Giulia")).status, 200);
		const [dopo] = (await request("GET", aziendaUrl)).json().obiettivi;
		expect(dopo.responsabile).toBe("Giulia");
		expect(dopo.idoneoDal).toBe(prima);
	});
});
