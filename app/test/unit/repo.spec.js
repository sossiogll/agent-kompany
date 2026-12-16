"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-repo-db-");
const services = dbServices();
const { createRepo } = require("../../lib/repo");
const { orgDbPath } = require("../../lib/paths");
const { taskDir } = require("../../lib/store");

const NOW = new Date("2026-11-09T10:00:00Z");

let root;
let broker;
let repo;

const call = (action, params, opts) => broker.call(action, params, opts);

function notFound(message) {
	return error => error.code === "ENOTFOUND" && error.message === message;
}

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	// Le cartelle delle organizzazioni, come nel programma: orgs/ nella cartella dati.
	root = path.join(data.dir, "orgs");
	fs.mkdirSync(root, { recursive: true });
	await seedOrg(call, {
		read: ["website"],
		domains: ["qrevely.com"],
		plugin: "claude-seo",
		agents: [
			{
				nome: "Sofia",
				ruolo: "SEO e GEO",
				plugins: ["claude-seo"],
				skill: ["claude-seo:seo-audit"],
				istruzioni: "Sei Sofia."
			}
		]
	});
	repo = createRepo({ aiRoot: root, call });
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

// Il plugin vecchio dell'organizzazione resta nella colonna ma non si legge.
test("getOrg senza il plugin; un'organizzazione mancante non è trovata", async () => {
	expect(await repo.getOrg("qrevely")).toStrictEqual({
		id: "qrevely",
		name: "QRevely",
		read: ["website"],
		domains: ["qrevely.com"],
		credentials: []
	});
	// Senza la sua cartella l'organizzazione la rifiuta il servizio dati.
	await assert.rejects(repo.getOrg("altra"), {
		code: 404,
		message: "Organizzazione non trovata: altra"
	});
	await assert.rejects(repo.getOrg("../../etc"), notFound("Organizzazione non trovato"));
	expect(await repo.listOrgs()).toStrictEqual([{ id: "qrevely", name: "QRevely" }]);
});

test("listAgents: le istruzioni diventano body, con plugin e skill", async () => {
	expect(await repo.listAgents("qrevely")).toStrictEqual([
		{
			nome: "Sofia",
			ruolo: "SEO e GEO",
			plugins: ["claude-seo"],
			skill: ["claude-seo:seo-audit"],
			fornitore: "claude",
			modello: "",
			sviluppo: false,
			body: "Sei Sofia.",
			attivo: true,
			rispondeA: "",
			avviaDaSe: false,
			permessi: {
				ricerca: true,
				letturaWeb: true,
				domini: [],
				browser: { attivo: false, siti: [] },
				cartelle: [],
				sitiLocali: [],
				credenziali: [],
				pubblicazioni: false
			}
		}
	]);
});

test("getFornitori e setFornitore: di base Claude sì e GPT no; una scelta non tocca l'altra", async () => {
	expect(await repo.getFornitori("qrevely")).toStrictEqual({
		claude: { usabile: true },
		codex: { usabile: false }
	});
	await repo.setFornitore("qrevely", "codex", true);
	await repo.setFornitore("qrevely", "claude", false);
	expect(await repo.getFornitori("qrevely")).toStrictEqual({
		claude: { usabile: false },
		codex: { usabile: true }
	});
	await assert.rejects(repo.getFornitori("altra"), /Organizzazione non trovata/);
	// getOrg resta com'era: le AI si leggono a parte.
	assert.equal((await repo.getOrg("qrevely")).fornitori, undefined);
});

test("createTask: id con data e slug, titolo senza tag, cartelle e nessun task.md", async () => {
	const t = await repo.createTask(
		"qrevely",
		{ richiesta: "@Sofia Analisi SEO di qrevely.com", agente: "Sofia" },
		NOW
	);
	assert.equal(t.id, "2026-11-09-analisi-seo-di-qrevely-com");
	assert.equal(t.titolo, "Analisi SEO di qrevely.com");
	assert.equal(t.fase, "da-fare");
	const dir = taskDir(root, "qrevely", t.id);
	assert.ok(fs.existsSync(path.join(dir, "work")));
	assert.ok(fs.existsSync(path.join(dir, "deliverables")));
	assert.ok(!fs.existsSync(path.join(dir, "task.md")));
	expect(await repo.getTask("qrevely", t.id)).toStrictEqual(t);
});

test("createTask: l'autore è «Alessandro» e lo sviluppo è vuoto, se non detto altrimenti", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	assert.equal(t.creatoDa, "Alessandro");
	assert.equal(t.sviluppo, null);
	const other = await repo.createTask("qrevely", { richiesta: "Altro", creatoDa: "Luca" }, NOW);
	assert.equal(other.creatoDa, "Luca");
	const read = await repo.getTask("qrevely", t.id);
	assert.equal(read.creatoDa, "Alessandro");
	assert.equal(read.sviluppo, null);
});

// null vuol dire «di prima dell'archivio»: la migrazione dei documenti prende
// solo quelli, un task nuovo nasce con la lista vuota.
test("createTask: documentiImportati nasce vuoto, non null", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	const [row] = await forOrg(call, "qrevely")("db-tasks.find", { query: { id: t.id } });
	expect(row.documentiImportati).toStrictEqual([]);
});

// archiviato: il task è già passato per l'archivio dei documenti; null in
// documentiImportati (un task di prima, mai importato) vuol dire di no.
test("getTask: archiviato è falso con documentiImportati null, vero con una lista", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	assert.equal(t.archiviato, true);
	assert.equal((await repo.getTask("qrevely", t.id)).archiviato, true);
	// Un task di prima: la riga senza documentiImportati, che resta null.
	const org = forOrg(call, "qrevely");
	await org("db-tasks.create", {
		id: "2026-10-01-di-prima",
		orgId: "qrevely",
		titolo: "Di prima",
		agente: "Sofia",
		fase: "fatto"
	});
	const [prima] = await org("db-tasks.find", { query: { id: "2026-10-01-di-prima" } });
	assert.equal(prima.documentiImportati, null);
	assert.equal((await repo.getTask("qrevely", "2026-10-01-di-prima")).archiviato, false);
	await org("db-tasks.update", { id: "2026-10-01-di-prima", documentiImportati: [] });
	assert.equal((await repo.getTask("qrevely", "2026-10-01-di-prima")).archiviato, true);
	const listed = await repo.listTasks("qrevely");
	assert.deepEqual(
		listed.map(task => [task.id, task.archiviato]).sort(),
		[
			["2026-10-01-di-prima", true],
			[t.id, true]
		].sort()
	);
});

// Un .md confermato rimasto in deliverables/ senza entrare nell'archivio
// (importazione fallita): la bacheca lo mostra fra i «Non archiviati».
test("getTask: consegnatiFuori, i .md confermati che l'archivio non ha importato", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	expect(t.consegnatiFuori).toStrictEqual([]);
	const org = forOrg(call, "qrevely");
	await org("db-tasks.update", {
		id: t.id,
		fase: "fatto",
		documenti: [
			{ file: "01-a.md", titolo: "Primo", scelto: true },
			{ file: "02-b.md", titolo: "Secondo", scelto: true },
			{ file: "03-c.md", titolo: "Scartato", scelto: false }
		],
		documentiImportati: [{ origine: "consegna/01-a.md", impronta: "x", documentoId: 1 }]
	});
	const deliverables = path.join(taskDir(root, "qrevely", t.id), "deliverables");
	for (const file of ["01-a.md", "02-b.md", "03-c.md", "riassunto.md"])
		fs.writeFileSync(path.join(deliverables, file), "# x\n");
	const letto = await repo.getTask("qrevely", t.id);
	expect(letto.consegnatiFuori).toStrictEqual(["02-b.md"]);
	// Anche nell'elenco dei task.
	const [elencato] = (await repo.listTasks("qrevely")).filter(task => task.id === t.id);
	expect(elencato.consegnatiFuori).toStrictEqual(["02-b.md"]);
	// Un task mai passato per l'archivio mostra già tutti i consegnati: nessuno «fuori».
	await org("db-tasks.create", {
		id: "2026-10-01-di-prima",
		orgId: "qrevely",
		titolo: "Di prima",
		agente: "Sofia",
		fase: "fatto",
		documenti: [{ file: "01-a.md", titolo: "Primo", scelto: true }]
	});
	const prima = path.join(taskDir(root, "qrevely", "2026-10-01-di-prima"), "deliverables");
	fs.mkdirSync(prima, { recursive: true });
	fs.writeFileSync(path.join(prima, "01-a.md"), "# x\n");
	const diPrima = await repo.getTask("qrevely", "2026-10-01-di-prima");
	expect(diPrima.consegnati).toStrictEqual(["01-a.md"]);
	expect(diPrima.consegnatiFuori).toStrictEqual([]);
});

test("createTask: propostoDa vuoto per Alessandro, il nome dell'agente se l'ha proposto lui", async () => {
	const own = await repo.createTask("qrevely", { richiesta: "Mio" }, NOW);
	assert.equal(own.propostoDa, "");
	assert.equal((await repo.getTask("qrevely", own.id)).propostoDa, "");
	const proposed = await repo.createTask(
		"qrevely",
		{ richiesta: "Dal report", creatoDa: "Sofia", propostoDa: "Sofia" },
		NOW
	);
	assert.equal(proposed.propostoDa, "Sofia");
	const read = await repo.getTask("qrevely", proposed.id);
	assert.equal(read.propostoDa, "Sofia");
	assert.equal(read.creatoDa, "Sofia");
});

test("una riga di task scritta prima delle colonne si legge con gli stessi valori", async () => {
	// Colonne nuove su una tabella vecchia: la riga le ha vuote (NULL).
	await forOrg(call, "qrevely")("db-tasks.create", {
		id: "vecchio",
		orgId: "qrevely",
		titolo: "Vecchio"
	});
	const t = await repo.getTask("qrevely", "vecchio");
	assert.equal(t.creatoDa, "Alessandro");
	assert.equal(t.propostoDa, "");
	assert.equal(t.sviluppo, null);
});

test("lo sviluppo del task è un oggetto e si legge com'è", async () => {
	const base = {
		base: "website",
		ramo: "agenti/luca/x",
		commits: [{ sha: "abc1234", titolo: "t" }]
	};
	await forOrg(call, "qrevely")("db-tasks.create", {
		id: "dev",
		orgId: "qrevely",
		titolo: "Dev",
		sviluppo: base
	});
	expect((await repo.getTask("qrevely", "dev")).sviluppo).toStrictEqual(base);
});

test("createTask: stesso titolo nello stesso giorno ha un id diverso", async () => {
	const a = await repo.createTask("qrevely", { richiesta: "Controllo sitemap" }, NOW);
	const b = await repo.createTask("qrevely", { richiesta: "Controllo sitemap" }, NOW);
	const c = await repo.createTask("qrevely", { richiesta: "Controllo sitemap" }, NOW);
	assert.notEqual(a.id, b.id);
	assert.match(b.id, /-2$/);
	assert.match(c.id, /-3$/);
});

test("createTask: un id usato da una cartella di qualunque organizzazione si salta", async () => {
	fs.mkdirSync(path.join(root, "altra", "tasks", "2026-11-09-controllo"), { recursive: true });
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	assert.equal(t.id, "2026-11-09-controllo-2");
});

test("createTask: un id usato nel database da un'altra organizzazione si salta", async () => {
	await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
	const a = await repo.createTask("altra", { richiesta: "Controllo" }, NOW);
	const b = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	assert.equal(a.id, "2026-11-09-controllo");
	assert.equal(b.id, "2026-11-09-controllo-2");
});

test("createTask: una richiesta di soli simboli ha comunque un id valido", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "???" }, NOW);
	assert.equal(t.id, "2026-11-09-task");
});

test("saveTask conserva le caselle dei documenti e il testo", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" });
	t.documenti = [
		{ file: "01-a.md", titolo: "Primo", scelto: true },
		{ file: "02-b.md", titolo: "Secondo — con trattino", scelto: false }
	];
	t.trovato = "Due problemi\n\n## Dettaglio finto";
	await repo.saveTask("qrevely", t);
	const riletto = await repo.getTask("qrevely", t.id);
	expect(riletto.documenti).toStrictEqual(t.documenti);
	assert.equal(riletto.trovato, t.trovato);
});

test("un errore su più righe resta su una riga", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" });
	t.errore = "prima\nseconda";
	await repo.saveTask("qrevely", t);
	assert.equal((await repo.getTask("qrevely", t.id)).errore, "prima seconda");
});

test("getTask: id con ../ o task di un'altra organizzazione non trovati", async () => {
	await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
	const t = await repo.createTask("altra", { richiesta: "Controllo" });
	await assert.rejects(repo.getTask("qrevely", t.id), notFound("Task non trovato"));
	await assert.rejects(repo.getTask("qrevely", "../../etc"), notFound("Task non trovato"));
	expect((await repo.listTasks("qrevely")).map(x => x.id)).toStrictEqual([]);
	expect((await repo.listTasks("altra")).map(x => x.id)).toStrictEqual([t.id]);
});

test("listTasks in ordine di creazione, consegnati dalla cartella", async () => {
	const b = await repo.createTask("qrevely", { richiesta: "B" }, new Date("2026-11-09T11:00Z"));
	const a = await repo.createTask("qrevely", { richiesta: "A" }, new Date("2026-11-09T10:00Z"));
	fs.writeFileSync(path.join(taskDir(root, "qrevely", a.id), "deliverables", "01-a.md"), "x");
	const tasks = await repo.listTasks("qrevely");
	expect(tasks.map(x => x.id)).toStrictEqual([a.id, b.id]);
	expect(tasks[0].consegnati).toStrictEqual(["01-a.md"]);
});

test("createTask e saveTask annunciano ai.task.changed", async () => {
	const events = [];
	const announcing = createRepo({
		aiRoot: root,
		call,
		emit: (name, payload) => events.push({ name, payload })
	});
	const t = await announcing.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	await announcing.saveTask("qrevely", { ...t, note: "x" });
	const changed = { name: "ai.task.changed", payload: { orgId: "qrevely", id: t.id } };
	expect(events).toStrictEqual([changed, changed]);
});

test("listRuns: i giri del task in ordine, con le loro voci", async () => {
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	const base = { taskId: t.id, agente: "Sofia", sessione: "s" };
	const second = await repo.createRun("qrevely", { ...base, phase: "consegna", startedAt: 2000 });
	const first = await repo.createRun("qrevely", { ...base, phase: "analisi", startedAt: 1000 });
	const voce = (runId, at, text) => ({
		runId,
		orgId: "qrevely",
		taskId: t.id,
		agente: "Sofia",
		at,
		kind: "tool",
		text
	});
	await repo.addActivity(voce(first, 1100, "uno"));
	await repo.addActivity(voce(first, 1100, "due"));
	await repo.addActivity(voce(second, 2100, "tre"));
	await repo.closeRun("qrevely", first, {
		endedAt: 1500,
		ok: true,
		errore: "",
		costUsd: 4.47,
		steps: 2
	});

	expect(await repo.listRuns("qrevely", t.id)).toStrictEqual([
		{
			id: first,
			phase: "analisi",
			startedAt: 1000,
			endedAt: 1500,
			ok: true,
			errore: "",
			costUsd: 4.47,
			steps: 2,
			voci: [
				{ at: 1100, kind: "tool", text: "uno" },
				{ at: 1100, kind: "tool", text: "due" }
			]
		},
		{
			id: second,
			phase: "consegna",
			startedAt: 2000,
			endedAt: null,
			ok: null,
			errore: "",
			costUsd: null,
			steps: 0,
			voci: [{ at: 2100, kind: "tool", text: "tre" }]
		}
	]);
	assert.equal(await repo.taskCost("qrevely", t.id), 4.47);
	assert.equal(await repo.taskCost("qrevely", "2026-01-01-nessuno"), null);
});

test("dashboard: 14 giorni di spesa e giri sul fuso di Roma, e il mese", async () => {
	await seedOrg(call, { id: "altra", name: "Altra" });
	const t = await repo.createTask("qrevely", { richiesta: "Controllo" }, NOW);
	const run = async (orgId, startedAt, close) => {
		const id = await repo.createRun(orgId, {
			taskId: t.id,
			agente: "Sofia",
			phase: "analisi",
			sessione: "s",
			startedAt
		});
		if (close) await repo.closeRun(orgId, id, { errore: "", steps: 3, ...close });
	};
	const at = iso => Date.parse(iso);
	// Il 9 novembre alle 00:30 di Roma è ancora l'8 alle 23:30 UTC.
	await run("qrevely", at("2026-11-08T23:30:00Z"), {
		endedAt: at("2026-11-08T23:40:00Z"),
		ok: true,
		costUsd: 1.5
	});
	await run("qrevely", at("2026-11-09T09:00:00Z"), {
		endedAt: at("2026-11-09T09:20:00Z"),
		ok: false,
		costUsd: 0.25
	});
	await run("qrevely", at("2026-11-03T10:00:00Z"), {
		endedAt: at("2026-11-03T10:30:00Z"),
		ok: true,
		costUsd: 2
	});
	// Ancora in corso: conta come giro, non nella durata né nella spesa.
	await run("qrevely", at("2026-11-09T09:50:00Z"));
	// Importato dai file di prima: inizio e fine uguali, fuori dalla durata media.
	await run("qrevely", at("2026-11-02T10:00:00Z"), {
		endedAt: at("2026-11-02T10:00:00Z"),
		ok: true,
		costUsd: 0,
		steps: 0
	});
	// Fuori dalla finestra di 14 giorni e dal mese.
	await run("qrevely", at("2026-10-20T10:00:00Z"), {
		endedAt: at("2026-10-20T10:10:00Z"),
		ok: true,
		costUsd: 9
	});
	// Un'altra organizzazione non conta.
	await run("altra", at("2026-11-09T08:00:00Z"), {
		endedAt: at("2026-11-09T08:10:00Z"),
		ok: true,
		costUsd: 7
	});

	const d = await repo.dashboard("qrevely", NOW.getTime());
	assert.equal(d.giorni.length, 14);
	expect(d.giorni[0]).toStrictEqual({ giorno: "2026-10-27", costo: 0, giri: 0 });
	expect(d.giorni.at(-1)).toStrictEqual({ giorno: "2026-11-09", costo: 1.75, giri: 3 });
	expect(d.giorni.find(g => g.giorno === "2026-11-03")).toStrictEqual({
		giorno: "2026-11-03",
		costo: 2,
		giri: 1
	});
	expect(d.mese).toStrictEqual({
		costo: 3.75,
		giri: 5,
		errori: 1,
		passi: 9,
		durataMedia: 20 * 60 * 1000
	});
});

test("dashboard: senza giri, tutto a zero e la durata media nulla", async () => {
	const d = await repo.dashboard("qrevely", NOW.getTime());
	assert.ok(d.giorni.every(g => g.costo === 0 && g.giri === 0));
	expect(d.mese).toStrictEqual({ costo: 0, giri: 0, errori: 0, passi: 0, durataMedia: null });
});

describe("un database per organizzazione", () => {
	const UGUALE = "2026-11-13-uguale";

	// Lo stesso id in due organizzazioni, come può lasciarlo il passaggio dal
	// database unico: righe e cartelle di ognuna.
	async function sameIdInBoth() {
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		for (const [orgId, titolo] of [
			["qrevely", "di qrevely"],
			["altra", "di altra"]
		]) {
			await forOrg(call, orgId)("db-tasks.create", {
				id: UGUALE,
				orgId,
				titolo,
				agente: "Sofia",
				fase: "da-fare",
				creato: NOW.toISOString(),
				richiesta: titolo
			});
			fs.mkdirSync(path.join(taskDir(root, orgId, UGUALE), "work"), { recursive: true });
		}
	}

	test("due organizzazioni con lo stesso id di task restano separate", async () => {
		await sameIdInBoth();
		const mio = await repo.getTask("qrevely", UGUALE);
		await repo.saveTask("qrevely", { ...mio, note: "solo qui", errore: "rotto" });
		const altro = await repo.getTask("altra", UGUALE);
		assert.equal(altro.titolo, "di altra");
		assert.equal(altro.note, "");
		assert.equal(altro.errore, "");

		// I giri hanno id che si ripetono: chiudere quello di qrevely non tocca l'altro.
		const run = { taskId: UGUALE, agente: "Sofia", phase: "analisi", sessione: "s" };
		const a = await repo.createRun("qrevely", { ...run, startedAt: 1000 });
		const b = await repo.createRun("altra", { ...run, startedAt: 1000 });
		assert.equal(a, b);
		await repo.closeRun("qrevely", a, {
			endedAt: 2000,
			ok: true,
			errore: "",
			costUsd: 1,
			steps: 1
		});
		const [aperto] = await repo.listRuns("altra", UGUALE);
		assert.equal(aperto.endedAt, null);
		assert.equal(await repo.taskCost("altra", UGUALE), null);

		await repo.removeTask("qrevely", UGUALE);
		await assert.rejects(repo.getTask("qrevely", UGUALE), notFound("Task non trovato"));
		expect((await repo.getTask("altra", UGUALE)).titolo).toBe("di altra");
		assert.ok(fs.existsSync(taskDir(root, "altra", UGUALE)));
		assert.ok(!fs.existsSync(taskDir(root, "qrevely", UGUALE)));
	});

	test("createOrg crea cartella, elenco e impostazioni; un id già usato è rifiutato", async () => {
		const altra = {
			id: "altra",
			name: "Altra",
			read: ["website"],
			domains: [],
			credentials: []
		};
		await repo.createOrg(altra);
		assert.ok(fs.statSync(path.join(root, "altra", "tasks")).isDirectory());
		assert.ok(fs.existsSync(orgDbPath("altra")));
		expect(await repo.listOrgs()).toStrictEqual([
			{ id: "altra", name: "Altra" },
			{ id: "qrevely", name: "QRevely" }
		]);
		expect(await repo.getOrg("altra")).toStrictEqual(altra);

		await assert.rejects(repo.createOrg({ ...altra, name: "Altra due" }), { code: "EEXIST" });
		await assert.rejects(repo.createOrg({ ...altra, id: "qrevely" }), { code: "EEXIST" });
		// Una cartella rimasta senza organizzazione tiene l'id occupato.
		fs.mkdirSync(path.join(root, "vecchia"));
		await assert.rejects(repo.createOrg({ ...altra, id: "vecchia" }), { code: "EEXIST" });
		await assert.rejects(repo.createOrg({ ...altra, id: "../fuori" }), {
			code: "ENOTFOUND"
		});
		expect((await repo.listOrgs()).map(org => org.id)).toStrictEqual(["altra", "qrevely"]);
		expect((await repo.getOrg("qrevely")).name).toBe("QRevely");
	});

	test("createOrg: una scrittura fallita toglie quello che ha creato, e si può rifare", async () => {
		// Il database si apre e poi la scrittura fallisce (disco pieno).
		let fail = true;
		const failing = createRepo({
			aiRoot: root,
			call: async (action, params, opts) => {
				if (action === "db-orgs.create" && fail) {
					fail = false;
					await call("db-orgs.count", {}, opts);
					throw new Error("disco pieno");
				}
				return call(action, params, opts);
			}
		});
		const altra = { id: "altra", name: "Altra", read: [], domains: [], credentials: [] };
		await assert.rejects(failing.createOrg(altra), /disco pieno/);
		assert.ok(!fs.existsSync(path.join(root, "altra")));
		expect((await repo.listOrgs()).map(org => org.id)).toStrictEqual(["qrevely"]);

		await failing.createOrg(altra);
		expect(await repo.getOrg("altra")).toStrictEqual(altra);
		// La riga sta nel file nuovo, non in quello tolto.
		assert.ok(fs.existsSync(orgDbPath("altra")));
	});

	test("renameOrg cambia il nome nell'elenco e nell'organizzazione", async () => {
		await repo.renameOrg("qrevely", "QRevely srl");
		expect(await repo.listOrgs()).toStrictEqual([{ id: "qrevely", name: "QRevely srl" }]);
		expect((await repo.getOrg("qrevely")).name).toBe("QRevely srl");
	});

	test("i giri rimasti aperti si chiudono in ogni organizzazione", async () => {
		await sameIdInBoth();
		const run = { taskId: UGUALE, agente: "Sofia", phase: "analisi", sessione: "s" };
		await repo.createRun("qrevely", { ...run, startedAt: 1000 });
		const altra = await repo.createRun("altra", { ...run, startedAt: 1000 });
		// Uno importato con l'esito già scritto: si chiude all'inizio, con il suo esito.
		await forOrg(call, "altra")("db-runs.update", { id: altra, ok: true });
		await repo.closeOpenRuns(5000);
		const [mio] = await repo.listRuns("qrevely", UGUALE);
		expect(mio).toMatchObject({
			endedAt: 5000,
			ok: false,
			errore: "Interrotto: il programma è stato spento"
		});
		const [suo] = await repo.listRuns("altra", UGUALE);
		expect(suo).toMatchObject({ endedAt: 1000, ok: true, errore: "" });
	});

	// Un'organizzazione nell'elenco senza la sua cartella (tolta a mano, un
	// passaggio rifatto male): si salta con un avviso che la nomina, e le
	// altre vanno avanti.
	test("un'organizzazione registrata senza cartella si salta con un avviso", async () => {
		await call("db-organizzazioni.create", { id: "fantasma", name: "Fantasma", createdAt: 1 });
		const avvisi = [];
		const warned = createRepo({ aiRoot: root, call, warn: message => avvisi.push(message) });
		await repo.createRun("qrevely", {
			taskId: "t",
			agente: "Sofia",
			phase: "analisi",
			sessione: "s",
			startedAt: 1
		});

		await warned.closeOpenRuns(5000);
		const [giro] = await warned.listRuns("qrevely", "t");
		expect(giro).toMatchObject({ endedAt: 5000, ok: false });

		const task = await warned.createTask("qrevely", { richiesta: "Nuovo task" }, NOW);
		assert.equal(task.id, "2026-11-09-nuovo-task");

		assert.equal(avvisi.length, 2);
		for (const avviso of avvisi) expect(avviso).toMatch(/organizzazione fantasma saltata/);
		// Il messaggio del servizio dati nomina l'organizzazione.
		await assert.rejects(warned.getOrg("fantasma"), {
			code: 404,
			message: "Organizzazione non trovata: fantasma"
		});
	});
});

describe("l'azienda, i punti e gli obiettivi", () => {
	const obiettivo = (extra = {}) => ({
		id: "ob1",
		titolo: "Più traffico",
		descrizione: "",
		scadenza: "",
		stato: "attivo",
		destinatari: [],
		responsabile: "Sofia",
		traguardo: 50,
		cadenza: "settimanale",
		giorno: "lun",
		idoneoDal: "",
		ultimoTentativo: "",
		...extra
	});

	async function azienda(...obiettivi) {
		await repo.saveAzienda("qrevely", { missione: "Crescere", obiettivi });
	}

	// Un task di punto, come lo crea il programma alla scadenza della cadenza.
	const taskDelPunto = (extra = {}) =>
		repo.createTask(
			"qrevely",
			{
				titolo: "Il punto",
				richiesta: "Fai il punto",
				tipo: "punto",
				obiettivoId: "ob1",
				...extra
			},
			NOW
		);

	test("getAzienda: punti dal più recente, al più 20, con i task proposti", async () => {
		await azienda(obiettivo());
		let ultimo;
		for (let n = 1; n <= 25; n++)
			ultimo = await repo.createPunto(
				"qrevely",
				{
					obiettivoId: "ob1",
					agente: "Sofia",
					valore: n,
					resoconto: `Punto ${n}`,
					taskId: `t${n}`,
					esito: "ok"
				},
				new Date(Date.UTC(2026, 9, 1, 10, n))
			);
		await repo.createTask(
			"qrevely",
			{ titolo: "Prima proposta", richiesta: "a", agente: "Sofia", puntoId: ultimo.id },
			NOW
		);
		await repo.createTask(
			"qrevely",
			{ titolo: "Seconda proposta", richiesta: "b", agente: "Sofia", puntoId: ultimo.id },
			NOW
		);
		await repo.createTask("qrevely", { titolo: "Altro", richiesta: "c" }, NOW);

		const { obiettivi, missione, pausa } = await repo.getAzienda("qrevely", {
			agents: await repo.listAgents("qrevely")
		});
		assert.equal(missione, "Crescere");
		assert.equal(pausa, false);
		const [vista] = obiettivi;
		assert.equal(vista.punti.length, 20);
		assert.equal(vista.punti[0].resoconto, "Punto 25");
		assert.equal(vista.punti[19].resoconto, "Punto 6");
		expect(vista.punti[0]).toStrictEqual({
			id: ultimo.id,
			at: "2026-10-01T10:25:00.000Z",
			agente: "Sofia",
			valore: 25,
			resoconto: "Punto 25",
			esito: "ok",
			taskId: "t25",
			proposti: [
				{
					id: "2026-11-09-prima-proposta",
					titolo: "Prima proposta",
					agente: "Sofia",
					fase: "da-fare"
				},
				{
					id: "2026-11-09-seconda-proposta",
					titolo: "Seconda proposta",
					agente: "Sofia",
					fase: "da-fare"
				}
			]
		});
		expect(vista.punti[1].proposti).toStrictEqual([]);
		expect(vista.ultimo).toStrictEqual({ valore: 25, at: "2026-10-01T10:25:00.000Z" });
		expect(vista).toMatchObject({
			aperto: null,
			prossimo: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/),
			avviso: ""
		});
		// L'obiettivo salvato non porta né l'ultima misura né i punti.
		const salvato = (await repo.readAzienda("qrevely")).obiettivi[0];
		expect(Object.keys(salvato)).toContain("ultimo");
		expect(salvato).not.toHaveProperty("punti");
	});

	test("getAzienda: prossimo, la prossima scadenza degli obiettivi idonei", async () => {
		await azienda(
			obiettivo(),
			obiettivo({ id: "ob2", giorno: "ven" }),
			obiettivo({ id: "ob3", cadenza: "manuale" }),
			obiettivo({ id: "ob4", stato: "in-pausa" }),
			obiettivo({ id: "ob5", responsabile: "" })
		);
		const { obiettivi } = await repo.getAzienda("qrevely", {
			agents: await repo.listAgents("qrevely"),
			now: Date.parse("2026-11-18T10:00:00Z")
		});
		expect(obiettivi.map(o => [o.id, o.prossimo])).toStrictEqual([
			["ob1", "2026-11-23T07:00:00.000Z"],
			["ob2", "2026-11-20T07:00:00.000Z"],
			["ob3", ""],
			["ob4", ""],
			["ob5", ""]
		]);
	});

	test("aperto e avviso per un punto fallito", async () => {
		await azienda(obiettivo());
		const task = await taskDelPunto();
		await repo.saveTask("qrevely", { ...task, fase: "da-fare", errore: "claude non risponde" });
		const [vista] = (
			await repo.getAzienda("qrevely", { agents: await repo.listAgents("qrevely") })
		).obiettivi;
		expect(vista.aperto).toStrictEqual({
			id: task.id,
			fase: "da-fare",
			errore: "claude non risponde"
		});
		assert.equal(
			vista.avviso,
			"Cadenza ferma: il punto del 9 nov non è riuscito, Riprova o Elimina"
		);
	});

	test("aperto: il task di punto più recente non ancora fatto", async () => {
		await azienda(obiettivo());
		const fatto = await taskDelPunto();
		await repo.saveTask("qrevely", { ...fatto, fase: "fatto" });
		const vecchio = await repo.createTask(
			"qrevely",
			{ titolo: "Vecchio", richiesta: "x", tipo: "punto", obiettivoId: "ob1" },
			new Date("2026-11-10T10:00:00Z")
		);
		const nuovo = await repo.createTask(
			"qrevely",
			{ titolo: "Nuovo", richiesta: "x", tipo: "punto", obiettivoId: "ob1" },
			new Date("2026-11-11T10:00:00Z")
		);
		// Un task di punto di un altro obiettivo non conta.
		await repo.createTask(
			"qrevely",
			{ titolo: "Altro", richiesta: "x", tipo: "punto", obiettivoId: "ob2" },
			new Date("2026-11-12T10:00:00Z")
		);
		const [vista] = (
			await repo.getAzienda("qrevely", { agents: await repo.listAgents("qrevely") })
		).obiettivi;
		assert.equal(vista.aperto.id, nuovo.id);
		assert.notEqual(vista.aperto.id, vecchio.id);
		assert.equal(vista.avviso, "");
	});

	test("responsabile disattivato e senza plugin: il punto è saltato", async () => {
		await azienda(obiettivo());
		const sofia = await forOrg(call, "qrevely")("db-agents.find", { query: { nome: "Sofia" } });
		await forOrg(call, "qrevely")("db-agents.update", { id: sofia[0].id, attivo: false });
		let agents = await repo.listAgents("qrevely");
		let [vista] = (await repo.getAzienda("qrevely", { agents })).obiettivi;
		assert.equal(vista.avviso, "Punto saltato: Sofia è disattivato");
		assert.equal(vista.prossimo, "");

		await forOrg(call, "qrevely")("db-agents.update", {
			id: sofia[0].id,
			attivo: true,
			plugins: []
		});
		agents = await repo.listAgents("qrevely");
		[vista] = (await repo.getAzienda("qrevely", { agents })).obiettivi;
		assert.equal(vista.avviso, "Punto saltato: Sofia non ha plugin");
		// Con un avviso la cadenza non gira: nessuna prossima scadenza.
		assert.equal(vista.prossimo, "");

		// Un obiettivo in pausa non salta nulla.
		await azienda(obiettivo({ stato: "in-pausa" }));
		[vista] = (await repo.getAzienda("qrevely", { agents })).obiettivi;
		assert.equal(vista.avviso, "");
	});

	test("un responsabile GPT senza plugin: il punto non è saltato", async () => {
		await azienda(obiettivo());
		const sofia = await forOrg(call, "qrevely")("db-agents.find", { query: { nome: "Sofia" } });
		await forOrg(call, "qrevely")("db-agents.update", {
			id: sofia[0].id,
			plugins: [],
			fornitore: "codex",
			modello: "gpt-6.2-sol"
		});
		const agents = await repo.listAgents("qrevely");
		const [vista] = (await repo.getAzienda("qrevely", { agents })).obiettivi;
		assert.equal(vista.avviso, "");
	});

	test("senza responsabile dopo un punto: la cadenza è ferma", async () => {
		await azienda(obiettivo({ responsabile: "" }));
		let [vista] = (
			await repo.getAzienda("qrevely", { agents: await repo.listAgents("qrevely") })
		).obiettivi;
		// Mai fatto un punto: nessun responsabile è normale.
		assert.equal(vista.avviso, "");
		await repo.createPunto(
			"qrevely",
			{
				obiettivoId: "ob1",
				agente: "Sofia",
				valore: null,
				resoconto: "ok",
				taskId: "t",
				esito: "ok"
			},
			NOW
		);
		[vista] = (
			await repo.getAzienda("qrevely", { agents: await repo.listAgents("qrevely") })
		).obiettivi;
		assert.equal(vista.avviso, "Senza responsabile: la cadenza è ferma");
	});

	test("obiettiviUsati: gli id di punti e task, anche di obiettivi che non ci sono più", async () => {
		await azienda(obiettivo());
		expect(await repo.obiettiviUsati("qrevely")).toStrictEqual([]);
		await repo.createPunto(
			"qrevely",
			{ obiettivoId: "ob-3", agente: "Sofia", resoconto: "r", taskId: "t" },
			NOW
		);
		await repo.createTask(
			"qrevely",
			{ titolo: "Punto", richiesta: "x", tipo: "punto", obiettivoId: "ob-7" },
			NOW
		);
		await repo.createTask("qrevely", { titolo: "Normale", richiesta: "x" }, NOW);
		expect((await repo.obiettiviUsati("qrevely")).sort()).toStrictEqual(["ob-3", "ob-7"]);
	});

	test("readAzienda: ultimo con valore", async () => {
		await azienda(obiettivo(), obiettivo({ id: "ob2", titolo: "Altro" }));
		assert.equal((await repo.readAzienda("qrevely")).obiettivi[0].ultimo, null);
		const punto = (valore, esito, minuto) =>
			repo.createPunto(
				"qrevely",
				{ obiettivoId: "ob1", agente: "Sofia", valore, resoconto: "r", taskId: "t", esito },
				new Date(Date.UTC(2026, 10, 2, 10, minuto))
			);
		await punto(31, "ok", 1);
		await punto(null, "ok", 2);
		// Un punto senza resoconto non conta come misura.
		await punto(99, "senza-resoconto", 3);
		const { obiettivi } = await repo.readAzienda("qrevely");
		expect(obiettivi[0].ultimo).toStrictEqual({ valore: 31, at: "2026-11-02T10:01:00.000Z" });
		assert.equal(obiettivi[1].ultimo, null);
	});

	test("createTask e getTask portano tipo, obiettivoId e puntoId", async () => {
		const normale = await repo.createTask("qrevely", { titolo: "Uno", richiesta: "x" }, NOW);
		expect(await repo.getTask("qrevely", normale.id)).toMatchObject({
			tipo: "",
			obiettivoId: "",
			puntoId: null
		});
		const punto = await taskDelPunto();
		expect(await repo.getTask("qrevely", punto.id)).toMatchObject({
			tipo: "punto",
			obiettivoId: "ob1",
			puntoId: null
		});
	});
});

test("createTask e saveTask: le attese si salvano e si rileggono", async () => {
	const plain = await repo.createTask("qrevely", { richiesta: "Senza" }, NOW);
	assert.deepEqual(plain.attese, []);
	assert.deepEqual((await repo.getTask("qrevely", plain.id)).attese, []);

	const attese = [{ id: "a1", tipo: "condizione", testo: "via libera", fatta: null }];
	const t = await repo.createTask("qrevely", { richiesta: "Con attese", attese }, NOW);
	assert.deepEqual(t.attese, attese);
	assert.deepEqual((await repo.getTask("qrevely", t.id)).attese, attese);

	const fatta = { da: "Alessandro", il: 1000 };
	await repo.saveTask("qrevely", { ...t, attese: [{ ...attese[0], fatta }] });
	assert.deepEqual((await repo.getTask("qrevely", t.id)).attese, [{ ...attese[0], fatta }]);
	// Un salvataggio senza il campo lo lascia com'è.
	const { attese: _tolte, ...senza } = await repo.getTask("qrevely", t.id);
	await repo.saveTask("qrevely", senza);
	assert.deepEqual((await repo.getTask("qrevely", t.id)).attese, [{ ...attese[0], fatta }]);
});

test("getTask: una riga di prima delle attese legge []", async () => {
	const org = forOrg(call, "qrevely");
	await org("db-tasks.create", {
		id: "2026-10-01-di-prima",
		orgId: "qrevely",
		titolo: "Di prima",
		agente: "Sofia",
		fase: "fatto"
	});
	assert.deepEqual((await repo.getTask("qrevely", "2026-10-01-di-prima")).attese, []);
	const listed = await repo.listTasks("qrevely");
	assert.deepEqual(listed.map(task => task.attese), [[]]);
});
