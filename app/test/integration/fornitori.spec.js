"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, forOrg, seedOrg } = require("../helpers/seed");
const { fakePluginHome } = require("../helpers/plugins");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-fornitori-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const AgentsService = require("../../services/agents.service");
const OrgsService = require("../../services/orgs.service");
const FornitoriService = require("../../services/fornitori.service");
const { newToken } = require("../../lib/accesso");
const { MODELS } = require("../../lib/models");

// Le AI collegate: i programmi sono finti (nessun giro vero, nessun accesso
// vero letto), la verifica del recinto è sostituita (quella vera consuma la
// quota ChatGPT).

const ORG = "qrevely";
const CODEX_FINTO = path.join(__dirname, "..", "fixtures", "codex-finto.mjs");
const PERMESSI = { error: "Non hai i permessi per questa azione" };
const SPENTO_NEL_MODULO =
	"GPT non è attivo per questa organizzazione: attivalo in Impostazioni → AI collegate";

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

// Un claude finto: risponde a --version e a `auth status`.
function claudeFinto() {
	const file = path.join(tmp("ai-company-claude-"), "claude");
	fs.writeFileSync(
		file,
		`#!/bin/sh
if [ "$1" = "--version" ]; then echo '9.9.9 (Claude Code)'; exit 0; fi
if [ "$1" = "auth" ]; then echo '{"loggedIn":true}'; exit 0; fi
exit 2
`,
		{ mode: 0o755 }
	);
	return file;
}

const ESITO = {
	versione: "0.170.0",
	data: "2026-11-18T09:13:29.829Z",
	esito: "passata",
	note: "99 prove",
	permessiNonApplicati: ["ricerca", "letturaWeb"]
};

function scriviEsito(esito = ESITO) {
	fs.mkdirSync(path.join(data.dir, "fornitori"), { recursive: true });
	fs.writeFileSync(path.join(data.dir, "fornitori", "codex-recinto.json"), JSON.stringify(esito));
}

let broker;
let api;
let port;
let wf;
let fornitoriSvc;
let agentsSvc;
let cookies;
let eventi;
let verifiche;
let chiusura;
let claudeBin;
let home;

const call = (action, params, opts) => broker.call(action, params, opts);
const env = (extra = {}) => ({
	PATH: process.env.PATH,
	HOME: home,
	CLAUDE_BIN: claudeBin,
	CODEX_BIN: CODEX_FINTO,
	...extra
});

// Una persona con il suo ruolo in qrevely, e la sua sessione.
async function persona(nome, ruolo) {
	const id = randomUUID();
	const now = Date.now();
	await call("db-utenti.create", {
		id,
		nome,
		email: `${nome.toLowerCase()}@example.com`,
		password: "x",
		proprietario: false,
		attivo: true,
		createdAt: now,
		passwordAt: now
	});
	await call("db-iscrizioni.create", { orgId: ORG, utenteId: id, ruolo, createdAt: now });
	const { token, hash } = newToken();
	await call("db-sessioni.create", { id: hash, utenteId: id, createdAt: now, usataAt: now });
	return `ai_company_sessione=${token}`;
}

function request(method, url, body, cookie = cookies.proprietario) {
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

async function waitFor(check, ms = 3000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("Attesa scaduta");
		await new Promise(resolve => setTimeout(resolve, 10));
	}
}

const fornitoriUrl = `/api/orgs/${ORG}/fornitori`;
const agentsUrl = `/api/orgs/${ORG}/agents`;
const VERIFICA = "/api/fornitori/codex/verifica-recinto";

beforeEach(async () => {
	claudeBin = claudeFinto();
	home = fakePluginHome("ai-company-fornitori-home-", { "claude-seo": ["seo-audit"] });
	eventi = [];
	verifiche = [];
	chiusura = false;
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	api = broker.createService({
		...ApiService,
		dependencies: ["tasks", "agents", "orgs", "fornitori"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(home, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, aiRoot: home }
	});
	agentsSvc = broker.createService({
		...AgentsService,
		settings: { ...AgentsService.settings, home, env: env() }
	});
	broker.createService({ ...OrgsService, settings: { ...OrgsService.settings, aiRoot: home } });
	// La verifica vera lancerebbe giri veri: qui la sostituisce `verifiche`,
	// che il test chiude quando vuole (scrivendo o no l'esito).
	fornitoriSvc = broker.createService({
		...FornitoriService,
		settings: { ...FornitoriService.settings, env: env() },
		methods: {
			...FornitoriService.methods,
			eseguiVerifica(opzioni) {
				// A prova finita (afterEach) una verifica che arriva adesso, dopo
				// l'elenco dei modelli, si chiude subito.
				if (chiusura) return Promise.resolve({ codice: 1, uscita: "" });
				return new Promise(resolve => verifiche.push({ ...opzioni, fine: resolve }));
			}
		}
	});
	broker.createService({
		name: "runner",
		actions: { execute: () => ({ ok: false, error: "nessun giro in queste prove" }) }
	});
	broker.createService({
		name: "ascolta",
		events: {
			"ai.fornitori.changed"(ctx) {
				eventi.push(ctx.params);
			}
		}
	});
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	await seedOrg(call);
	cookies = {
		proprietario: await ownerCookie(call),
		amministratore: await persona("Anna", "amministratore"),
		membro: await persona("Marco", "membro"),
		lettore: await persona("Lia", "lettore")
	};
});

afterEach(async () => {
	chiusura = true;
	for (const v of verifiche.splice(0)) v.fine({ codice: 1, uscita: "" });
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

describe("GET fornitori: le AI collegate", () => {
	test("Claude e GPT: programma, versione, accesso, modelli; GPT spento di base; l'esito della verifica", async () => {
		scriviEsito();
		const r = await request("GET", fornitoriUrl);
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual([
			{
				id: "claude",
				nome: "Claude",
				programma: claudeBin,
				variabile: "CLAUDE_BIN",
				installato: true,
				versione: "9.9.9",
				accesso: true,
				dettaglio: "Claude Code è pronto",
				modelli: MODELS.map(m => ({ id: m.id, nome: m.label })),
				usabile: true
			},
			{
				id: "codex",
				nome: "GPT",
				programma: CODEX_FINTO,
				variabile: "CODEX_BIN",
				installato: true,
				versione: "0.170.0",
				accesso: true,
				dettaglio: "Codex è pronto",
				modelli: [
					{ id: "gpt-6.2-sol", nome: "GPT-6.2-Sol" },
					{ id: "gpt-6-luna", nome: "GPT-6-Luna" }
				],
				usabile: false,
				recinto: {
					esito: "passata",
					versione: "0.170.0",
					data: "2026-11-18T09:13:29.829Z",
					ok: true,
					motivo: "",
					permessiNonApplicati: ["ricerca", "letturaWeb"],
					inCorso: false,
					ultima: null
				}
			}
		]);
	});

	test("Codex non installato e nessuna verifica: la pagina lo dice, Claude resta com'è", async () => {
		fornitoriSvc.settings.env = env({ CODEX_BIN: "/non/esiste/codex" });
		const r = await request("GET", fornitoriUrl);
		assert.equal(r.status, 200);
		const [claude, gpt] = r.json();
		assert.equal(claude.installato, true);
		expect(gpt).toMatchObject({
			id: "codex",
			programma: null,
			installato: false,
			versione: null,
			accesso: null,
			dettaglio: "Codex non è stato trovato",
			modelli: [],
			recinto: {
				esito: null,
				versione: null,
				data: null,
				ok: false,
				motivo: "Nessuna verifica del recinto di Codex"
			}
		});
	});

	test("verifica fatta per un'altra versione: da rifare", async () => {
		scriviEsito({ ...ESITO, versione: "0.169.0" });
		const [, gpt] = (await request("GET", fornitoriUrl)).json();
		expect(gpt.recinto).toMatchObject({
			esito: "passata",
			versione: "0.169.0",
			ok: false,
			motivo: "Verifica fatta per Codex 0.169.0, installato 0.170.0"
		});
	});

	test("un'organizzazione che non c'è: 404", async () => {
		const r = await request("GET", "/api/orgs/inesistente/fornitori");
		assert.equal(r.status, 404);
	});
});

describe("chi può fare cosa", () => {
	test("lettore e membro: 403 su GET e PUT; amministratore sì; la verifica solo il proprietario", async () => {
		const casi = [
			["lettore", "GET", fornitoriUrl, undefined, 403],
			["membro", "GET", fornitoriUrl, undefined, 403],
			["lettore", "PUT", `${fornitoriUrl}/codex`, { usabile: true }, 403],
			["membro", "PUT", `${fornitoriUrl}/codex`, { usabile: true }, 403],
			["amministratore", "GET", fornitoriUrl, undefined, 200],
			["amministratore", "PUT", `${fornitoriUrl}/codex`, { usabile: true }, 200],
			["amministratore", "GET", "/api/orgs/altra/fornitori", undefined, 403],
			["amministratore", "POST", VERIFICA, undefined, 403],
			["membro", "POST", VERIFICA, undefined, 403],
			["proprietario", "POST", VERIFICA, undefined, 202]
		];
		const visti = [];
		for (const [chi, metodo, url, body] of casi) {
			const r = await request(metodo, url, body, cookies[chi]);
			visti.push([chi, metodo, url, body, r.status]);
			if (r.status === 403) expect(r.json()).toStrictEqual(PERMESSI);
		}
		expect(visti).toStrictEqual(casi);
	});

	test("senza sessione: 401", async () => {
		const r = await request("GET", fornitoriUrl, undefined, "");
		assert.equal(r.status, 401);
	});
});

// Lo stream degli aggiornamenti: il testo ricevuto, finché il test non lo chiude.
function apriStream(cookie) {
	return new Promise((resolve, reject) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { Host: `127.0.0.1:${port}`, Cookie: cookie }
			},
			res => {
				const stream = { text: "", chiudi: () => req.destroy() };
				res.setEncoding("utf8");
				res.on("data", chunk => {
					stream.text += chunk;
				});
				res.on("error", () => {});
				resolve(stream);
			}
		);
		req.on("error", error => (error.code === "ECONNRESET" ? null : reject(error)));
	});
}

describe("l'evento «fornitori» sullo stream", () => {
	test("un'AI accesa arriva a chi vede l'organizzazione; la verifica finita al proprietario", async () => {
		const proprietario = await apriStream(cookies.proprietario);
		const anna = await apriStream(cookies.amministratore);
		try {
			await request("PUT", `${fornitoriUrl}/codex`, { usabile: true });
			const accesa = `event: fornitori\ndata: ${JSON.stringify({ orgId: ORG })}\n\n`;
			await waitFor(() => proprietario.text.includes(accesa) && anna.text.includes(accesa));

			assert.equal((await request("POST", VERIFICA)).status, 202);
			await waitFor(() => verifiche.length === 1);
			verifiche.shift().fine({ codice: 1, uscita: "" });
			await waitFor(() => proprietario.text.includes('"verifica":'));
			assert.match(
				proprietario.text,
				/event: fornitori\ndata: \{"verifica":\{"esito":"non conclusa"/
			);
			assert.doesNotMatch(anna.text, /"verifica":/);
		} finally {
			proprietario.chiudi();
			anna.chiudi();
		}
	});
});

describe("PUT fornitori/:id: usabile dai dipendenti", () => {
	test("si accende e si spegne per l'organizzazione; le altre AI restano come sono", async () => {
		const r = await request("PUT", `${fornitoriUrl}/codex`, { usabile: true });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({ id: "codex", nome: "GPT", usabile: true });
		let lista = (await request("GET", fornitoriUrl)).json();
		expect(lista.map(f => [f.id, f.usabile])).toStrictEqual([
			["claude", true],
			["codex", true]
		]);
		expect(eventi).toStrictEqual([{ orgId: ORG }]);

		await request("PUT", `${fornitoriUrl}/claude`, { usabile: false });
		lista = (await request("GET", fornitoriUrl)).json();
		expect(lista.map(f => [f.id, f.usabile])).toStrictEqual([
			["claude", false],
			["codex", true]
		]);
		const [row] = await forOrg(call, ORG)("db-orgs.find", { query: { id: ORG } });
		expect(row.fornitori).toStrictEqual({
			claude: { usabile: false },
			codex: { usabile: true }
		});
	});

	test("un'AI sconosciuta: 404; usabile non booleano: 400", async () => {
		const sconosciuta = await request("PUT", `${fornitoriUrl}/pippo`, { usabile: true });
		assert.equal(sconosciuta.status, 404);
		const nonBooleano = await request("PUT", `${fornitoriUrl}/codex`, { usabile: "sì" });
		assert.equal(nonBooleano.status, 400);
		expect(nonBooleano.json()).toStrictEqual({ error: "Scegli se l'AI è usabile: sì o no" });
		const lista = (await request("GET", fornitoriUrl)).json();
		assert.equal(lista[1].usabile, false);
	});
});

describe("POST fornitori/codex/verifica-recinto", () => {
	test("lancia lo script per intero (mai --riusa), una alla volta; alla fine l'evento con l'esito", async () => {
		const r = await request("POST", VERIFICA);
		assert.equal(r.status, 202);
		expect(r.json()).toStrictEqual({ avviata: true });
		await waitFor(() => verifiche.length === 1);
		const [v] = verifiche;
		expect(v.args).toStrictEqual([
			path.join(__dirname, "..", "..", "scripts", "verifica-recinto-codex.mjs"),
			"--giri-veri",
			"--scrivi-esito",
			data.dir,
			"--registro",
			path.join(data.dir, "fornitori", "codex-giri-veri.json"),
			// I modelli fissati dalla verifica, che l'account (finto) ha.
			"--modello",
			"gpt-6-luna",
			"--modello-ripresa",
			"gpt-6.2-sol"
		]);
		assert.ok(!v.args.includes("--riusa"));
		assert.equal(v.env.CODEX_BIN, CODEX_FINTO);
		assert.equal(v.env.CODEX_HOME, undefined);
		assert.equal(v.env.CLAUDE_BIN, undefined);
		assert.equal(v.node, process.execPath);

		// Mentre gira: una seconda è rifiutata, e la pagina lo sa.
		const seconda = await request("POST", VERIFICA);
		assert.equal(seconda.status, 409);
		expect(seconda.json()).toStrictEqual({
			error: "C'è già una verifica del recinto in corso: aspetta che finisca"
		});
		let [, gpt] = (await request("GET", fornitoriUrl)).json();
		assert.equal(gpt.recinto.inCorso, true);

		// Lo script scrive l'esito ed esce.
		scriviEsito({ ...ESITO, data: "2026-11-19T08:00:00.000Z" });
		verifiche.shift().fine({ codice: 0, uscita: "Esito: passata\n" });
		await waitFor(() => eventi.length === 1);
		expect(eventi).toStrictEqual([
			{
				verifica: {
					esito: "passata",
					versione: "0.170.0",
					data: "2026-11-19T08:00:00.000Z",
					messaggio: ""
				}
			}
		]);
		[, gpt] = (await request("GET", fornitoriUrl)).json();
		expect(gpt.recinto).toMatchObject({
			esito: "passata",
			data: "2026-11-19T08:00:00.000Z",
			ok: true,
			inCorso: false,
			ultima: { esito: "passata" }
		});
		// Finita, se ne può lanciare un'altra.
		assert.equal((await request("POST", VERIFICA)).status, 202);
	});

	test("senza esito scritto (accesso mancante, prova saltata): «non conclusa», l'esito di prima resta", async () => {
		scriviEsito();
		assert.equal((await request("POST", VERIFICA)).status, 202);
		await waitFor(() => verifiche.length === 1);
		verifiche.shift().fine({
			codice: 1,
			uscita: "Giri veri saltati: la casa Codex di ai-company non ha l'accesso.\nEsito: incompleta\n"
		});
		await waitFor(() => eventi.length === 1);
		const { verifica } = eventi[0];
		assert.equal(verifica.esito, "non conclusa");
		assert.match(verifica.messaggio, /^La verifica non si è conclusa \(uscita 1\): /);
		assert.match(verifica.messaggio, /Esito: incompleta/);
		const [, gpt] = (await request("GET", fornitoriUrl)).json();
		expect(gpt.recinto).toMatchObject({ esito: "passata", ok: true, ultima: verifica });
	});

	test("un node che non è node (l'app per Mac gira col binario di Electron): 400 chiaro e nessuna verifica", async () => {
		for (const finto of ["/Applications/ai-company.app/Contents/MacOS/ai-company", claudeBin]) {
			fornitoriSvc.settings.env = env({ AI_COMPANY_NODE: finto });
			const r = await request("POST", VERIFICA);
			assert.equal(r.status, 400, finto);
			assert.match(
				r.json().error,
				/^La verifica del recinto ha bisogno di node, e il programma non gira con node: indica il percorso di node con AI_COMPANY_NODE .*\(ora: /
			);
		}
		expect(verifiche).toStrictEqual([]);
		// Con il node vero si parte, con quel node.
		fornitoriSvc.settings.env = env({ AI_COMPANY_NODE: process.execPath });
		assert.equal((await request("POST", VERIFICA)).status, 202);
		await waitFor(() => verifiche.length === 1);
		assert.equal(verifiche[0].node, process.execPath);
	});

	test("Codex non trovato: 400 e nessuna verifica", async () => {
		fornitoriSvc.settings.env = env({ CODEX_BIN: "/non/esiste/codex" });
		const r = await request("POST", VERIFICA);
		assert.equal(r.status, 400);
		assert.match(r.json().error, /^Codex non trovato: .*\(CODEX_BIN\)$/);
		expect(verifiche).toStrictEqual([]);
	});
});

describe("il dipendente: AI e modello", () => {
	const gpt = (campi = {}) => ({
		nome: "Giovanni",
		ruolo: "Designer",
		fornitore: "codex",
		modello: "gpt-6.2-sol",
		...campi
	});
	const accendiGpt = () => request("PUT", `${fornitoriUrl}/codex`, { usabile: true });

	test("GPT spento per l'organizzazione: non si sceglie", async () => {
		const r = await request("POST", agentsUrl, gpt());
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: SPENTO_NEL_MODULO });
	});

	test("GPT acceso: il dipendente nasce con fornitore e modello; plugin e skill si ignorano", async () => {
		await accendiGpt();
		const r = await request(
			"POST",
			agentsUrl,
			gpt({ plugins: ["claude-seo"], skill: ["claude-seo:seo-audit"] })
		);
		assert.equal(r.status, 201, JSON.stringify(r.json()));
		expect(r.json()).toMatchObject({
			nome: "Giovanni",
			fornitore: "codex",
			modello: "gpt-6.2-sol",
			plugins: [],
			skill: [],
			sviluppo: false
		});
		// Un dipendente di prima, senza il campo: Claude.
		const sofia = (await request("GET", `${agentsUrl}/Sofia`)).json();
		assert.equal(sofia.fornitore, "claude");
	});

	test("GPT: il modello è libero ma c'è; niente sviluppo; niente permessi che il recinto non applica", async () => {
		await accendiGpt();
		const casi = [
			[gpt({ modello: "" }), "Scegli il modello per GPT"],
			[gpt({ modello: undefined }), "Scegli il modello per GPT"],
			[gpt({ modello: "-c x=y" }), "Modello non valido: -c x=y"],
			[gpt({ sviluppo: true }), "Lo sviluppo per ora è solo con Claude"],
			[
				gpt({ permessi: { ricerca: true } }),
				"Questo permesso non è disponibile con GPT: Ricerca sul web"
			],
			[
				gpt({ permessi: { ricerca: true, letturaWeb: true } }),
				"Questo permesso non è disponibile con GPT: Ricerca sul web\nQuesto permesso non è disponibile con GPT: Lettura di pagine web"
			],
			[gpt({ fornitore: "pippo" }), "AI non valida: pippo"]
		];
		for (const [body, errore] of casi) {
			const r = await request("POST", agentsUrl, body);
			assert.equal(r.status, 400, errore);
			expect(r.json()).toStrictEqual({ error: errore });
		}
		// Un modello che l'elenco non conosce va bene: si scrive a mano.
		const r = await request("POST", agentsUrl, gpt({ modello: "gpt-7-nuovo" }));
		assert.equal(r.status, 201);
		assert.equal(r.json().modello, "gpt-7-nuovo");
	});

	test("i permessi non applicati vengono dall'esito della verifica", async () => {
		await accendiGpt();
		scriviEsito({ ...ESITO, permessiNonApplicati: ["browser"] });
		const ricerca = await request("POST", agentsUrl, gpt({ permessi: { ricerca: true } }));
		assert.equal(ricerca.status, 201);
		const browser = await request(
			"POST",
			agentsUrl,
			gpt({ nome: "Gina", permessi: { browser: { attivo: true } } })
		);
		assert.equal(browser.status, 400);
		expect(browser.json()).toStrictEqual({
			error: "Questo permesso non è disponibile con GPT: Browser"
		});
	});

	test("da Claude a GPT: il modello di Claude non passa, i permessi accesi di prima vanno spenti", async () => {
		await accendiGpt();
		const url = `${agentsUrl}/Sofia`;
		// Sofia è un agente di prima: ricerca e lettura web accese.
		let r = await request("PUT", url, { fornitore: "codex", modello: "gpt-6.2-sol" });
		assert.equal(r.status, 400);
		assert.match(r.json().error, /Ricerca sul web/);
		r = await request("PUT", url, { fornitore: "codex" });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Scegli il modello per GPT" });
		r = await request("PUT", url, {
			fornitore: "codex",
			modello: "gpt-6.2-sol",
			permessi: { ricerca: false, letturaWeb: false }
		});
		assert.equal(r.status, 200, JSON.stringify(r.json()));
		expect(r.json()).toMatchObject({ fornitore: "codex", modello: "gpt-6.2-sol" });

		// Di nuovo Claude: il modello di GPT non vale, torna il predefinito.
		r = await request("PUT", url, { fornitore: "claude" });
		assert.equal(r.status, 200, JSON.stringify(r.json()));
		expect(r.json()).toMatchObject({ fornitore: "claude", modello: "" });
		// Un modello di Claude non va bene per GPT, uno di GPT non va per Claude.
		r = await request("PUT", url, { modello: "gpt-6.2-sol" });
		assert.equal(r.status, 400);
	});

	test("GPT spento dopo: il dipendente si modifica lo stesso, ma non si sceglie di nuovo", async () => {
		await accendiGpt();
		assert.equal((await request("POST", agentsUrl, gpt())).status, 201);
		await request("PUT", `${fornitoriUrl}/codex`, { usabile: false });
		const r = await request("PUT", `${agentsUrl}/Giovanni`, {
			fornitore: "codex",
			ruolo: "Grafico"
		});
		assert.equal(r.status, 200, JSON.stringify(r.json()));
		assert.equal(r.json().ruolo, "Grafico");
		const sofia = await request("PUT", `${agentsUrl}/Sofia`, {
			fornitore: "codex",
			modello: "gpt-6.2-sol",
			permessi: { ricerca: false, letturaWeb: false }
		});
		assert.equal(sofia.status, 400);
		expect(sofia.json()).toStrictEqual({ error: SPENTO_NEL_MODULO });
	});

	test("Codex non installato: GPT non si sceglie", async () => {
		await accendiGpt();
		agentsSvc.settings.env = env({ CODEX_BIN: "/non/esiste/codex" });
		const r = await request("POST", agentsUrl, gpt());
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({
			error: "Codex non trovato: installalo o indica il percorso del programma nelle impostazioni dell'app (CODEX_BIN)"
		});
	});
});

describe("il runner e i programmi delle AI", () => {
	const RunnerService = require("../../services/runner.service");

	async function runnerCon(settings) {
		const b = new ServiceBroker({ logger: false });
		const avvisi = [];
		const svc = b.createService({
			...RunnerService,
			settings: { ...RunnerService.settings, ...settings }
		});
		svc.logger.warn = (...args) => avvisi.push(args.join(" "));
		await b.start();
		return { b, svc, avvisi };
	}

	test("parte con GPT soltanto, con Claude soltanto, e anche senza nessuno (lo dice)", async () => {
		const vuota = tmp("ai-company-casa-vuota-");
		// Programmi indicati che non ci sono: nessun percorso noto di questo Mac
		// entra nella prova.
		const nessuno = {
			PATH: "",
			HOME: vuota,
			CLAUDE_BIN: "/non/esiste/claude",
			CODEX_BIN: "/non/esiste/codex"
		};
		const casi = [
			[{ bin: undefined, env: { ...nessuno, CODEX_BIN: CODEX_FINTO } }, ["codex"]],
			[{ bin: undefined, env: { ...nessuno, CLAUDE_BIN: claudeBin } }, ["claude"]],
			[{ bin: claudeBin, env: nessuno }, ["claude"]],
			[{ bin: undefined, env: nessuno }, []]
		];
		for (const [settings, attesi] of casi) {
			const { b, svc, avvisi } = await runnerCon(settings);
			try {
				expect(svc.programmi()).toStrictEqual(attesi);
				if (attesi.length) expect(avvisi).toStrictEqual([]);
				else
					expect(avvisi).toStrictEqual([
						"Nessuna AI trovata su questo Mac: installa Claude Code o Codex, o indica il percorso del programma nelle impostazioni dell'app (CLAUDE_BIN, CODEX_BIN). I dipendenti non partono finché non ce n'è una."
					]);
			} finally {
				await b.stop();
			}
		}
	});
});
