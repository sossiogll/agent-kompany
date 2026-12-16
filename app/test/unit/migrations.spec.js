"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg } = require("../helpers/seed");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-migrations-db-");
const services = dbServices();
const AgentsDb = require("../../services/db/agents.service");
const TasksService = require("../../services/tasks.service");
const { orgDbMixin } = require("../../lib/db");
const { orgDbPath } = require("../../lib/paths");
const {
	migrateAgentPermissions,
	migrateDelegaToHierarchy,
	migrateDeliveredDocuments,
	migrateOrgAccessToAgents,
	migratePluginsToAgents,
	migrateTaskProvenance
} = require("../../lib/migrations");
const { PERMESSI_DI_PRIMA, PERMESSI_SPENTI } = require("../../lib/permissions");
const { createArchivio } = require("../../lib/archivio");
const { createRepo } = require("../../lib/repo");

const SOFIA_SKILL = ["seo-audit", "seo-geo", "seo-technical", "seo-content", "seo-google"];

let broker;
const call = (action, params, opts) => broker.call(action, params, opts);

// La tabella degli agenti com'era prima: senza le colonne `plugins` e `permessi`.
function oldAgentsService() {
	const { plugins, permessi, ...fields } = AgentsDb.mixins[0].settings.fields;
	assert.ok(plugins, "il servizio dati degli agenti ha il campo plugins");
	assert.ok(permessi, "il servizio dati degli agenti ha il campo permessi");
	return { name: "db-agents", mixins: [orgDbMixin("agents", fields)] };
}

// Le chiamate ai servizi dati di un'organizzazione.
const org = orgId => forOrg(call, orgId);

// L'organizzazione nell'elenco, con la sua cartella: il suo database si apre.
async function registerOrg(id, name) {
	fs.mkdirSync(path.dirname(orgDbPath(id)), { recursive: true });
	await call("db-organizzazioni.create", { id, name, createdAt: Date.now() });
}

async function startBroker(list) {
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of list) broker.createService(service);
	await broker.start();
}

/**
 * Un database come quello di oggi: l'organizzazione con il suo plugin, gli
 * agenti con le skill senza prefisso e nessuna colonna `plugins`. Poi il
 * broker riparte con i servizi nuovi, che aggiungono la colonna vuota.
 */
async function oldDatabase(orgs) {
	await startBroker(services.map(s => (s.name === "db-agents" ? oldAgentsService() : s)));
	for (const { agents, ...row } of orgs) {
		await registerOrg(row.id, row.name);
		await org(row.id)("db-orgs.create", { read: [], domains: [], credentials: [], ...row });
		for (const agent of agents)
			await org(row.id)("db-agents.create", { orgId: row.id, attivo: true, ...agent });
	}
	await broker.stop();
}

async function agentsOf(orgId) {
	const rows = await org(orgId)("db-agents.find", { query: { orgId }, sort: "nome" });
	return rows.map(({ nome, skill, plugins }) => ({ nome, skill, plugins }));
}

afterEach(async () => {
	await broker?.stop();
	broker = null;
	data.reset();
});

afterAll(() => data.restore());

test("Sofia passa a plugins [claude-seo] con skill prefissate", async () => {
	await oldDatabase([
		{
			id: "qrevely",
			name: "QRevely",
			plugin: "claude-seo",
			agents: [{ nome: "Sofia", ruolo: "SEO", skill: SOFIA_SKILL, istruzioni: "Sei Sofia." }]
		}
	]);
	await startBroker(services);
	assert.equal(await migratePluginsToAgents(call), 1);
	expect(await agentsOf("qrevely")).toStrictEqual([
		{
			nome: "Sofia",
			plugins: ["claude-seo"],
			skill: SOFIA_SKILL.map(name => `claude-seo:${name}`)
		}
	]);
	// Il resto dell'agente e il plugin dell'organizzazione restano.
	const [sofia] = await org("qrevely")("db-agents.find", { query: { nome: "Sofia" } });
	assert.equal(sofia.istruzioni, "Sei Sofia.");
	assert.equal(sofia.attivo, true);
	const [row] = await org("qrevely")("db-orgs.find", { query: { id: "qrevely" } });
	assert.equal(row.plugin, "claude-seo");
});

test("seconda esecuzione non cambia nulla", async () => {
	await oldDatabase([
		{
			id: "qrevely",
			name: "QRevely",
			plugin: "claude-seo",
			agents: [{ nome: "Sofia", skill: ["seo-audit", "claude-seo:seo-geo"] }]
		}
	]);
	await startBroker(services);
	assert.equal(await migratePluginsToAgents(call), 1);
	const first = await agentsOf("qrevely");
	expect(first).toStrictEqual([
		{
			nome: "Sofia",
			plugins: ["claude-seo"],
			skill: ["claude-seo:seo-audit", "claude-seo:seo-geo"]
		}
	]);
	assert.equal(await migratePluginsToAgents(call), 0);
	expect(await agentsOf("qrevely")).toStrictEqual(first);
});

test("org senza plugin → plugins []", async () => {
	await oldDatabase([
		{
			id: "altra",
			name: "Altra",
			agents: [{ nome: "Marco", skill: [] }]
		},
		{
			id: "qrevely",
			name: "QRevely",
			plugin: "claude-seo",
			agents: [{ nome: "Sofia", skill: ["seo-audit"] }]
		}
	]);
	await startBroker(services);
	assert.equal(await migratePluginsToAgents(call), 2);
	expect(await agentsOf("altra")).toStrictEqual([{ nome: "Marco", plugins: [], skill: [] }]);
	expect(await agentsOf("qrevely")).toStrictEqual([
		{ nome: "Sofia", plugins: ["claude-seo"], skill: ["claude-seo:seo-audit"] }
	]);
	assert.equal(await migratePluginsToAgents(call), 0);
});

test("un agente che ha già i suoi plugin non si tocca", async () => {
	await startBroker(services);
	await registerOrg("qrevely", "QRevely");
	await org("qrevely")("db-orgs.create", {
		id: "qrevely",
		name: "QRevely",
		read: [],
		domains: [],
		credentials: [],
		plugin: "claude-seo"
	});
	await org("qrevely")("db-agents.create", {
		orgId: "qrevely",
		nome: "Luca",
		plugins: ["plugin-finto"],
		skill: ["plugin-finto:bozze"],
		attivo: true
	});
	assert.equal(await migratePluginsToAgents(call), 0);
	expect(await agentsOf("qrevely")).toStrictEqual([
		{ nome: "Luca", plugins: ["plugin-finto"], skill: ["plugin-finto:bozze"] }
	]);
});

test("un dipendente GPT senza plugin non riceve quello dell'organizzazione", async () => {
	await startBroker(services);
	await registerOrg("qrevely", "QRevely");
	await org("qrevely")("db-orgs.create", {
		id: "qrevely",
		name: "QRevely",
		read: [],
		domains: [],
		credentials: [],
		plugin: "claude-seo"
	});
	await org("qrevely")("db-agents.create", {
		orgId: "qrevely",
		nome: "Giovanni",
		fornitore: "codex",
		modello: "gpt-6.2-sol",
		plugins: [],
		skill: [],
		attivo: true
	});
	assert.equal(await migratePluginsToAgents(call), 0);
	expect(await agentsOf("qrevely")).toStrictEqual([{ nome: "Giovanni", plugins: [], skill: [] }]);
});

test("all'avvio della bacheca il passaggio è già fatto", async () => {
	await oldDatabase([
		{
			id: "qrevely",
			name: "QRevely",
			plugin: "claude-seo",
			agents: [{ nome: "Sofia", skill: ["seo-audit"] }]
		}
	]);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
	try {
		await startBroker([
			...services,
			{ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } },
			{ name: "runner", actions: { execute: () => ({ ok: false, error: "no" }) } }
		]);
		expect(await agentsOf("qrevely")).toStrictEqual([
			{ nome: "Sofia", plugins: ["claude-seo"], skill: ["claude-seo:seo-audit"] }
		]);
	} finally {
		await broker.stop();
		broker = null;
		fs.rmSync(root, { recursive: true, force: true });
	}
});

async function permessiOf(orgId) {
	const rows = await org(orgId)("db-agents.find", { query: { orgId }, sort: "nome" });
	return rows.map(({ nome, permessi }) => ({ nome, permessi }));
}

describe("permessi degli agenti", () => {
	test("gli agenti di prima ricevono ricerca e lettura web, il resto spento", async () => {
		await oldDatabase([
			{
				id: "qrevely",
				name: "QRevely",
				plugin: "claude-seo",
				agents: [
					{ nome: "Sofia", skill: ["seo-audit"] },
					{ nome: "Marco", skill: [] }
				]
			},
			{ id: "altra", name: "Altra", agents: [{ nome: "Luca", skill: [] }] }
		]);
		await startBroker(services);
		assert.equal(await migrateAgentPermissions(call), 3);
		expect(await permessiOf("qrevely")).toStrictEqual([
			{ nome: "Marco", permessi: PERMESSI_DI_PRIMA },
			{ nome: "Sofia", permessi: PERMESSI_DI_PRIMA }
		]);
		expect(await permessiOf("altra")).toStrictEqual([
			{ nome: "Luca", permessi: PERMESSI_DI_PRIMA }
		]);
		// Il resto dell'agente resta com'era.
		const [sofia] = await org("qrevely")("db-agents.find", { query: { nome: "Sofia" } });
		expect(sofia.skill).toStrictEqual(["seo-audit"]);
		assert.equal(sofia.attivo, true);
		// Una seconda volta non cambia nulla.
		assert.equal(await migrateAgentPermissions(call), 0);
	});

	test("un agente con i suoi permessi non si tocca, anche se tutti spenti", async () => {
		await startBroker(services);
		await registerOrg("qrevely", "QRevely");
		await org("qrevely")("db-orgs.create", {
			id: "qrevely",
			name: "QRevely",
			read: [],
			domains: [],
			credentials: []
		});
		await org("qrevely")("db-agents.create", {
			orgId: "qrevely",
			nome: "Luca",
			plugins: ["plugin-finto"],
			skill: [],
			attivo: true,
			permessi: PERMESSI_SPENTI
		});
		assert.equal(await migrateAgentPermissions(call), 0);
		expect(await permessiOf("qrevely")).toStrictEqual([
			{ nome: "Luca", permessi: PERMESSI_SPENTI }
		]);
	});

	test("all'avvio della bacheca gli agenti di prima hanno già i permessi", async () => {
		await oldDatabase([
			{ id: "qrevely", name: "QRevely", plugin: "claude-seo", agents: [{ nome: "Sofia" }] }
		]);
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
		try {
			await startBroker([
				...services,
				{ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } },
				{ name: "runner", actions: { execute: () => ({ ok: false, error: "no" }) } }
			]);
			expect(await permessiOf("qrevely")).toStrictEqual([
				{ nome: "Sofia", permessi: PERMESSI_DI_PRIMA }
			]);
		} finally {
			await broker.stop();
			broker = null;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("cartelle e credenziali agli agenti", () => {
	test("ogni agente le riceve in lettura, poi l'organizzazione resta senza", async () => {
		await startBroker(services);
		await registerOrg("qrevely", "QRevely");
		await org("qrevely")("db-orgs.create", {
			id: "qrevely",
			name: "QRevely",
			read: ["website", "docs"],
			domains: ["qrevely.com"],
			credentials: ["~/.config/a.json"]
		});
		const leo = {
			...PERMESSI_SPENTI,
			cartelle: [{ percorso: "website", permesso: "scrittura", ramo: "website" }]
		};
		await org("qrevely")("db-agents.create", {
			orgId: "qrevely",
			nome: "Leo",
			plugins: ["plugin-finto"],
			skill: [],
			attivo: true,
			permessi: leo
		});
		await org("qrevely")("db-agents.create", {
			orgId: "qrevely",
			nome: "Sofia",
			plugins: ["plugin-finto"],
			skill: [],
			attivo: true,
			permessi: PERMESSI_DI_PRIMA
		});
		assert.equal(await migrateOrgAccessToAgents(call), 2);
		expect(await permessiOf("qrevely")).toStrictEqual([
			{
				nome: "Leo",
				permessi: {
					...leo,
					cartelle: [
						{
							percorso: "website",
							permesso: "scrittura",
							ramo: "website",
							applica: []
						},
						{ percorso: "docs", permesso: "lettura", ramo: "" }
					],
					credenziali: ["~/.config/a.json"]
				}
			},
			{
				nome: "Sofia",
				permessi: {
					...PERMESSI_DI_PRIMA,
					cartelle: [
						{ percorso: "website", permesso: "lettura", ramo: "" },
						{ percorso: "docs", permesso: "lettura", ramo: "" }
					],
					credenziali: ["~/.config/a.json"]
				}
			}
		]);
		const [row] = await org("qrevely")("db-orgs.find", { query: { id: "qrevely" } });
		expect(row).toMatchObject({ read: [], domains: ["qrevely.com"], credentials: [] });
		// Una seconda volta non cambia nulla.
		assert.equal(await migrateOrgAccessToAgents(call), 0);
	});
});

describe("la delega a mano diventa organigramma", () => {
	const ORG_ROW = { id: "qrevely", name: "QRevely", read: [], domains: [], credentials: [] };
	const SENZA = ({ delega, ...resto }) => resto;

	async function oldAgents() {
		await startBroker(services);
		await registerOrg("qrevely", "QRevely");
		await org("qrevely")("db-orgs.create", ORG_ROW);
		for (const [nome, permessi] of [
			["Sofia", { ...PERMESSI_SPENTI, ricerca: true, delega: ["Leo"] }],
			["Marco", { ...PERMESSI_SPENTI, delega: [] }],
			["Luca", SENZA({ ...PERMESSI_SPENTI })]
		])
			await org("qrevely")("db-agents.create", {
				orgId: "qrevely",
				nome,
				attivo: true,
				permessi
			});
	}

	test("la delega si toglie e lo dice", async () => {
		await oldAgents();
		const warn = jest.fn();
		assert.equal(await migrateDelegaToHierarchy(call, warn), 2);
		expect(await permessiOf("qrevely")).toStrictEqual([
			{ nome: "Luca", permessi: SENZA(PERMESSI_SPENTI) },
			{ nome: "Marco", permessi: SENZA(PERMESSI_SPENTI) },
			{ nome: "Sofia", permessi: { ...SENZA(PERMESSI_SPENTI), ricerca: true } }
		]);
		// Lo dice solo per chi aveva una delega non vuota.
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(
			"Migrazioni: la delega di Sofia (QRevely) è tolta: ora vale l'organigramma"
		);
		// Una seconda volta non cambia nulla.
		assert.equal(await migrateDelegaToHierarchy(call, warn), 0);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	test("all'avvio della bacheca la delega è già tolta", async () => {
		await oldAgents();
		await broker.stop();
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
		try {
			await startBroker([
				...services,
				{ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } },
				{ name: "runner", actions: { execute: () => ({ ok: false, error: "no" }) } }
			]);
			const rows = await permessiOf("qrevely");
			for (const { permessi } of rows) expect(permessi).not.toHaveProperty("delega");
		} finally {
			await broker.stop();
			broker = null;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("provenienza dei task", () => {
	const ORG_ROW = { id: "qrevely", name: "QRevely", read: [], domains: [], credentials: [] };

	async function provenance() {
		const rows = await org("qrevely")("db-tasks.find", {
			query: { orgId: "qrevely" },
			sort: "id"
		});
		return rows.map(({ id, creatoDa, propostoDa }) => ({ id, creatoDa, propostoDa }));
	}

	// I task proposti da un agente prima del campo hanno solo `creatoDa` col suo
	// nome; quelli di Alessandro lo hanno vuoto o «Alessandro».
	async function oldTasks() {
		await startBroker(services);
		await registerOrg("qrevely", "QRevely");
		await org("qrevely")("db-orgs.create", ORG_ROW);
		for (const [id, creatoDa] of [
			["a-vecchio", undefined],
			["b-alessandro", "Alessandro"],
			["c-delegato", "Sofia"]
		])
			await org("qrevely")("db-tasks.create", { id, orgId: "qrevely", titolo: id, creatoDa });
	}

	test("i task proposti da un agente ricevono propostoDa, gli altri restano di Alessandro", async () => {
		await oldTasks();
		assert.equal(await migrateTaskProvenance(call), 1);
		expect(await provenance()).toStrictEqual([
			{ id: "a-vecchio", creatoDa: null, propostoDa: null },
			{ id: "b-alessandro", creatoDa: "Alessandro", propostoDa: null },
			{ id: "c-delegato", creatoDa: "Sofia", propostoDa: "Sofia" }
		]);
		// Una seconda volta non cambia nulla.
		assert.equal(await migrateTaskProvenance(call), 0);
	});

	test("all'avvio della bacheca il task delegato di prima ha già propostoDa", async () => {
		await oldTasks();
		await broker.stop();
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
		try {
			await startBroker([
				...services,
				{ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } },
				{ name: "runner", actions: { execute: () => ({ ok: false, error: "no" }) } }
			]);
			const [row] = await org("qrevely")("db-tasks.find", { query: { id: "c-delegato" } });
			assert.equal(row.propostoDa, "Sofia");
		} finally {
			await broker.stop();
			broker = null;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

// La cartella delle organizzazioni della cartella dati di prova: lì il
// database di ognuna e, nelle prove dei documenti, le cartelle dei task.
const orgsRoot = () => path.dirname(path.dirname(orgDbPath("qrevely")));

describe("documenti consegnati prima dell'archivio", () => {
	const ORG_ROW = { id: "qrevely", name: "QRevely", read: [], domains: [], credentials: [] };
	const UNO = "## Cosa fare\n\nx\n";

	// Un task fatto con un documento consegnato e il riassunto, e uno senza
	// documenti, come li lascia la versione di prima.
	async function oldDeliveries(root) {
		await startBroker(services);
		await registerOrg("qrevely", "QRevely");
		await org("qrevely")("db-orgs.create", ORG_ROW);
		for (const id of ["a-con-documenti", "b-senza"])
			await org("qrevely")("db-tasks.create", {
				id,
				orgId: "qrevely",
				titolo: id,
				agente: "Sofia",
				fase: "fatto",
				documenti: [{ file: "01-a.md", titolo: "Primo", scelto: true }]
			});
		const deliverables = path.join(root, "qrevely", "tasks", "a-con-documenti", "deliverables");
		fs.mkdirSync(deliverables, { recursive: true });
		fs.writeFileSync(path.join(deliverables, "01-a.md"), UNO);
		fs.writeFileSync(path.join(deliverables, "riassunto.md"), "Fatto.\n");
	}

	const documenti = () => org("qrevely")("db-documenti.find", { query: { orgId: "qrevely" } });
	const segnati = async () =>
		Object.fromEntries(
			(await org("qrevely")("db-tasks.find", { query: { orgId: "qrevely" } })).map(t => [
				t.id,
				t.documentiImportati
			])
		);

	test("la migrazione non reimporta un task già segnato", async () => {
		const root = orgsRoot();
		await oldDeliveries(root);
		assert.equal(await migrateDeliveredDocuments(call, root), 1);
		const [doc, ...altri] = await documenti();
		expect(altri).toStrictEqual([]);
		expect(doc).toMatchObject({
			titolo: "Primo",
			origine: "consegna/01-a.md",
			autore: "Sofia",
			taskId: "a-con-documenti"
		});
		const marcati = await segnati();
		assert.equal(marcati["a-con-documenti"].length, 1);
		expect(marcati["b-senza"]).toStrictEqual([]);

		// Una persona elimina il documento; al riavvio non torna.
		const archivio = createArchivio({ aiRoot: root, call });
		await archivio.remove("qrevely", doc.id);
		assert.equal(await migrateDeliveredDocuments(call, root), 0);
		expect(await documenti()).toStrictEqual([]);
	});

	test("i documenti importati portano la data di creazione del task; quelli di prima la ricevono", async () => {
		const root = orgsRoot();
		await oldDeliveries(root);
		const CREATO = "2026-10-01T08:00:00.000Z";
		await org("qrevely")("db-tasks.update", { id: "a-con-documenti", creato: CREATO });
		assert.equal(await migrateDeliveredDocuments(call, root), 1);
		const [doc] = await documenti();
		assert.equal(doc.taskCreato, CREATO);
		// Un documento importato prima di taskCreato, con la voce senza documentoId:
		// all'avvio dopo lo riceve; uno che il task non nomina no.
		await org("qrevely")("db-documenti.update", { id: doc.id, taskCreato: null });
		await org("qrevely")("db-tasks.update", {
			id: "a-con-documenti",
			documentiImportati: [{ origine: doc.origine, impronta: doc.impronta }]
		});
		const estraneo = await org("qrevely")("db-documenti.create", {
			orgId: "qrevely",
			titolo: "Di un task eliminato",
			file: "01-a.md",
			taskId: "a-con-documenti",
			origine: doc.origine,
			impronta: "un'altra"
		});
		assert.equal(await migrateDeliveredDocuments(call, root), 0);
		const dopo = Object.fromEntries((await documenti()).map(d => [d.id, d.taskCreato]));
		assert.equal(dopo[doc.id], CREATO);
		assert.equal(dopo[estraneo.id], null);
	});

	test("un task che non si legge si salta con un avviso, non si segna e gli altri vanno avanti", async () => {
		const root = orgsRoot();
		await oldDeliveries(root);
		const deliverables = path.join(root, "qrevely", "tasks", "a-con-documenti", "deliverables");
		fs.chmodSync(deliverables, 0o000);
		const avvisi = [];
		try {
			assert.equal(
				await migrateDeliveredDocuments(call, root, message => avvisi.push(message)),
				0
			);
		} finally {
			fs.chmodSync(deliverables, 0o755);
		}
		assert.equal(avvisi.length, 1);
		expect(avvisi[0]).toMatch(/a-con-documenti/);
		const marcati = await segnati();
		assert.equal(marcati["a-con-documenti"], null);
		expect(marcati["b-senza"]).toStrictEqual([]);
		// Al prossimo avvio si riprova.
		assert.equal(await migrateDeliveredDocuments(call, root), 1);
	});

	test("un task nato dopo l'archivio con la consegna fallita non si importa; uno di prima sì", async () => {
		const root = orgsRoot();
		await oldDeliveries(root);
		// Un task nuovo la cui consegna non è riuscita: i .md confermati restano in
		// deliverables/ senza essere passati dal controllo.
		const nuovo = await createRepo({ aiRoot: root, call }).createTask("qrevely", {
			titolo: "Consegna fallita",
			agente: "Sofia"
		});
		await org("qrevely")("db-tasks.update", {
			id: nuovo.id,
			fase: "in-lavorazione",
			errore: "01-a.md: manca il titolo «## Dove»",
			documenti: [{ file: "01-a.md", titolo: "Primo", scelto: true }]
		});
		fs.writeFileSync(
			path.join(root, "qrevely", "tasks", nuovo.id, "deliverables", "01-a.md"),
			"incompleto\n"
		);

		assert.equal(await migrateDeliveredDocuments(call, root), 1);
		expect((await documenti()).map(doc => doc.taskId)).toStrictEqual(["a-con-documenti"]);
		expect((await segnati())[nuovo.id]).toStrictEqual([]);
	});

	test("gli avvisi dell'importazione passano a warn; un file saltato apposta non ferma il segno", async () => {
		const root = orgsRoot();
		await oldDeliveries(root);
		const deliverables = path.join(root, "qrevely", "tasks", "a-con-documenti", "deliverables");
		const segreto = path.join(root, "segreto.md");
		fs.writeFileSync(segreto, "segreto\n");
		fs.symlinkSync(segreto, path.join(deliverables, "02-link.md"));
		const avvisi = [];
		assert.equal(
			await migrateDeliveredDocuments(call, root, message => avvisi.push(message)),
			1
		);
		assert.equal(avvisi.length, 1);
		expect(avvisi[0]).toMatch(/a-con-documenti/);
		expect(avvisi[0]).toMatch(/02-link\.md/);
		assert.equal((await segnati())["a-con-documenti"].length, 1);
	});

	test("all'avvio della bacheca i documenti di prima sono nell'archivio", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
		try {
			await oldDeliveries(root);
			await broker.stop();
			await startBroker([
				...services,
				{ ...TasksService, settings: { ...TasksService.settings, aiRoot: root } },
				{ name: "runner", actions: { execute: () => ({ ok: false, error: "no" }) } }
			]);
			const [doc] = await documenti();
			assert.equal(doc.origine, "consegna/01-a.md");
			assert.equal(
				fs.readFileSync(
					path.join(root, "qrevely", "documenti", String(doc.id), "01-a.md"),
					"utf8"
				),
				UNO
			);
		} finally {
			await broker.stop();
			broker = null;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

// Un'organizzazione nell'elenco di sistema.sqlite senza la sua cartella: le
// migrazioni e la partenza la saltano con un avviso che la nomina, le altre
// vanno avanti.
describe("organizzazione registrata senza cartella", () => {
	async function conFantasma() {
		await oldDatabase([
			{ id: "qrevely", name: "QRevely", plugin: "claude-seo", agents: [{ nome: "Sofia" }] }
		]);
		await startBroker(services);
		await call("db-organizzazioni.create", { id: "fantasma", name: "Fantasma", createdAt: 1 });
		await broker.stop();
	}

	test("le migrazioni la saltano con l'avviso e passano alle altre", async () => {
		await conFantasma();
		await startBroker(services);
		const avvisi = [];
		const warn = message => avvisi.push(message);
		assert.equal(await migratePluginsToAgents(call, warn), 1);
		assert.equal(await migrateAgentPermissions(call, warn), 1);
		assert.equal(await migrateTaskProvenance(call, warn), 0);
		assert.equal(await migrateDeliveredDocuments(call, orgsRoot(), warn), 0);
		assert.equal(avvisi.length, 4);
		for (const avviso of avvisi) expect(avviso).toMatch(/fantasma/);
	});

	test("la bacheca parte con l'avviso e crea task nelle altre", async () => {
		await conFantasma();
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-migrations-"));
		try {
			broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
			for (const service of services) broker.createService(service);
			const tasks = broker.createService({
				...TasksService,
				settings: { ...TasksService.settings, aiRoot: root }
			});
			broker.createService({
				name: "runner",
				actions: { execute: () => ({ ok: false, error: "no" }) }
			});
			const warn = jest.spyOn(tasks.logger, "warn");
			await broker.start();
			expect(warn.mock.calls.map(([message]) => message)).toEqual(
				expect.arrayContaining([expect.stringMatching(/fantasma/)])
			);
			const task = await call("tasks.create", { orgId: "qrevely", titolo: "Nuovo" });
			assert.equal(task.titolo, "Nuovo");
		} finally {
			await broker.stop();
			broker = null;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
