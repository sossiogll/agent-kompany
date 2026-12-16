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
const data = useTempData("ai-company-documenti-db-");
const services = dbServices();
const ApiService = require("../../services/api.service");
const TasksService = require("../../services/tasks.service");
const DocumentiService = require("../../services/documenti.service");
const { newToken } = require("../../lib/accesso");
const { MAX_BYTES, MAX_VIDEO_BYTES, TEXT_MAX } = require("../../lib/archivio");
const { orgMeta } = require("../../lib/db");
const { ORGS_DIR } = require("../../lib/paths");
const { documentiDir } = require("../../lib/store");

const ORG = "qrevely";
const BASE = `/api/orgs/${ORG}`;
const PERMESSI = { error: "Non hai i permessi per questa azione" };

let root;
let broker;
let port;
let wf;
// Il proprietario (amministratore di tutte) e un lettore di qrevely.
let cookie;
let lettore;
let opened;
let ritardo;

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
	ritardo = 0;
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-documenti-")));
	fs.mkdirSync(path.join(root, "public"));
	broker = new ServiceBroker({
		logger: false,
		dependencyInterval: 10,
		// Un tempo massimo per chiamata corto, come requestTimeout in produzione ma
		// più stretto, perché la prova di un'azione lenta non duri.
		requestTimeout: 800,
		middlewares: [
			{
				// Le azioni di scrittura dei file possono essere rallentate dalla prova.
				localAction: (next, action) =>
					["documenti.create", "documenti.replaceFile"].includes(action.name)
						? async ctx => {
								if (ritardo)
									await new Promise(resolve => setTimeout(resolve, ritardo));
								return next(ctx);
							}
						: next
			}
		]
	});
	for (const service of services) broker.createService(service);
	const api = broker.createService({
		...ApiService,
		// Qui orgs e agents non ci sono: l'api aspetta tasks e documenti.
		dependencies: ["tasks", "documenti"],
		settings: { ...ApiService.settings, port: 0, assets: { folder: path.join(root, "public") } }
	});
	const tasks = broker.createService({
		...TasksService,
		settings: { ...TasksService.settings, sourceRoot: root }
	});
	broker.createService(DocumentiService);
	broker.createService(runner);
	await broker.start();
	port = api.server.address().port;
	wf = tasks.workflow;
	await seedOrg(call);
	cookie = await ownerCookie(call);
	lettore = await memberCookie("Luca", "lettore");
});

afterEach(async () => {
	for (const req of opened) req.destroy();
	await wf.idle();
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

/**
 * Una richiesta al server delle prove. `body`: un oggetto (JSON), una stringa o
 * un Buffer così com'è. La risposta porta il corpo come Buffer e come testo.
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
				: Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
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
		// Il server può rispondere (413) prima di aver letto tutto il corpo.
		req.on("error", reject);
		req.end(payload);
	});
}

/**
 * Un corpo multipart/form-data: `fields` { nome: valore }, `files` una lista di
 * { field, name, content }. Restituisce { body, headers } per `request`.
 */
function multipart(fields = {}, files = []) {
	const boundary = `----prova${randomUUID()}`;
	const parts = [];
	for (const [name, value] of Object.entries(fields))
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
			)
		);
	for (const { field = "file", name, content, type = "application/octet-stream" } of files) {
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`
			),
			Buffer.isBuffer(content) ? content : Buffer.from(content),
			Buffer.from("\r\n")
		);
	}
	parts.push(Buffer.from(`--${boundary}--\r\n`));
	return {
		body: Buffer.concat(parts),
		headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` }
	};
}

// Carica un file come dalla bacheca: POST documenti, multipart.
function upload(name, content, fields = {}, { as = cookie } = {}) {
	const { body, headers } = multipart(fields, [{ name, content }]);
	return request("POST", `${BASE}/documenti`, { body, headers, as });
}

async function listDocs() {
	return (await request("GET", `${BASE}/documenti`)).json();
}

// Una connessione allo stream degli aggiornamenti (come in events.spec.js).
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

describe("caricare ed elencare", () => {
	test("un .md caricato: 201, poi nell'elenco con l'utente come autore", async () => {
		const r = await upload("piano.md", "# Piano\n", {
			titolo: "Il piano",
			tag: "SEO, piano,seo"
		});
		assert.equal(r.status, 201, r.text);
		const doc = r.json();
		expect(doc).toMatchObject({
			titolo: "Il piano",
			file: "piano.md",
			formato: "md",
			dimensione: 8,
			cartellaId: null,
			tag: ["seo", "piano"],
			autore: "Alessandro",
			autoreTipo: "persona",
			modificatoDa: "Alessandro",
			taskId: null
		});
		const { documenti, cartelle } = await listDocs();
		expect(cartelle).toStrictEqual([]);
		expect(documenti).toHaveLength(1);
		expect(documenti[0]).toMatchObject({
			id: doc.id,
			autore: "Alessandro",
			autoreTipo: "persona"
		});
		expect(documenti[0]).not.toHaveProperty("impronta");
		const one = await request("GET", `${BASE}/documenti/${doc.id}`);
		assert.equal(one.status, 200);
		expect(one.json()).toMatchObject({ id: doc.id, titolo: "Il piano" });
	});

	test("GET documenti?taskId= dà solo quelli del task", async () => {
		await upload("a.md", "a");
		const { documenti } = (await request("GET", `${BASE}/documenti?taskId=t-1`)).json();
		expect(documenti).toStrictEqual([]);

		// Un task vero con i suoi documenti, e uno di un task eliminato che aveva
		// lo stesso id: si vedono solo i suoi.
		const t = await wf.create(ORG, { titolo: "Piano", fase: "backlog" });
		const riga = fields =>
			call(
				"db-documenti.create",
				{ orgId: ORG, file: "x.md", formato: "md", taskId: t.id, ...fields },
				orgMeta(ORG)
			);
		const suo = await riga({ titolo: "Suo", taskCreato: t.creato });
		const vecchio = await riga({ titolo: "Vecchio", taskCreato: "2026-01-01T08:00:00.000Z" });
		const perTask = async id =>
			(await request("GET", `${BASE}/documenti?taskId=${encodeURIComponent(id)}`))
				.json()
				.documenti.map(doc => doc.id);
		expect(await perTask(t.id)).toStrictEqual([suo.id]);
		const [letto] = (await listDocs()).documenti.filter(doc => doc.id === suo.id);
		assert.equal(letto.taskCreato, t.creato);
		// Eliminato il task, restano tutti e due con il suo id.
		await wf.remove(ORG, t.id);
		expect((await perTask(t.id)).sort()).toStrictEqual([suo.id, vecchio.id].sort());
	});

	test("in una cartella creata prima; un cartellaId vuoto vale senza cartella", async () => {
		const folder = await request("POST", `${BASE}/cartelle`, { body: { nome: "Piani" } });
		assert.equal(folder.status, 201, folder.text);
		const inside = await upload("a.md", "a", { cartellaId: String(folder.json().id) });
		assert.equal(inside.json().cartellaId, folder.json().id);
		const outside = await upload("b.md", "b", { cartellaId: "" });
		assert.equal(outside.status, 201, outside.text);
		assert.equal(outside.json().cartellaId, null);
	});

	test("un nome con un percorso si ripulisce e resta nella sua cartella", async () => {
		const r = await upload("../../x.md", "x");
		assert.equal(r.status, 201, r.text);
		const doc = r.json();
		assert.equal(doc.file, "x.md");
		const file = path.join(documentiDir(ORGS_DIR, ORG), String(doc.id), "x.md");
		assert.equal(fs.readFileSync(file, "utf8"), "x");
	});

	test("nessun file: 400 «Manca il file»", async () => {
		const { body, headers } = multipart({ titolo: "senza file" });
		const r = await request("POST", `${BASE}/documenti`, { body, headers });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Manca il file" });
	});

	test("due file: 400 «Un file per volta», nessun documento", async () => {
		const { body, headers } = multipart({}, [
			{ name: "a.md", content: "a" },
			{ name: "b.md", content: "b" }
		]);
		const r = await request("POST", `${BASE}/documenti`, { body, headers });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Un file per volta" });
		expect((await listDocs()).documenti).toStrictEqual([]);
	});

	test("25 MB e un byte: 413, nessun documento", async () => {
		const r = await upload("grande.txt", Buffer.alloc(MAX_BYTES + 1, 0x61));
		assert.equal(r.status, 413);
		expect(r.json()).toStrictEqual({ error: "File troppo grande: al più 25 MB" });
		expect((await listDocs()).documenti).toStrictEqual([]);
	});

	test("un video oltre 25 MB passa, un'immagine della stessa dimensione no", async () => {
		const video = await upload("clip.mp4", Buffer.alloc(MAX_BYTES + 1, 0x61));
		assert.equal(video.status, 201, video.text);
		assert.equal(video.json().dimensione, MAX_BYTES + 1);
		const immagine = await upload("foto.png", Buffer.alloc(MAX_BYTES + 1, 0x61));
		assert.equal(immagine.status, 413);
		expect(immagine.json()).toStrictEqual({ error: "File troppo grande: al più 25 MB" });
		assert.equal((await listDocs()).documenti.length, 1);
		assert.ok(MAX_VIDEO_BYTES > MAX_BYTES);
	});

	test("25 MB giusti passano", async () => {
		const r = await upload("grande.txt", Buffer.alloc(MAX_BYTES, 0x61));
		assert.equal(r.status, 201, r.text);
		assert.equal(r.json().dimensione, MAX_BYTES);
	});

	test("un corpo JSON al posto del multipart: 400", async () => {
		const r = await request("POST", `${BASE}/documenti`, { body: { file: "a.md" } });
		assert.equal(r.status, 400);
		expect((await listDocs()).documenti).toStrictEqual([]);
	});

	test("un modulo tronco a metà del file: 400, il server resta su", async () => {
		const { body, headers } = multipart({}, [{ name: "a.md", content: "a".repeat(1000) }]);
		const r = await request("POST", `${BASE}/documenti`, {
			body: body.subarray(0, body.length - 600),
			headers
		});
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Caricamento non valido" });
		expect((await listDocs()).documenti).toStrictEqual([]);
	});

	test("un file in un altro campo non conta: 400 «Manca il file»", async () => {
		const { body, headers } = multipart({}, [{ field: "altro", name: "a.md", content: "a" }]);
		const r = await request("POST", `${BASE}/documenti`, { body, headers });
		assert.equal(r.status, 400);
		expect(r.json()).toStrictEqual({ error: "Manca il file" });
	});

	describe("il caricamento a pezzi", () => {
		// I temporanei di un caricamento rimasti nella cartella dei documenti.
		const temporanei = () => {
			const base = documentiDir(ORGS_DIR, ORG);
			return fs.existsSync(base)
				? fs.readdirSync(base).filter(nome => nome.startsWith(".caricamento-"))
				: [];
		};
		// Le prove su un file che sparisce a lavoro finito aspettano la risposta.
		const aspetta = () => new Promise(resolve => setTimeout(resolve, 50));

		test("un caricamento riuscito: il contenuto torna identico, nessun temporaneo", async () => {
			const contenuto = Buffer.from(Array.from({ length: 300000 }, (_, i) => i % 251));
			const r = await upload("blob.bin", contenuto);
			assert.equal(r.status, 201, r.text);
			assert.equal(r.json().dimensione, contenuto.length);
			const got = await request("GET", `${BASE}/documenti/${r.json().id}/file?scarica=1`);
			assert.ok(got.raw.equals(contenuto));
			assert.deepEqual([...temporanei()], []);
			const indice = fs.readFileSync(
				path.join(documentiDir(ORGS_DIR, ORG), "indice.md"),
				"utf8"
			);
			assert.ok(!indice.includes("caricamento"));
		});

		test("un video grande passa e non lascia temporanei; la sostituzione pure", async () => {
			const video = await upload("clip.mp4", Buffer.alloc(MAX_BYTES + 1, 0x62));
			assert.equal(video.status, 201, video.text);
			assert.deepEqual([...temporanei()], []);
			const { body, headers } = multipart({}, [{ name: "nuovo.mp4", content: "piccolo" }]);
			const put = await request("PUT", `${BASE}/documenti/${video.json().id}/file`, {
				body,
				headers
			});
			assert.equal(put.status, 200, put.text);
			assert.equal(put.json().dimensione, 7);
			assert.deepEqual([...temporanei()], []);
		});

		test("oltre il limite di un non video: 413 e nessun temporaneo", async () => {
			const r = await upload("foto.png", Buffer.alloc(MAX_BYTES + 1, 0x61));
			assert.equal(r.status, 413);
			expect(r.json()).toStrictEqual({ error: "File troppo grande: al più 25 MB" });
			await aspetta();
			assert.deepEqual([...temporanei()], []);
			// Lo stesso nella sostituzione.
			const { id } = (await upload("a.pdf", "%PDF")).json();
			const { body, headers } = multipart({}, [
				{ name: "b.pdf", content: Buffer.alloc(MAX_BYTES + 1, 0x61) }
			]);
			const put = await request("PUT", `${BASE}/documenti/${id}/file`, { body, headers });
			assert.equal(put.status, 413);
			await aspetta();
			assert.deepEqual([...temporanei()], []);
		});

		test("un modulo tronco, un secondo file o un nome non valido: nessun temporaneo", async () => {
			const tronco = multipart({}, [{ name: "a.md", content: "a".repeat(1000) }]);
			await request("POST", `${BASE}/documenti`, {
				body: tronco.body.subarray(0, tronco.body.length - 600),
				headers: tronco.headers
			});
			const due = multipart({}, [
				{ name: "a.md", content: "a" },
				{ name: "b.md", content: "b" }
			]);
			await request("POST", `${BASE}/documenti`, { body: due.body, headers: due.headers });
			const brutto = await upload(".env", "x");
			assert.equal(brutto.status, 400);
			await aspetta();
			assert.deepEqual([...temporanei()], []);
			assert.deepEqual((await listDocs()).documenti, []);
		});

		test("la connessione chiusa a metà: il temporaneo sparisce", async () => {
			const { body, headers } = multipart({}, [
				{ name: "a.md", content: "a".repeat(100000) }
			]);
			await new Promise((resolve, reject) => {
				const req = http.request({
					host: "127.0.0.1",
					port,
					method: "POST",
					path: `${BASE}/documenti`,
					headers: {
						Host: `127.0.0.1:${port}`,
						Cookie: cookie,
						Origin: `http://127.0.0.1:${port}`,
						...headers,
						"Content-Length": body.length
					}
				});
				req.on("error", () => {});
				req.write(body.subarray(0, 50000), err => {
					if (err) return reject(err);
					// Un po' di tempo perché il server cominci a scrivere, poi si chiude.
					return setTimeout(() => {
						req.destroy();
						resolve();
					}, 200);
				});
			});
			await aspetta();
			await aspetta();
			assert.deepEqual([...temporanei()], []);
			assert.deepEqual((await listDocs()).documenti, []);
		});

		test("un'azione più lenta di requestTimeout non fa fallire il caricamento né lo duplica", async () => {
			// Il documento nasce una volta sola, e la risposta è un successo.
			ritardo = 1600;
			const r = await upload("clip.mp4", "uno");
			assert.equal(r.status, 201, r.text);
			assert.equal((await listDocs()).documenti.length, 1);
			const { body, headers } = multipart({}, [{ name: "clip.mp4", content: "due" }]);
			const put = await request("PUT", `${BASE}/documenti/${r.json().id}/file`, {
				body,
				headers
			});
			assert.equal(put.status, 200, put.text);
			assert.equal(put.json().dimensione, 3);
			assert.deepEqual([...temporanei()], []);
		});

		test("un'organizzazione che non c'è: 404 e nessuna cartella creata", async () => {
			const r = await request("POST", "/api/orgs/fantasma/documenti", {
				...multipart({}, [{ name: "a.md", content: "a" }])
			});
			assert.equal(r.status, 404);
			assert.equal(fs.existsSync(path.join(ORGS_DIR, "fantasma")), false);
		});

		test("le azioni: una sorgente fuori dalla cartella dei documenti dell'organizzazione è 400", async () => {
			const fuori = path.join(root, "esterno.md");
			fs.writeFileSync(fuori, "dentro non va");
			const base = documentiDir(ORGS_DIR, ORG);
			fs.mkdirSync(base, { recursive: true });
			const valido = path.join(base, ".caricamento-00000000-0000-4000-8000-000000000000");
			fs.writeFileSync(valido, "ok");
			const casi = [
				"/etc/hosts",
				fuori,
				path.join(base, "indice.md"),
				path.join(base, "..", "org.json"),
				`${base}/../documenti/.caricamento-00000000-0000-4000-8000-000000000000`,
				".caricamento-00000000-0000-4000-8000-000000000000",
				path.join(base, "7", ".caricamento-00000000-0000-4000-8000-000000000000"),
				path.join(
					ORGS_DIR,
					"altra",
					"documenti",
					".caricamento-00000000-0000-4000-8000-000000000000"
				),
				42,
				""
			];
			for (const sorgente of casi) {
				await assert.rejects(
					call("documenti.create", { orgId: ORG, nomeFile: "x.md", sorgente }),
					error => error.status === 400 && error.message === "File non valido",
					String(sorgente)
				);
				await assert.rejects(
					call("documenti.replaceFile", {
						orgId: ORG,
						id: 1,
						nomeFile: "x.md",
						sorgente
					}),
					error => error.status === 400 && error.message === "File non valido",
					String(sorgente)
				);
			}
			assert.deepEqual((await listDocs()).documenti, []);
			// Quella al posto giusto invece vale.
			const ok = await call("documenti.create", {
				orgId: ORG,
				nomeFile: "x.md",
				sorgente: valido
			});
			assert.equal(ok.dimensione, 2);
			// Un'azione senza file né sorgente: 400 «Manca il file».
			await assert.rejects(
				call("documenti.create", { orgId: ORG, nomeFile: "x.md" }),
				error => error.status === 400 && error.message === "Manca il file"
			);
		});
	});

	test("un documento che non c'è: 404", async () => {
		assert.equal((await request("GET", `${BASE}/documenti/999`)).status, 404);
		assert.equal((await request("GET", `${BASE}/documenti/999/file`)).status, 404);
		assert.equal((await request("GET", `${BASE}/documenti/abc/file`)).status, 404);
	});
});

describe("multipart solo dove serve", () => {
	test("verso POST tasks: 403 «Formato non ammesso»", async () => {
		const { body, headers } = multipart({ titolo: "x" });
		const r = await request("POST", `${BASE}/tasks`, { body, headers });
		assert.equal(r.status, 403);
		expect(r.json()).toStrictEqual({ error: "Formato non ammesso" });
	});

	test("verso PATCH documenti/:id e PUT documenti/:id/testo: 403", async () => {
		const { id } = (await upload("a.md", "a")).json();
		const { body, headers } = multipart({ titolo: "x" });
		for (const [method, url] of [
			["PATCH", `${BASE}/documenti/${id}`],
			["PUT", `${BASE}/documenti/${id}/testo`],
			["POST", `${BASE}/documenti/${id}/file`],
			["POST", `${BASE}/cartelle`]
		]) {
			const r = await request(method, url, { body, headers });
			assert.equal(r.status, 403, `${method} ${url}`);
			expect(r.json()).toStrictEqual({ error: "Formato non ammesso" });
		}
	});

	test("anche il multipart vuole l'origine della bacheca", async () => {
		const { body, headers } = multipart({}, [{ name: "a.md", content: "a" }]);
		const r = await request("POST", `${BASE}/documenti`, {
			body,
			headers: { ...headers, Origin: "https://evil.example" }
		});
		assert.equal(r.status, 403);
		expect((await listDocs()).documenti).toStrictEqual([]);
	});
});

describe("ruoli", () => {
	test("un lettore legge; caricare, cambiare ed eliminare: 403", async () => {
		const { id } = (await upload("a.md", "a")).json();
		const folder = (await request("POST", `${BASE}/cartelle`, { body: { nome: "C" } })).json();
		const as = lettore;
		assert.equal((await request("GET", `${BASE}/documenti`, { as })).status, 200);
		assert.equal((await request("GET", `${BASE}/documenti/${id}`, { as })).status, 200);
		assert.equal((await request("GET", `${BASE}/documenti/${id}/file`, { as })).status, 200);

		const file = multipart({}, [{ name: "b.md", content: "b" }]);
		const denied = [
			["POST", `${BASE}/documenti`, file],
			["PUT", `${BASE}/documenti/${id}/file`, file],
			["PATCH", `${BASE}/documenti/${id}`, { body: { titolo: "x" } }],
			["PUT", `${BASE}/documenti/${id}/testo`, { body: { testo: "x" } }],
			["DELETE", `${BASE}/documenti/${id}`, {}],
			["POST", `${BASE}/cartelle`, { body: { nome: "D" } }],
			["PATCH", `${BASE}/cartelle/${folder.id}`, { body: { nome: "E" } }],
			["DELETE", `${BASE}/cartelle/${folder.id}`, {}]
		];
		for (const [method, url, opts] of denied) {
			const r = await request(method, url, { ...opts, as });
			assert.equal(r.status, 403, `${method} ${url}: ${r.text}`);
			expect(r.json()).toStrictEqual(PERMESSI);
		}
		const { documenti, cartelle } = await listDocs();
		expect(documenti.map(doc => [doc.id, doc.titolo])).toStrictEqual([[id, "a"]]);
		expect(cartelle.map(c => c.nome)).toStrictEqual(["C"]);
	});

	test("un membro carica a suo nome", async () => {
		const membro = await memberCookie("Marco", "membro");
		const r = await upload("m.md", "m", {}, { as: membro });
		assert.equal(r.status, 201, r.text);
		expect(r.json()).toMatchObject({ autore: "Marco", autoreTipo: "persona" });
		const patched = await request("PATCH", `${BASE}/documenti/${r.json().id}`, {
			body: { titolo: "Nuovo" },
			as: membro
		});
		expect(patched.json()).toMatchObject({ titolo: "Nuovo", modificatoDa: "Marco" });
	});

	test("senza sessione: 401", async () => {
		const r = await request("GET", `${BASE}/documenti`, { as: null });
		assert.equal(r.status, 401);
	});
});

describe("il file", () => {
	test("un .md: text/plain inline; con ?scarica=1 attachment; sempre nosniff", async () => {
		const { id } = (await upload("piano è.md", "# Piano\n")).json();
		const r = await request("GET", `${BASE}/documenti/${id}/file`);
		assert.equal(r.status, 200);
		assert.equal(r.text, "# Piano\n");
		assert.equal(r.headers["content-type"], "text/plain; charset=utf-8");
		assert.equal(r.headers["content-disposition"], "inline; filename*=UTF-8''piano%20e.md");
		assert.equal(r.headers["x-content-type-options"], "nosniff");
		assert.equal(r.headers["cache-control"], "no-store");
		assert.equal(
			r.headers["content-security-policy"],
			"default-src 'none'; frame-ancestors 'self'"
		);
		assert.equal(r.headers["content-length"], "8");

		const down = await request("GET", `${BASE}/documenti/${id}/file?scarica=1`);
		assert.equal(down.status, 200);
		assert.equal(
			down.headers["content-disposition"],
			"attachment; filename*=UTF-8''piano%20e.md"
		);
		assert.equal(down.headers["x-content-type-options"], "nosniff");
	});

	test("i tipi delle anteprime", async () => {
		const cases = [
			["a.png", "image/png"],
			["a.JPG", "image/jpeg"],
			["a.jpeg", "image/jpeg"],
			["a.gif", "image/gif"],
			["a.webp", "image/webp"],
			["a.pdf", "application/pdf"],
			["a.csv", "text/plain; charset=utf-8"],
			["a.json", "text/plain; charset=utf-8"],
			["a.txt", "text/plain; charset=utf-8"]
		];
		for (const [name, type] of cases) {
			const { id } = (await upload(name, "x")).json();
			const r = await request("GET", `${BASE}/documenti/${id}/file`);
			assert.equal(r.headers["content-type"], type, name);
			assert.match(r.headers["content-disposition"], /^inline; /, name);
		}
	});

	describe("i video", () => {
		const CONTENUTO = "0123456789abcdefghij";

		async function video(name = "clip.mp4") {
			const r = await upload(name, CONTENUTO);
			assert.equal(r.status, 201, r.text);
			return r.json().id;
		}

		test("i tipi: mp4, mov, webm in linea, con Accept-Ranges", async () => {
			const cases = [
				["a.mp4", "video/mp4"],
				["a.MOV", "video/quicktime"],
				["a.webm", "video/webm"]
			];
			for (const [name, type] of cases) {
				const id = await video(name);
				const r = await request("GET", `${BASE}/documenti/${id}/file`);
				assert.equal(r.status, 200, name);
				assert.equal(r.headers["content-type"], type, name);
				assert.match(r.headers["content-disposition"], /^inline; /, name);
				assert.equal(r.headers["accept-ranges"], "bytes", name);
				assert.equal(r.headers["x-content-type-options"], "nosniff", name);
				assert.equal(r.text, CONTENUTO, name);
			}
		});

		test("?scarica=1 lo scarica come allegato", async () => {
			const id = await video();
			const r = await request("GET", `${BASE}/documenti/${id}/file?scarica=1`);
			assert.match(r.headers["content-disposition"], /^attachment; /);
		});

		test("Range: bytes=0-9 risponde 206 con 10 byte e Content-Range", async () => {
			const id = await video();
			const r = await request("GET", `${BASE}/documenti/${id}/file`, {
				headers: { Range: "bytes=0-9" }
			});
			assert.equal(r.status, 206);
			assert.equal(r.text, CONTENUTO.slice(0, 10));
			assert.equal(r.raw.length, 10);
			assert.equal(r.headers["content-length"], "10");
			assert.equal(r.headers["content-range"], `bytes 0-9/${CONTENUTO.length}`);
			assert.equal(r.headers["content-type"], "video/mp4");
			assert.equal(r.headers["accept-ranges"], "bytes");
		});

		test("Range aperto e Range dalla fine", async () => {
			const id = await video();
			const aperto = await request("GET", `${BASE}/documenti/${id}/file`, {
				headers: { Range: "bytes=15-" }
			});
			assert.equal(aperto.status, 206);
			assert.equal(aperto.text, CONTENUTO.slice(15));
			assert.equal(aperto.headers["content-range"], "bytes 15-19/20");
			const fine = await request("GET", `${BASE}/documenti/${id}/file`, {
				headers: { Range: "bytes=-5" }
			});
			assert.equal(fine.status, 206);
			assert.equal(fine.text, CONTENUTO.slice(-5));
			assert.equal(fine.headers["content-range"], "bytes 15-19/20");
			// Un estremo oltre la fine si porta alla fine.
			const largo = await request("GET", `${BASE}/documenti/${id}/file`, {
				headers: { Range: "bytes=10-999" }
			});
			assert.equal(largo.status, 206);
			assert.equal(largo.headers["content-range"], "bytes 10-19/20");
		});

		test("un intervallo fuori dal file: 416 con Content-Range */dimensione", async () => {
			const id = await video();
			for (const range of ["bytes=999999999-", "bytes=20-25", "bytes=-0"]) {
				const r = await request("GET", `${BASE}/documenti/${id}/file`, {
					headers: { Range: range }
				});
				assert.equal(r.status, 416, range);
				assert.equal(r.headers["content-range"], "bytes */20", range);
			}
		});

		test("un Range che non si capisce si ignora: tutto il file", async () => {
			const id = await video();
			for (const range of ["pages=1-2", "bytes=a-b", "bytes=0-1,5-6", "bytes=5-2"]) {
				const r = await request("GET", `${BASE}/documenti/${id}/file`, {
					headers: { Range: range }
				});
				assert.equal(r.status, 200, range);
				assert.equal(r.text, CONTENUTO, range);
			}
		});

		test("un Range su un formato non video non cambia nulla", async () => {
			const { id } = (await upload("nota.md", "# Nota\n")).json();
			const r = await request("GET", `${BASE}/documenti/${id}/file`, {
				headers: { Range: "bytes=0-1" }
			});
			assert.equal(r.status, 200);
			assert.equal(r.text, "# Nota\n");
			assert.equal(r.headers["accept-ranges"], undefined);
		});
	});

	test("un .html, un .svg e un formato sconosciuto si scaricano soltanto", async () => {
		for (const name of ["pagina.html", "disegno.svg", "foglio.xlsx", "script.js"]) {
			const { id } = (await upload(name, "<script>alert(1)</script>")).json();
			const r = await request("GET", `${BASE}/documenti/${id}/file`);
			assert.equal(r.status, 200, name);
			assert.equal(r.headers["content-type"], "application/octet-stream", name);
			assert.match(r.headers["content-disposition"], /^attachment; filename\*=UTF-8''/, name);
			assert.equal(r.headers["x-content-type-options"], "nosniff", name);
		}
	});

	test("PUT testo cambia il contenuto scaricato; su un pdf: 400", async () => {
		const { id } = (await upload("nota.md", "prima")).json();
		const r = await request("PUT", `${BASE}/documenti/${id}/testo`, {
			body: { testo: "dopo" }
		});
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({ id, dimensione: 4, modificatoDa: "Alessandro" });
		assert.equal((await request("GET", `${BASE}/documenti/${id}/file`)).text, "dopo");

		const pdf = (await upload("a.pdf", "%PDF-1.4")).json();
		const bad = await request("PUT", `${BASE}/documenti/${pdf.id}/testo`, {
			body: { testo: "x" }
		});
		assert.equal(bad.status, 400);
		assert.equal((await request("GET", `${BASE}/documenti/${pdf.id}/file`)).text, "%PDF-1.4");
	});

	// Il testo arriva in JSON: oltre il limite di 1 MB delle altre rotte, fino
	// ai 2 MB dell'archivio, anche con a capo e virgolette che nel JSON
	// raddoppiano.
	test("PUT testo da 1,5 MB: si salva e si scarica identico", async () => {
		const { id } = (await upload("lungo.md", "prima")).json();
		const riga = 'Una riga con "virgolette", accenti àèì e un a capo\n';
		const testo = riga.repeat(Math.ceil((1.5 * 1024 * 1024) / Buffer.byteLength(riga)));
		assert.ok(JSON.stringify({ testo }).length > 1024 * 1024);
		const r = await request("PUT", `${BASE}/documenti/${id}/testo`, { body: { testo } });
		assert.equal(r.status, 200, r.text);
		assert.equal(r.json().dimensione, Buffer.byteLength(testo));
		const got = await request("GET", `${BASE}/documenti/${id}/file`);
		assert.ok(got.raw.equals(Buffer.from(testo, "utf8")));
	});

	test("PUT testo di 2 MB e un carattere: 413 «Testo troppo lungo», il file resta", async () => {
		const { id } = (await upload("lungo.md", "prima")).json();
		const r = await request("PUT", `${BASE}/documenti/${id}/testo`, {
			body: { testo: "a".repeat(TEXT_MAX + 1) }
		});
		assert.equal(r.status, 413);
		expect(r.json()).toStrictEqual({ error: "Testo troppo lungo: al più 2 MB" });
		assert.equal((await request("GET", `${BASE}/documenti/${id}/file`)).text, "prima");
	});

	test("un corpo JSON oltre 1 MB verso le altre rotte: 413 «Richiesta troppo grande»", async () => {
		const { id } = (await upload("nota.md", "prima")).json();
		const big = { titolo: "x".repeat(1024 * 1024 + 1) };
		for (const [method, url] of [
			["PATCH", `${BASE}/documenti/${id}`],
			["POST", `${BASE}/cartelle`],
			["POST", `${BASE}/tasks`],
			// Il percorso del testo con un altro metodo non ha il limite largo.
			["POST", `${BASE}/documenti/${id}/testo`]
		]) {
			const r = await request(method, url, { body: big });
			assert.equal(r.status, 413, `${method} ${url}`);
			expect(r.json()).toStrictEqual({ error: "Richiesta troppo grande" });
		}
		expect((await listDocs()).documenti[0].titolo).toBe("nota");
	});

	test("PUT file sostituisce il file: nome e formato nuovi", async () => {
		const { id } = (await upload("nota.md", "prima")).json();
		const { body, headers } = multipart({}, [{ name: "nota.pdf", content: "%PDF" }]);
		const r = await request("PUT", `${BASE}/documenti/${id}/file`, { body, headers });
		assert.equal(r.status, 200, r.text);
		expect(r.json()).toMatchObject({ id, file: "nota.pdf", formato: "pdf", dimensione: 4 });
		const got = await request("GET", `${BASE}/documenti/${id}/file`);
		assert.equal(got.text, "%PDF");
		assert.equal(got.headers["content-type"], "application/pdf");
	});

	test("PUT file oltre 25 MB: 413, il file di prima resta", async () => {
		const { id } = (await upload("nota.md", "prima")).json();
		const { body, headers } = multipart({}, [
			{ name: "nota.txt", content: Buffer.alloc(MAX_BYTES + 1, 0x61) }
		]);
		const r = await request("PUT", `${BASE}/documenti/${id}/file`, { body, headers });
		assert.equal(r.status, 413);
		assert.equal((await request("GET", `${BASE}/documenti/${id}/file`)).text, "prima");
	});

	test("DELETE toglie documento e file", async () => {
		const { id } = (await upload("nota.md", "x")).json();
		const r = await request("DELETE", `${BASE}/documenti/${id}`);
		assert.equal(r.status, 200, r.text);
		expect((await listDocs()).documenti).toStrictEqual([]);
		assert.equal(fs.existsSync(path.join(documentiDir(ORGS_DIR, ORG), String(id))), false);
		assert.equal((await request("GET", `${BASE}/documenti/${id}/file`)).status, 404);
	});
});

describe("cartelle", () => {
	test("PATCH sposta in una cartella; eliminata la cartella torna senza", async () => {
		const { id } = (await upload("a.md", "a")).json();
		const created = await request("POST", `${BASE}/cartelle`, { body: { nome: "Piani" } });
		assert.equal(created.status, 201, created.text);
		const folder = created.json();
		expect(folder).toStrictEqual({ id: folder.id, nome: "Piani", padreId: null });

		const moved = await request("PATCH", `${BASE}/documenti/${id}`, {
			body: { cartellaId: folder.id, tag: ["Uno"] }
		});
		assert.equal(moved.status, 200, moved.text);
		expect(moved.json()).toMatchObject({ cartellaId: folder.id, tag: ["uno"] });

		const renamed = await request("PATCH", `${BASE}/cartelle/${folder.id}`, {
			body: { nome: "Piani 2027" }
		});
		expect(renamed.json()).toStrictEqual({ id: folder.id, nome: "Piani 2027", padreId: null });

		const removed = await request("DELETE", `${BASE}/cartelle/${folder.id}`);
		assert.equal(removed.status, 200, removed.text);
		const { documenti, cartelle } = await listDocs();
		expect(cartelle).toStrictEqual([]);
		assert.equal(documenti[0].cartellaId, null);
	});

	test("una cartella che non c'è: 404", async () => {
		const r = await request("PATCH", `${BASE}/cartelle/999`, { body: { nome: "x" } });
		assert.equal(r.status, 404);
	});
});

describe("aggiornamenti", () => {
	test("dopo un caricamento lo stream manda l'evento documenti", async () => {
		const stream = await openStream();
		const r = await upload("a.md", "a");
		assert.equal(r.status, 201);
		const message = await stream.next(m => m.event === "documenti");
		expect(message.data).toStrictEqual({ orgId: ORG });
	});
});

test("l'api aspetta anche documenti", () => {
	expect(ApiService.dependencies).toContain("documenti");
	expect(DocumentiService.dependencies ?? []).not.toContain("api");
});
