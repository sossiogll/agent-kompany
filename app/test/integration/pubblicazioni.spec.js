"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg, SOFIA } = require("../helpers/seed");
const { ownerCookie } = require("../helpers/session");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-pubblicazioni-api-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const DocumentiService = require("../../services/documenti.service");
const PubblicazioniService = require("../../services/pubblicazioni.service");
const { newToken } = require("../../lib/accesso");
const { romeDay } = require("../../lib/attese");

const ORG = "qrevely";
const BASE = `/api/orgs/${ORG}`;
const PERMESSI = { error: "Non hai i permessi per questa azione" };
const MARIA = { ...SOFIA, nome: "Maria", ruolo: "Designer UI e UX", istruzioni: "Sei Maria." };

let root;
let broker;
let port;
let wf;
// Il proprietario (amministratore di tutte) e un lettore di qrevely.
let cookie;
let lettore;
let opened;

const call = (action, params, opts) => broker.call(action, params, opts);

// Al posto del runner vero: nessun giro parte in queste prove.
const runner = {
	name: "runner",
	actions: { execute: () => ({ ok: true, error: null }) }
};

// Un giorno di Roma a `n` giorni da oggi.
const fra = n => romeDay(Date.now() + n * 86_400_000);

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
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-pubblicazioni-")));
	fs.mkdirSync(path.join(root, "public"));
	broker = new ServiceBroker({ logger: false, dependencyInterval: 10, requestTimeout: 800 });
	for (const service of services) broker.createService(service);
	const api = broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta tasks, documenti e pubblicazioni.
		dependencies: ["tasks", "documenti", "pubblicazioni"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, sourceRoot: root }
	});
	broker.createService(DocumentiService);
	broker.createService(PubblicazioniService);
	broker.createService(runner);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	await seedOrg(call, { agents: [SOFIA, MARIA] });
	cookie = await ownerCookie(call);
	lettore = await memberCookie("Luca", "lettore");
});

afterEach(async () => {
	for (const req of opened) req.destroy();
	await wf.idle();
	await broker.stop();
	data.reset();
	fs.rmSync(root, { recursive: true, force: true });
});

afterAll(() => data.restore());

/**
 * Una richiesta al server delle prove. `body`: un oggetto (JSON) o un Buffer
 * così com'è. La risposta porta il corpo come Buffer e come testo.
 */
function request(method, url, { body, headers = {}, as = cookie } = {}) {
	const defaults = {
		Host: `127.0.0.1:${port}`,
		...(as ? { Cookie: as } : {}),
		...(method === "GET"
			? {}
			: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" })
	};
	const payload =
		body === undefined
			? Buffer.alloc(0)
			: Buffer.isBuffer(body)
				? body
				: Buffer.from(JSON.stringify(body));
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port,
				method,
				path: url,
				headers: { ...defaults, "Content-Length": payload.length, ...headers }
			},
			res => {
				const chunks = [];
				res.on("data", chunk => chunks.push(chunk));
				res.on("end", () => {
					const raw = Buffer.concat(chunks);
					resolve({
						status: res.statusCode,
						headers: res.headers,
						raw,
						text: raw.toString("utf8"),
						json: () => JSON.parse(raw.toString("utf8"))
					});
				});
			}
		);
		req.on("error", reject);
		req.end(payload);
	});
}

// Carica un file come dalla bacheca: POST documenti, multipart.
async function upload(name, content) {
	const boundary = `----prova${randomUUID()}`;
	const body = Buffer.concat([
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`
		),
		Buffer.from(content),
		Buffer.from(`\r\n--${boundary}--\r\n`)
	]);
	const r = await request("POST", `${BASE}/documenti`, {
		body,
		headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` }
	});
	assert.equal(r.status, 201, r.text);
	return r.json();
}

// Un'uscita nuova da bacheca, nella campagna «QR volantini» se non si dice altro.
async function nuova(campi = {}) {
	const r = await request("POST", `${BASE}/pubblicazioni`, {
		body: {
			campagna: { nome: "QR volantini" },
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			data: fra(7),
			ora: "10:30",
			testo: "Hai messo lo stesso QR code su volantino, cartolina e brochure?",
			grafiche: [
				{ tipo: "immagine", descrizione: "I tre stampati, 1080×1350", alt: "Tre stampati" }
			],
			...campi
		}
	});
	assert.equal(r.status, 201, r.text);
	return r.json();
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

describe("un'uscita dalla bacheca", () => {
	test("crea, legge, modifica, segna pubblicato e annulla", async () => {
		const creata = await nuova();
		expect(creata).toMatchObject({
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			ora: "10:30",
			autore: "Alessandro",
			autoreTipo: "persona",
			taskId: null,
			modificatoDaPersona: false,
			pubblicato: null,
			stato: "manca-grafica",
			senzaData: false,
			mancaGrafica: true,
			campagna: { nome: "QR volantini" },
			grafiche: [{ posizione: 1, tipo: "immagine", descrizione: "I tre stampati, 1080×1350" }]
		});
		const { id } = creata;

		const elenco = await request("GET", `${BASE}/pubblicazioni`);
		assert.equal(elenco.status, 200);
		const { campagne, uscite } = elenco.json();
		expect(campagne.map(c => c.nome)).toStrictEqual(["QR volantini"]);
		expect(uscite.map(u => [u.id, u.stato])).toStrictEqual([[id, "manca-grafica"]]);

		const letta = await request("GET", `${BASE}/pubblicazioni/${id}`);
		assert.equal(letta.status, 200);
		expect(letta.json()).toMatchObject({ id, testo: creata.testo });

		const cambiata = await request("PATCH", `${BASE}/pubblicazioni/${id}`, {
			body: { testo: "Il testo nuovo", avvertenze: ["Non prima delle 9:00"] }
		});
		assert.equal(cambiata.status, 200, cambiata.text);
		expect(cambiata.json()).toMatchObject({
			testo: "Il testo nuovo",
			avvertenze: ["Non prima delle 9:00"],
			// Quelli non scritti restano.
			account: "Pagina QRevely",
			modificatoDaPersona: true
		});

		const pubblicata = await request("POST", `${BASE}/pubblicazioni/${id}/pubblicato`, {
			body: { link: "https://www.linkedin.com/feed/update/1" }
		});
		assert.equal(pubblicata.status, 200, pubblicata.text);
		expect(pubblicata.json()).toMatchObject({
			stato: "pubblicato",
			pubblicatoDa: "Alessandro",
			linkPubblicato: "https://www.linkedin.com/feed/update/1"
		});
		assert.equal(typeof pubblicata.json().pubblicato, "number");

		const annullata = await request("DELETE", `${BASE}/pubblicazioni/${id}/pubblicato`);
		assert.equal(annullata.status, 200, annullata.text);
		expect(annullata.json()).toMatchObject({
			stato: "manca-grafica",
			pubblicato: null,
			pubblicatoDa: null,
			linkPubblicato: null
		});
	});

	test("le grafiche: un documento dell'archivio la rende pronta; eliminare non lo tocca", async () => {
		const { id, grafiche } = await nuova();
		const doc = await upload("anteprima.png", "png");
		const r = await request("PUT", `${BASE}/pubblicazioni/${id}/grafiche`, {
			body: { grafiche: [{ ...grafiche[0], documentoId: doc.id }] }
		});
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({
			stato: "pronto",
			grafiche: [
				{
					id: grafiche[0].id,
					documentoId: doc.id,
					agganciataDa: "Alessandro",
					agganciataTipo: "persona",
					documento: { id: doc.id, file: "anteprima.png", formato: "png" }
				}
			]
		});

		const via = await request("DELETE", `${BASE}/pubblicazioni/${id}`);
		assert.equal(via.status, 200, via.text);
		expect(via.json()).toStrictEqual({ ok: true });
		assert.equal((await request("GET", `${BASE}/pubblicazioni/${id}`)).status, 404);
		assert.equal((await request("GET", `${BASE}/documenti/${doc.id}`)).status, 200);
	});

	test("in una campagna che c'è, per id; quella nuova si trova anche senza maiuscole", async () => {
		const prima = await nuova();
		const seconda = await nuova({ campagna: undefined, campagnaId: prima.campagnaId });
		const terza = await nuova({ campagna: { nome: "qr VOLANTINI" } });
		assert.equal(seconda.campagnaId, prima.campagnaId);
		assert.equal(terza.campagnaId, prima.campagnaId);
		// Spostata in una campagna nuova, con PATCH.
		const spostata = await request("PATCH", `${BASE}/pubblicazioni/${terza.id}`, {
			body: { campagna: { nome: "Quishing" } }
		});
		assert.equal(spostata.status, 200, spostata.text);
		expect(spostata.json().campagna).toMatchObject({ nome: "Quishing" });
		const { campagne } = (await request("GET", `${BASE}/pubblicazioni`)).json();
		expect(campagne.map(c => c.nome)).toStrictEqual(["QR volantini", "Quishing"]);
	});

	test("errori: dati non validi e nessuna campagna nascono da soli; taskId dal corpo no", async () => {
		const sbagliata = await request("POST", `${BASE}/pubblicazioni`, {
			body: {
				campagna: { nome: "Nuova" },
				canale: "myspace",
				account: "Pagina",
				formato: "post"
			}
		});
		assert.equal(sbagliata.status, 400);
		expect(sbagliata.json().error).toMatch(/Canale non valido/);
		const senza = await request("POST", `${BASE}/pubblicazioni`, {
			body: { canale: "linkedin", account: "Pagina", formato: "post" }
		});
		assert.equal(senza.status, 400);
		expect(senza.json()).toStrictEqual({ error: "Scegli la campagna" });
		expect((await request("GET", `${BASE}/pubblicazioni`)).json()).toStrictEqual({
			campagne: [],
			uscite: []
		});

		const conTask = await nuova({ taskId: "un-task" });
		assert.equal(conTask.taskId, null);
		assert.equal((await request("GET", `${BASE}/pubblicazioni/9999`)).status, 404);
		const link = await request("POST", `${BASE}/pubblicazioni/${conTask.id}/pubblicato`, {
			body: { link: "http://non-sicuro.example" }
		});
		assert.equal(link.status, 400);
	});
});

describe("campagne", () => {
	test("si rinomina; si elimina solo vuota", async () => {
		const { id, campagnaId } = await nuova();
		const rinominata = await request("PATCH", `${BASE}/campagne/${campagnaId}`, {
			body: { nome: "QR stampati", link: "https://qrevely.com/qr-stampati/" }
		});
		assert.equal(rinominata.status, 200, rinominata.text);
		expect(rinominata.json()).toMatchObject({
			id: campagnaId,
			nome: "QR stampati",
			link: "https://qrevely.com/qr-stampati/"
		});
		const piena = await request("DELETE", `${BASE}/campagne/${campagnaId}`);
		assert.equal(piena.status, 409);
		await request("DELETE", `${BASE}/pubblicazioni/${id}`);
		const vuota = await request("DELETE", `${BASE}/campagne/${campagnaId}`);
		assert.equal(vuota.status, 200, vuota.text);
		expect(vuota.json()).toStrictEqual({ ok: true });
		expect((await request("GET", `${BASE}/pubblicazioni`)).json().campagne).toStrictEqual([]);
	});
});

describe("lo zip delle grafiche", () => {
	// Lo zip scaricato, in un file da leggere con unzip.
	function salva(raw) {
		const out = path.join(root, `${randomUUID()}.zip`);
		fs.writeFileSync(out, raw);
		return out;
	}

	test("i file numerati per posizione, i posti vuoti saltati, stessaDi seguito", async () => {
		const uno = await upload("volantino.png", "uno");
		const tre = await upload("brochure.png", "tre-tre");
		const carosello = await nuova({
			canale: "instagram",
			account: "QRevely",
			formato: "carosello",
			grafiche: [
				{ descrizione: "slide 1", documentoId: uno.id },
				{ descrizione: "slide 2" },
				{ descrizione: "slide 3", documentoId: tre.id }
			]
		});
		const r = await request("GET", `${BASE}/pubblicazioni/${carosello.id}/grafiche.zip`);
		assert.equal(r.status, 200, r.text);
		assert.equal(r.headers["content-type"], "application/zip");
		assert.equal(
			r.headers["content-disposition"],
			"attachment; filename*=UTF-8''QR%20volantini-instagram.zip"
		);
		assert.equal(Number(r.headers["content-length"]), r.raw.length);
		const out = salva(r.raw);
		expect(execFileSync("unzip", ["-t", out], { encoding: "utf8" })).toMatch(
			/No errors detected/
		);
		const elenco = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).trim().split("\n");
		expect(elenco).toStrictEqual(["01-volantino.png", "03-brochure.png"]);
		assert.equal(
			execFileSync("unzip", ["-p", out, "03-brochure.png"], { encoding: "utf8" }),
			"tre-tre"
		);

		// Un'altra uscita che usa la slide 1 (stessaDi): lo zip ha quel documento.
		const riuso = await nuova({
			grafiche: [{ stessaDi: carosello.grafiche[0].id }]
		});
		const z = await request("GET", `${BASE}/pubblicazioni/${riuso.id}/grafiche.zip`);
		assert.equal(z.status, 200, z.text);
		expect(
			execFileSync("unzip", ["-Z1", salva(z.raw)], { encoding: "utf8" })
				.trim()
				.split("\n")
		).toStrictEqual(["01-volantino.png"]);
	});

	test("nessuna grafica con un documento: 404", async () => {
		const { id } = await nuova();
		const r = await request("GET", `${BASE}/pubblicazioni/${id}/grafiche.zip`);
		assert.equal(r.status, 404);
		expect(r.json()).toStrictEqual({ error: "Nessuna grafica da scaricare" });
		assert.equal((await request("GET", `${BASE}/pubblicazioni/9999/grafiche.zip`)).status, 404);
	});
});

describe("chiedi la grafica", () => {
	test("crea un task nel Backlog per il dipendente, con il link della scheda e i posti vuoti", async () => {
		const doc = await upload("slide-1.png", "uno");
		const { id } = await nuova({
			canale: "instagram",
			account: "QRevely",
			formato: "carosello",
			grafiche: [
				{ descrizione: "La slide del titolo", documentoId: doc.id },
				{ tipo: "immagine", descrizione: "Il volantino con il QR in basso" },
				{ tipo: "video", descrizione: "Dieci secondi di cartolina" }
			]
		});
		const r = await request("POST", `${BASE}/pubblicazioni/${id}/chiedi-grafica`, {
			body: { agente: "maria" }
		});
		assert.equal(r.status, 201, r.text);
		const task = r.json();
		expect(task).toMatchObject({
			titolo: "Grafica per QR volantini · Instagram QRevely",
			agente: "Maria",
			fase: "backlog",
			inCoda: "",
			creatoDa: "Alessandro"
		});
		expect(task.richiesta).toContain(`/o/${ORG}/pubblicazioni/${id}`);
		expect(task.richiesta).toContain("2 · immagine: Il volantino con il QR in basso");
		expect(task.richiesta).toContain("3 · video: Dieci secondi di cartolina");
		expect(task.richiesta).not.toContain("La slide del titolo");
		const tasks = (await request("GET", `${BASE}/tasks`)).json();
		expect(tasks.map(t => t.id)).toContain(task.id);
	});

	test("il titolo si taglia a 80 caratteri", async () => {
		const { id } = await nuova({
			campagna: { nome: "Una campagna dal nome molto lungo ".repeat(2).trim() }
		});
		const r = await request("POST", `${BASE}/pubblicazioni/${id}/chiedi-grafica`, {
			body: { agente: "Maria" }
		});
		assert.equal(r.status, 201, r.text);
		const { titolo } = r.json();
		assert.equal(titolo.length, 80);
		expect(titolo).toMatch(/^Grafica per Una campagna dal nome molto lungo .*…$/);
	});

	test("senza dipendente, con uno che non c'è, senza posti vuoti o già pubblicata: errore", async () => {
		const { id } = await nuova();
		const chiedi = (uscita, body) =>
			request("POST", `${BASE}/pubblicazioni/${uscita}/chiedi-grafica`, { body });
		const senza = await chiedi(id, {});
		assert.equal(senza.status, 400);
		expect(senza.json()).toStrictEqual({ error: "Scegli il dipendente" });
		assert.equal((await chiedi(id, { agente: "Nessuno" })).status, 400);

		const piena = await nuova({ grafiche: [] });
		const r = await chiedi(piena.id, { agente: "Maria" });
		assert.equal(r.status, 409);
		expect(r.json()).toStrictEqual({ error: "L'uscita non ha posti vuoti" });

		await request("POST", `${BASE}/pubblicazioni/${id}/pubblicato`, { body: {} });
		const pubblicata = await chiedi(id, { agente: "Maria" });
		assert.equal(pubblicata.status, 409);
		expect(pubblicata.json()).toStrictEqual({ error: "L'uscita è già pubblicata" });
		expect((await request("GET", `${BASE}/tasks`)).json()).toStrictEqual([]);
	});
});

describe("ruoli", () => {
	test("un lettore legge e scarica lo zip; ogni scrittura: 403", async () => {
		const doc = await upload("a.png", "a");
		const uscita = await nuova({
			grafiche: [{ documentoId: doc.id }, { descrizione: "vuota" }]
		});
		const { id, campagnaId } = uscita;
		const as = lettore;
		assert.equal((await request("GET", `${BASE}/pubblicazioni`, { as })).status, 200);
		assert.equal((await request("GET", `${BASE}/pubblicazioni/${id}`, { as })).status, 200);
		const zip = await request("GET", `${BASE}/pubblicazioni/${id}/grafiche.zip`, { as });
		assert.equal(zip.status, 200, zip.text);

		const denied = [
			[
				"POST",
				`${BASE}/pubblicazioni`,
				{ campagnaId, canale: "linkedin", account: "x", formato: "post" }
			],
			["PATCH", `${BASE}/pubblicazioni/${id}`, { testo: "x" }],
			["PUT", `${BASE}/pubblicazioni/${id}/grafiche`, { grafiche: [] }],
			["POST", `${BASE}/pubblicazioni/${id}/pubblicato`, {}],
			["DELETE", `${BASE}/pubblicazioni/${id}/pubblicato`, undefined],
			["POST", `${BASE}/pubblicazioni/${id}/chiedi-grafica`, { agente: "Maria" }],
			["DELETE", `${BASE}/pubblicazioni/${id}`, undefined],
			["PATCH", `${BASE}/campagne/${campagnaId}`, { nome: "x" }],
			["DELETE", `${BASE}/campagne/${campagnaId}`, undefined]
		];
		for (const [method, url, body] of denied) {
			const r = await request(method, url, { body, as });
			assert.equal(r.status, 403, `${method} ${url}: ${r.text}`);
			expect(r.json()).toStrictEqual(PERMESSI);
		}
		const dopo = (await request("GET", `${BASE}/pubblicazioni/${id}`)).json();
		expect(dopo).toMatchObject({
			testo: uscita.testo,
			pubblicato: null,
			modificatoDaPersona: false
		});
		expect(dopo.grafiche).toHaveLength(2);
		expect((await request("GET", `${BASE}/tasks`)).json()).toStrictEqual([]);
	});

	test("un membro scrive a suo nome", async () => {
		const membro = await memberCookie("Marco", "membro");
		const { id } = await nuova();
		const r = await request("POST", `${BASE}/pubblicazioni/${id}/pubblicato`, {
			body: {},
			as: membro
		});
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({ stato: "pubblicato", pubblicatoDa: "Marco" });
	});

	test("senza sessione: 401", async () => {
		assert.equal((await request("GET", `${BASE}/pubblicazioni`, { as: null })).status, 401);
	});
});

describe("aggiornamenti", () => {
	test("dopo una modifica lo stream manda l'evento pubblicazioni", async () => {
		const { id } = await nuova();
		const stream = await openStream();
		const r = await request("PATCH", `${BASE}/pubblicazioni/${id}`, { body: { testo: "x" } });
		assert.equal(r.status, 200, r.text);
		const message = await stream.next(m => m.event === "pubblicazioni");
		expect(message.data).toStrictEqual({ orgId: ORG });
	});
});

test("l'api aspetta anche pubblicazioni, che non aspetta l'api", () => {
	expect(ApiService.dependencies).toContain("pubblicazioni");
	expect(PubblicazioniService.dependencies).toStrictEqual([
		"db-campagne",
		"db-uscite",
		"db-grafiche",
		"documenti",
		"tasks"
	]);
});
