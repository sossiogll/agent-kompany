"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-cervello-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const CervelloService = require("../../services/cervello.service");
const { newToken } = require("../../lib/accesso");

const ORG = "qrevely";
const BASE = `/api/orgs/${ORG}`;
const PERMESSI = { error: "Non hai i permessi per questa azione" };
const PROPOSTA = { error: "È una proposta di aggiornamento: usa Applica" };

let root;
let broker;
let port;
let wf;
let tasks;
// Il proprietario (amministratore di tutte), un lettore e un membro di qrevely.
let cookie;
let lettore;
let membro;
let opened;

const call = (action, params, opts) => broker.call(action, params, opts);

// Al posto del runner vero: nessun giro parte in queste prove.
const runner = {
	name: "runner",
	actions: { execute: () => ({ ok: true, error: null }) }
};

// Una persona con il solo ruolo `ruolo` in qrevely e una sessione aperta.
async function memberCookie(nome, ruolo) {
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

beforeEach(async () => {
	opened = [];
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-cervello-")));
	fs.mkdirSync(path.join(root, "public"));
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10 });
	for (const service of services) broker.createService(service);
	const api = broker.createService({
		...ApiService,
		// Qui orgs, agents e documenti non ci sono: l'api aspetta tasks e cervello.
		dependencies: ["tasks", "cervello"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, sourceRoot: root }
	});
	broker.createService(CervelloService);
	broker.createService(runner);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	await seedOrg(call);
	cookie = await ownerCookie(call);
	lettore = await memberCookie("Luca", "lettore");
	membro = await memberCookie("Marco", "membro");
});

afterEach(async () => {
	for (const req of opened) req.destroy();
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

// Una richiesta al server delle prove, con il corpo JSON.
function request(method, url, { body, as = cookie } = {}) {
	const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
	const headers = {
		Host: `127.0.0.1:${port}`,
		...(as ? { Cookie: as } : {}),
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" }),
		"Content-Length": payload.length
	};
	return new Promise((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, res => {
			const chunks = [];
			res.on("data", chunk => chunks.push(chunk));
			res.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				resolve({ status: res.statusCode, text, json: () => JSON.parse(text) });
			});
		});
		req.on("error", reject);
		req.end(payload);
	});
}

// Una connessione allo stream degli aggiornamenti (come in documenti.spec.js).
function openStream() {
	return new Promise((resolve, reject) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port,
				path: "/api/events",
				headers: { Host: `127.0.0.1:${port}`, Cookie: cookie }
			},
			res => {
				const stream = {
					text: "",
					next(test, ms = 5000) {
						return new Promise((done, fail) => {
							const timer = setTimeout(
								() => fail(new Error(`nessun messaggio: ${stream.text}`)),
								ms
							);
							const check = () => {
								const found = stream.messages().find(test);
								if (!found) return false;
								clearTimeout(timer);
								done(found);
								return true;
							};
							if (!check()) res.on("data", () => check());
						});
					},
					messages: () =>
						stream.text
							.split("\n\n")
							.slice(0, -1)
							.filter(block => block.startsWith("event:"))
							.map(block => {
								const lines = block.split("\n");
								return {
									event: lines.find(l => l.startsWith("event: ")).slice(7),
									data: JSON.parse(
										lines.find(l => l.startsWith("data: ")).slice(6)
									)
								};
							})
				};
				res.setEncoding("utf8");
				res.on("data", chunk => {
					stream.text += chunk;
				});
				res.on("error", () => {});
				resolve(stream);
			}
		);
		req.on("error", reject);
		opened.push(req);
	});
}

// Una nota creata dall'API, per i test che ne hanno bisogno.
async function nuova(campi, as = cookie) {
	const r = await request("POST", `${BASE}/cervello/note`, { body: campi, as });
	assert.equal(r.status, 201, r.text);
	return r.json();
}

// Una proposta di aggiornamento di `nota`, come la lascia un dipendente a fine
// giro (con la libreria del servizio tasks, che scrive a nome di Giulia).
async function proposta(nota, testo) {
	const fatta = await tasks.cervello.crea(
		ORG,
		{
			titolo: nota.titolo,
			argomento: nota.argomento,
			testo,
			tipo: nota.tipo,
			sostituisce: nota.id,
			fonte: { tipo: "dipendente", nome: "Giulia" }
		},
		{ nome: "Giulia" }
	);
	return fatta;
}

describe("creare, leggere, cambiare, eliminare", () => {
	test("una nota nuova: 201, confermata, fonte la persona, poi si legge", async () => {
		const r = await request("POST", `${BASE}/cervello/note`, {
			body: {
				titolo: "Orari",
				argomento: "Studio",
				testo: "Aperti dalle 9 alle 18",
				tipo: "fatto"
			},
			as: membro
		});
		assert.equal(r.status, 201, r.text);
		const nota = r.json();
		expect(nota).toMatchObject({
			titolo: "Orari",
			argomento: "Studio",
			testo: "Aperti dalle 9 alle 18",
			tipo: "fatto",
			stato: "confermata",
			fissata: false,
			fonte: { tipo: "persona", nome: "Marco" },
			modificatoDa: "Marco",
			sostituisce: null
		});
		const letta = await request("GET", `${BASE}/cervello/note/${nota.id}`);
		assert.equal(letta.status, 200);
		expect(letta.json()).toMatchObject({ id: nota.id, titolo: "Orari", citataDa: [] });
	});

	test("la fonte del corpo si ignora: la nota è sempre della persona", async () => {
		const nota = await nuova(
			{ titolo: "A", testo: "t", fonte: { tipo: "dipendente", nome: "Giulia" } },
			membro
		);
		expect(nota.fonte).toStrictEqual({ tipo: "persona", nome: "Marco" });
		expect(nota.argomento).toBe("Generale");
	});

	test("lo stato del corpo si ignora: la nota di una persona è sempre confermata", async () => {
		for (const [i, stato] of ["scartata", "da-rivedere", null, 5].entries()) {
			const nota = await nuova({ titolo: `Nota ${i}`, testo: "t", stato });
			expect(nota.stato).toBe("confermata");
		}
		const { note } = (await request("GET", `${BASE}/cervello/note?stato=confermata`)).json();
		expect(note).toHaveLength(4);
	});

	test("fissata che non è vero o falso: 400, e la nota non nasce", async () => {
		for (const fissata of ["false", 1, null]) {
			const r = await request("POST", `${BASE}/cervello/note`, {
				body: { titolo: "Regola", testo: "t", fissata }
			});
			assert.equal(r.status, 400, JSON.stringify(fissata));
			expect(r.json()).toStrictEqual({ error: "Fissata non valida: vero o falso" });
		}
		const nota = await nuova({ titolo: "Altra", testo: "t" });
		const patch = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: { fissata: "false" }
		});
		assert.equal(patch.status, 400);
		expect(patch.json()).toStrictEqual({ error: "Fissata non valida: vero o falso" });
		const { note } = (await request("GET", `${BASE}/cervello/note`)).json();
		expect(note.map(n => [n.titolo, n.fissata])).toStrictEqual([["Altra", false]]);
	});

	test("titolo già usato nell'argomento: 409; titolo mancante: 400", async () => {
		await nuova({ titolo: "Orari", argomento: "Studio", testo: "a" });
		const doppia = await request("POST", `${BASE}/cervello/note`, {
			body: { titolo: "orari", argomento: "STUDIO", testo: "b" }
		});
		assert.equal(doppia.status, 409);
		expect(doppia.json()).toStrictEqual({
			error: "Esiste già una nota con questo titolo in questo argomento"
		});
		const senza = await request("POST", `${BASE}/cervello/note`, { body: { testo: "b" } });
		assert.equal(senza.status, 400);
		expect(senza.json()).toStrictEqual({ error: "Titolo mancante" });
	});

	test("PATCH cambia testo, titolo, argomento, tipo; chi cambia resta in modificatoDa", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const r = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: {
				testo: "b",
				titolo: "Orari di apertura",
				argomento: "Studio",
				tipo: "decisione"
			},
			as: membro
		});
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({
			id: nota.id,
			testo: "b",
			titolo: "Orari di apertura",
			argomento: "Studio",
			tipo: "decisione",
			modificatoDa: "Marco"
		});
	});

	test("PATCH fissata e stato: si fissa, si scarta e si toglie dal prompt", async () => {
		const nota = await nuova({ titolo: "Regola", testo: "sempre" });
		const fissata = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: { fissata: true }
		});
		expect(fissata.json().fissata).toBe(true);
		const scartata = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: { stato: "scartata" }
		});
		expect(scartata.json()).toMatchObject({ stato: "scartata", fissata: false });
	});

	test("PATCH con dati sbagliati: 400; nota che non c'è: 404", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const male = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: { tipo: "storia" }
		});
		assert.equal(male.status, 400);
		expect(male.json()).toStrictEqual({ error: "Tipo non valido" });
		const manca = await request("PATCH", `${BASE}/cervello/note/999`, { body: { testo: "x" } });
		assert.equal(manca.status, 404);
		expect(manca.json()).toStrictEqual({ error: "Nota non trovata" });
		assert.equal((await request("GET", `${BASE}/cervello/note/999`)).status, 404);
		assert.equal((await request("GET", `${BASE}/cervello/note/abc`)).status, 404);
		assert.equal((await request("DELETE", `${BASE}/cervello/note/999`)).status, 404);
	});

	test("PATCH senza campi riconosciuti: 400, niente scritto e nessun evento", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const stream = await openStream();
		for (const body of [{}, { sostituisce: 3, fonte: { tipo: "persona", nome: "X" } }]) {
			const r = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, { body });
			assert.equal(r.status, 400);
			expect(r.json()).toStrictEqual({ error: "Niente da modificare" });
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		expect(stream.messages().filter(m => m.event === "cervello")).toStrictEqual([]);
		const letta = (await request("GET", `${BASE}/cervello/note/${nota.id}`)).json();
		expect(letta.modificato).toBe(nota.modificato);
	});

	test("DELETE toglie la nota", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const r = await request("DELETE", `${BASE}/cervello/note/${nota.id}`, { as: membro });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({ ok: true });
		assert.equal((await request("GET", `${BASE}/cervello/note/${nota.id}`)).status, 404);
		const { note } = (await request("GET", `${BASE}/cervello/note`)).json();
		expect(note).toStrictEqual([]);
	});
});

describe("proposte di aggiornamento", () => {
	test("PATCH stato=confermata su una proposta: 409 «usa Applica»", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "vecchio" });
		const prop = await proposta(nota, "nuovo");
		expect(prop.sostituisce).toBe(nota.id);
		const r = await request("PATCH", `${BASE}/cervello/note/${prop.id}`, {
			body: { stato: "confermata" }
		});
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual(PROPOSTA);
	});

	test("applica: la confermata prende il testo, la proposta sparisce, modificatoDa è chi applica", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "vecchio", tipo: "fatto" });
		const prop = await proposta(nota, "nuovo");
		const r = await request("POST", `${BASE}/cervello/note/${prop.id}/applica`, {
			as: membro
		});
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({
			id: nota.id,
			testo: "nuovo",
			stato: "confermata",
			modificatoDa: "Marco"
		});
		assert.equal((await request("GET", `${BASE}/cervello/note/${prop.id}`)).status, 404);
		const { note } = (await request("GET", `${BASE}/cervello/note`)).json();
		expect(note.map(n => n.id)).toStrictEqual([nota.id]);
	});

	test("applica su una nota che non è una proposta: 400; che non c'è: 404", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const r = await request("POST", `${BASE}/cervello/note/${nota.id}/applica`);
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Non è una proposta di aggiornamento" });
		assert.equal((await request("POST", `${BASE}/cervello/note/999/applica`)).status, 404);
	});

	test("applica a una nota fissata che sfora i 6.000 caratteri: 400", async () => {
		const grande = await nuova({ titolo: "Grande", testo: "x".repeat(3900), fissata: true });
		await nuova({ titolo: "Altra", testo: "y".repeat(2100), fissata: true });
		const prop = await proposta(grande, "z".repeat(4000));
		const r = await request("POST", `${BASE}/cervello/note/${prop.id}/applica`);
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({
			error: "Le note fissate superano 6.000 caratteri: togli una nota dal prompt o accorcia il testo"
		});
	});
});

describe("elenco, ricerca, argomenti, mappa", () => {
	async function riempi() {
		await nuova({
			titolo: "Orari",
			argomento: "Studio",
			testo: "Aperti dalle 9",
			tipo: "fatto"
		});
		await nuova({ titolo: "Prezzi", argomento: "Vendite", testo: "Listino 2026 su [[Orari]]" });
		// Le note non confermate non nascono dall'API: le scrive il dipendente a fine giro.
		await tasks.cervello.crea(
			ORG,
			{ titolo: "Bozza", argomento: "Studio", testo: "Da verificare", stato: "da-rivedere" },
			{ nome: "Giulia" }
		);
		await tasks.cervello.crea(
			ORG,
			{ titolo: "Vecchia", argomento: "Studio", testo: "Superata", stato: "scartata" },
			{ nome: "Giulia" }
		);
	}

	test("GET cervello: gli argomenti con i conteggi, senza le scartate", async () => {
		await riempi();
		const r = await request("GET", `${BASE}/cervello`, { as: lettore });
		assert.equal(r.status, 200);
		expect(r.json()).toStrictEqual({
			argomenti: [
				{ argomento: "Studio", confermate: 1, daRivedere: 1 },
				{ argomento: "Vendite", confermate: 1, daRivedere: 0 }
			]
		});
	});

	test("GET cervello/note: senza filtri tutte tranne le scartate", async () => {
		await riempi();
		const { note } = (await request("GET", `${BASE}/cervello/note`)).json();
		expect(note.map(n => n.titolo).sort()).toStrictEqual(["Bozza", "Orari", "Prezzi"]);
		// Senza il testo intero: l'elenco è breve.
		expect(note[0]).not.toHaveProperty("testo");
	});

	test("filtri: argomento, stato, q", async () => {
		await riempi();
		const titoli = async query =>
			(await request("GET", `${BASE}/cervello/note?${query}`)).json().note.map(n => n.titolo);
		expect((await titoli("argomento=studio")).sort()).toStrictEqual(["Bozza", "Orari"]);
		expect(await titoli("stato=da-rivedere")).toStrictEqual(["Bozza"]);
		expect(await titoli("stato=scartata")).toStrictEqual(["Vecchia"]);
		expect(await titoli("q=LISTINO")).toStrictEqual(["Prezzi"]);
		expect(await titoli("q=aperti&argomento=Studio&stato=confermata")).toStrictEqual(["Orari"]);
		expect(await titoli("argomento=Niente")).toStrictEqual([]);
	});

	test("stato che non esiste: 400", async () => {
		const r = await request("GET", `${BASE}/cervello/note?stato=boh`);
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Stato non valido" });
	});

	test("GET cervello/mappa: nodi e collegamenti", async () => {
		await riempi();
		const r = await request("GET", `${BASE}/cervello/mappa`, { as: lettore });
		assert.equal(r.status, 200);
		const { nodi, archi } = r.json();
		expect(nodi.map(n => n.titolo).sort()).toStrictEqual(["Bozza", "Orari", "Prezzi"]);
		const id = titolo => nodi.find(n => n.titolo === titolo).id;
		expect(archi).toStrictEqual([{ da: id("Prezzi"), a: id("Orari") }]);
		// Il confronto fra la lettura di una nota e la mappa.
		const orari = (await request("GET", `${BASE}/cervello/note/${id("Orari")}`)).json();
		expect(orari.citataDa.map(n => n.titolo)).toStrictEqual(["Prezzi"]);
	});

	test("chi non è dell'organizzazione non le vede: 403", async () => {
		await riempi();
		const r = await request("GET", `/api/orgs/altra/cervello/note`, { as: lettore });
		assert.equal(r.status, 403);
	});
});

describe("ruoli", () => {
	test("un lettore legge; creare, cambiare, applicare ed eliminare: 403", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const prop = await proposta(nota, "b");
		const as = lettore;
		for (const url of [
			`${BASE}/cervello`,
			`${BASE}/cervello/note`,
			`${BASE}/cervello/note/${nota.id}`,
			`${BASE}/cervello/mappa`
		])
			assert.equal((await request("GET", url, { as })).status, 200, url);

		const denied = [
			["POST", `${BASE}/cervello/note`, { body: { titolo: "x", testo: "y" } }],
			["PATCH", `${BASE}/cervello/note/${nota.id}`, { body: { testo: "x" } }],
			["POST", `${BASE}/cervello/note/${prop.id}/applica`, {}],
			["DELETE", `${BASE}/cervello/note/${nota.id}`, {}]
		];
		for (const [method, url, opts] of denied) {
			const r = await request(method, url, { ...opts, as });
			assert.equal(r.status, 403, `${method} ${url}: ${r.text}`);
			expect(r.json()).toStrictEqual(PERMESSI);
		}
		const { note } = (await request("GET", `${BASE}/cervello/note`)).json();
		expect(note.map(n => [n.id, n.testo])).toHaveLength(2);
		expect((await request("GET", `${BASE}/cervello/note/${nota.id}`)).json().testo).toBe("a");
	});

	test("senza sessione: 401", async () => {
		assert.equal((await request("GET", `${BASE}/cervello`, { as: null })).status, 401);
		const r = await request("POST", `${BASE}/cervello/note`, {
			body: { titolo: "x", testo: "y" },
			as: null
		});
		assert.equal(r.status, 401);
	});

	test("un membro scrive, cambia, applica ed elimina", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" }, membro);
		const prop = await proposta(nota, "b");
		const patch = await request("PATCH", `${BASE}/cervello/note/${nota.id}`, {
			body: { testo: "c" },
			as: membro
		});
		assert.equal(patch.status, 200);
		const applica = await request("POST", `${BASE}/cervello/note/${prop.id}/applica`, {
			as: membro
		});
		assert.equal(applica.status, 200);
		const del = await request("DELETE", `${BASE}/cervello/note/${nota.id}`, { as: membro });
		assert.equal(del.status, 200);
	});
});

describe("aggiornamenti", () => {
	test("ogni modifica manda l'evento cervello, una volta sola", async () => {
		const stream = await openStream();
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		await stream.next(m => m.event === "cervello");
		await request("PATCH", `${BASE}/cervello/note/${nota.id}`, { body: { testo: "b" } });
		await request("DELETE", `${BASE}/cervello/note/${nota.id}`);
		await new Promise(resolve => setTimeout(resolve, 300));
		const eventi = stream.messages().filter(m => m.event === "cervello");
		expect(eventi.map(m => m.data)).toStrictEqual([
			{ orgId: ORG },
			{ orgId: ORG },
			{ orgId: ORG }
		]);
	});

	test("anche applicare una proposta manda l'evento", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const prop = await proposta(nota, "b");
		const stream = await openStream();
		await request("POST", `${BASE}/cervello/note/${prop.id}/applica`);
		await stream.next(m => m.event === "cervello");
		await new Promise(resolve => setTimeout(resolve, 300));
		const eventi = stream.messages().filter(m => m.event === "cervello");
		expect(eventi.map(m => m.data)).toStrictEqual([{ orgId: ORG }]);
	});

	test("applicare quando la nota da cambiare non c'è più: un solo evento", async () => {
		const nota = await nuova({ titolo: "Orari", testo: "a" });
		const prop = await proposta(nota, "b");
		// La nota scartata non si aggiorna: la proposta diventa una nota normale.
		await request("PATCH", `${BASE}/cervello/note/${nota.id}`, { body: { stato: "scartata" } });
		const stream = await openStream();
		const r = await request("POST", `${BASE}/cervello/note/${prop.id}/applica`);
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({ id: prop.id, sostituisce: null, testo: "b" });
		await stream.next(m => m.event === "cervello");
		await new Promise(resolve => setTimeout(resolve, 300));
		const eventi = stream.messages().filter(m => m.event === "cervello");
		expect(eventi.map(m => m.data)).toStrictEqual([{ orgId: ORG }]);
	});

	test("le note lasciate a fine giro (importaDalGiro, nel servizio tasks) mandano l'evento", async () => {
		const stream = await openStream();
		const testoFile = JSON.stringify([
			{ titolo: "Dal giro", testo: "Una nota", argomento: "Giri" }
		]);
		const esito = await tasks.cervello.importaDalGiro(ORG, {
			agente: "Giulia",
			task: { id: "t1", titolo: "Un task" },
			testoFile
		});
		expect(esito.create).toBe(1);
		const message = await stream.next(m => m.event === "cervello");
		expect(message.data).toStrictEqual({ orgId: ORG });
		const { note } = (await request("GET", `${BASE}/cervello/note?stato=da-rivedere`)).json();
		expect(note.map(n => [n.titolo, n.fonte.nome])).toStrictEqual([["Dal giro", "Giulia"]]);
	});
});

test("l'api aspetta anche cervello, che non aspetta l'api", () => {
	expect(ApiService.dependencies).toContain("cervello");
	expect(CervelloService.dependencies ?? []).not.toContain("api");
});
