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

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-riepilogo-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const AgentsService = require("../../services/agents.service");
const OrgsService = require("../../services/orgs.service");
const { hashPassword, newToken } = require("../../lib/accesso");
const { ORGS_DIR } = require("../../lib/paths");
const { taskDir } = require("../../lib/store");
const { romeDay } = require("../../lib/attese");

const ACCEDI = { error: "Accedi per continuare" };

let root;
let home;
let broker;
let api;
let port;
let wf;
let hash;
let people;
let fermi;

const call = (action, params, opts) => broker.call(action, params, opts);

// Al posto del runner vero: il giro resta in corso finché la prova non lo
// lascia andare (`fermi`), così un'organizzazione risulta «al lavoro».
const runner = {
	name: "runner",
	actions: {
		async execute(ctx) {
			await new Promise(resolve => fermi.push(resolve));
			const dir = taskDir(ORGS_DIR, ctx.params.org.id, ctx.params.task.id);
			fs.writeFileSync(
				path.join(dir, "work", "proposal.json"),
				JSON.stringify({ summary: "x", documents: [{ file: "01-a.md", title: "A" }] })
			);
			return { ok: true, error: null };
		},
		stopOrg() {},
		releaseOrg() {},
		stopTask() {},
		releaseTask() {}
	}
};

async function startBroker() {
	fermi = [];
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
			routes: [route]
		}
	});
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
}

async function stopBroker() {
	if (!broker.started) return;
	for (const release of fermi.splice(0)) release();
	await wf.idle();
	await broker.stop();
}

async function addPerson(key, nome, { proprietario = false, ruoli = {} } = {}) {
	const id = randomUUID();
	const now = Date.now();
	await call("db-utenti.create", {
		id,
		nome,
		email: `${key}@example.com`,
		password: hash,
		proprietario,
		attivo: true,
		createdAt: now,
		passwordAt: now
	});
	for (const [orgId, ruolo] of Object.entries(ruoli))
		await call("db-iscrizioni.create", { orgId, utenteId: id, ruolo, createdAt: now });
	const { token, hash: sid } = newToken();
	await call("db-sessioni.create", { id: sid, utenteId: id, createdAt: now, usataAt: now });
	return `ai_company_sessione=${token}`;
}

function get(url, cookie) {
	return new Promise((resolve, reject) => {
		const headers = { Host: `127.0.0.1:${port}`, ...(cookie ? { Cookie: cookie } : {}) };
		http
			.get({ host: "127.0.0.1", port, path: url, headers }, res => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", chunk => {
					text += chunk;
				});
				res.on("end", () => resolve({ status: res.statusCode, json: () => JSON.parse(text) }));
			})
			.on("error", reject);
	});
}

const riepilogoOf = async who => {
	const r = await get("/api/riepilogo", people[who]);
	assert.equal(r.status, 200);
	return r.json().orgs;
};

const byId = orgs => Object.fromEntries(orgs.map(org => [org.id, org]));

beforeAll(async () => {
	hash = await hashPassword("password-di-tutti-i-test");
	home = fakePluginHome("ai-company-riepilogo-home-", { "claude-seo": ["seo-audit"] });
});

afterAll(() => {
	fs.rmSync(home, { recursive: true, force: true });
	data.restore();
});

beforeEach(async () => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-riepilogo-")));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(
		path.join(root, "public", "index.html"),
		'<!doctype html><div id="root"></div>'
	);
	await startBroker();
	await seedOrg(call, {
		tasks: [
			{ id: "da-decidere", titolo: "Da decidere", fase: "da-confermare" },
			{ id: "in-errore", titolo: "In errore", fase: "in-lavorazione", errore: "Si è rotto" },
			// Non contano: in coda, già in Da fare.
			{ id: "in-coda", titolo: "In coda", fase: "da-confermare", inCoda: "consegna" },
			{ id: "da-fare", titolo: "Da fare", fase: "da-fare" }
		]
	});
	await seedOrg(call, {
		id: "altra",
		name: "Altra",
		agents: [{ ...SOFIA, nome: "Luca", istruzioni: "Sei Luca." }],
		tasks: [{ id: "altra-decidere", titolo: "Altra da decidere", fase: "da-confermare" }]
	});
	await forOrg(call, "altra")("db-orgs.update", { id: "altra", pausa: true });
	people = {
		paola: await addPerson("paola", "Paola", { proprietario: true }),
		marco: await addPerson("marco", "Marco", { ruoli: { qrevely: "membro" } }),
		lia: await addPerson("lia", "Lia", { ruoli: { altra: "lettore" } }),
		sola: await addPerson("sola", "Sola")
	};
});

afterEach(async () => {
	await stopBroker();
	data.reset();
	fs.rmSync(root, { recursive: true, force: true });
});

test("senza sessione: 401", async () => {
	const r = await get("/api/riepilogo");
	assert.equal(r.status, 401);
	expect(r.json()).toStrictEqual(ACCEDI);
});

test("un membro vede solo la sua organizzazione, con ruolo, task da decidere e in errore", async () => {
	expect(await riepilogoOf("marco")).toStrictEqual([
		{
			id: "qrevely",
			nome: "QRevely",
			ruolo: "membro",
			pausa: false,
			alLavoro: 0,
			daDecidere: [{ id: "da-decidere", titolo: "Da decidere" }],
			inErrore: [{ id: "in-errore", titolo: "In errore" }],
			daPubblicare: []
		}
	]);
});

test("un lettore vede la sua, con la pausa", async () => {
	expect(await riepilogoOf("lia")).toStrictEqual([
		{
			id: "altra",
			nome: "Altra",
			ruolo: "lettore",
			pausa: true,
			alLavoro: 0,
			daDecidere: [{ id: "altra-decidere", titolo: "Altra da decidere" }],
			inErrore: [],
			daPubblicare: []
		}
	]);
});

test("il proprietario le vede tutte, da amministratore", async () => {
	const orgs = await riepilogoOf("paola");
	expect(orgs.map(org => [org.id, org.ruolo])).toStrictEqual([
		["altra", "amministratore"],
		["qrevely", "amministratore"]
	]);
	expect(byId(orgs).qrevely.daDecidere.map(task => task.id)).toStrictEqual(["da-decidere"]);
	expect(byId(orgs).qrevely.inErrore.map(task => task.id)).toStrictEqual(["in-errore"]);
});

test("chi non è in nessuna organizzazione non vede niente", async () => {
	expect(await riepilogoOf("sola")).toStrictEqual([]);
});

test("alLavoro conta i giri partiti dell'organizzazione", async () => {
	const r = await wf.create("qrevely", { titolo: "In corso", agente: "Sofia", fase: "da-fare" });
	for (let i = 0; i < 200 && wf.queueState().running.length === 0; i++)
		await new Promise(resolve => setTimeout(resolve, 10));
	assert.equal(wf.queueState().running.length, 1, r.id);
	// Il giro prepara il prompt (la mappa del cervello compresa) prima di arrivare al
	// runner: se la prova finisce prima, afterEach non ha niente da lasciare andare.
	for (let i = 0; i < 500 && fermi.length === 0; i++)
		await new Promise(resolve => setTimeout(resolve, 10));
	assert.equal(fermi.length, 1, "il giro non è arrivato al runner");
	const orgs = byId(await riepilogoOf("paola"));
	assert.equal(orgs.qrevely.alLavoro, 1);
	assert.equal(orgs.altra.alLavoro, 0);
	assert.equal((await riepilogoOf("lia"))[0].alLavoro, 0);
});

test("un'organizzazione senza la sua cartella si salta, le altre restano", async () => {
	fs.rmSync(path.dirname(require("../../lib/paths").orgDbPath("altra")), {
		recursive: true,
		force: true
	});
	const orgs = await riepilogoOf("paola");
	expect(orgs.map(org => org.id)).toStrictEqual(["qrevely"]);
});

describe("daPubblicare", () => {
	const org = () => forOrg(call, "qrevely");
	const GIORNO = 86_400_000;

	// Un'uscita scritta nel database come la lascia lib/pubblicazioni.
	async function uscita(campagnaId, campi) {
		return org()("db-uscite.create", {
			orgId: "qrevely",
			campagnaId,
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			data: null,
			ora: null,
			testo: "Ciao",
			avvertenze: [],
			pubblicato: null,
			creato: Date.now(),
			modificato: Date.now(),
			...campi
		});
	}

	test("le uscite di oggi e in ritardo non pubblicate; non quelle pubblicate, future o senza data", async () => {
		const { id: campagnaId } = await org()("db-campagne.create", {
			orgId: "qrevely",
			nome: "QR volantini",
			creato: Date.now()
		});
		const oggi = romeDay(Date.now());
		const ieri = romeDay(Date.now() - GIORNO);
		const domani = romeDay(Date.now() + GIORNO);
		const daFare = await uscita(campagnaId, { data: oggi });
		const inRitardo = await uscita(campagnaId, {
			data: ieri,
			ora: "10:30",
			canale: "instagram"
		});
		await uscita(campagnaId, { data: oggi, pubblicato: Date.now(), pubblicatoDa: "Paola" });
		await uscita(campagnaId, { data: domani, ora: "09:00" });
		await uscita(campagnaId, {});
		const orgs = byId(await riepilogoOf("marco"));
		expect(orgs.qrevely.daPubblicare).toStrictEqual([
			{
				id: inRitardo.id,
				campagna: "QR volantini",
				canale: "instagram",
				account: "Pagina QRevely",
				data: ieri,
				ora: "10:30"
			},
			{
				id: daFare.id,
				campagna: "QR volantini",
				canale: "linkedin",
				account: "Pagina QRevely",
				data: oggi,
				ora: null
			}
		]);
		// Segnata pubblicata, esce.
		await org()("db-uscite.update", { id: daFare.id, pubblicato: Date.now() });
		const dopo = byId(await riepilogoOf("paola"));
		expect(dopo.qrevely.daPubblicare.map(u => u.id)).toStrictEqual([inRitardo.id]);
		expect(dopo.altra.daPubblicare).toStrictEqual([]);
	});

	test("una lettura che non riesce lascia daPubblicare vuoto, il resto del riepilogo c'è", async () => {
		const tasks = broker.getLocalService("tasks");
		const vero = tasks.pubblicazioni.daPubblicare;
		tasks.pubblicazioni.daPubblicare = async () => {
			throw new Error("database rotto");
		};
		try {
			const orgs = byId(await riepilogoOf("paola"));
			expect(orgs.qrevely.daPubblicare).toStrictEqual([]);
			expect(orgs.qrevely.daDecidere.map(t => t.id)).toStrictEqual(["da-decidere"]);
		} finally {
			tasks.pubblicazioni.daPubblicare = vero;
		}
	});
});
