"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const sqlite3 = require("sqlite3");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-mcp-cervello-");
const services = dbServices();
const { orgMeta } = require("../../lib/db");
const { orgDbPath } = require("../../lib/paths");
const { createCervello } = require("../../lib/cervello");
const { apriSolaLettura } = require("../../lib/cervello-lettura");

const SERVER = path.join(__dirname, "..", "..", "lib", "mcp-cervello.mjs");
const ORG = "qrevely";
const CONFERMA = "(da rivedere: non confermata)";

let broker;
let cervello;
let mcp;

const raw = (action, params, opts) => broker.call(action, params, opts);
const call = (action, params) => broker.call(action, params, orgMeta(ORG));
const PERSONA = { nome: "Alessandro" };
const SOFIA = { tipo: "dipendente", nome: "Sofia", taskId: "t-1", taskTitolo: "Analisi" };

// Il server MCP come lo avvia Claude Code: un processo, JSON-RPC a righe su
// stdin e stdout.
function startServer(args = ["--db", orgDbPath(ORG), "--org", ORG], server = SERVER) {
	const child = spawn(process.execPath, [server, ...args], {
		env: { PATH: process.env.PATH },
		stdio: ["pipe", "pipe", "pipe"]
	});
	const waiting = new Map();
	const unexpected = [];
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", chunk => (stderr += chunk));
	let code = null;
	const closed = new Promise(resolve =>
		child.on("close", exit => {
			code = exit;
			for (const [, { reject }] of waiting)
				reject(new Error(`server chiuso (${exit}): ${stderr}`));
			waiting.clear();
			resolve();
		})
	);
	let buffer = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", chunk => {
		buffer += chunk;
		const lines = buffer.split("\n");
		buffer = lines.pop();
		for (const line of lines.filter(Boolean)) {
			const message = JSON.parse(line);
			const pending = waiting.get(message.id);
			if (pending) {
				waiting.delete(message.id);
				pending.resolve(message);
			} else unexpected.push(message);
		}
	});
	let next = 1;
	return {
		unexpected,
		closed,
		stderr: () => stderr,
		code: () => code,
		request(method, params) {
			const id = next++;
			const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
			child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			return reply;
		},
		stop() {
			child.stdin.end();
			return closed;
		}
	};
}

// Una chiamata a uno strumento: { testo, errore }.
async function usa(nome, argomenti = {}) {
	const { result, error } = await mcp.request("tools/call", { name: nome, arguments: argomenti });
	assert.equal(error, undefined, JSON.stringify(error));
	assert.equal(result.content.length, 1);
	assert.equal(result.content[0].type, "text");
	return { testo: result.content[0].text, errore: result.isError === true };
}

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	await seedOrg(raw, {
		id: ORG,
		agents: [{ nome: "Sofia", ruolo: "SEO", fornitore: "claude", body: "Sei Sofia." }]
	});
	cervello = createCervello({ call: raw });
});

afterEach(async () => {
	if (mcp) await mcp.stop();
	mcp = null;
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

const nota = (extra = {}) => ({
	titolo: "Parola chiave dell'articolo 8",
	argomento: "Blog",
	testo: "La parola chiave è «qr code dinamico gratis».",
	tipo: "decisione",
	stato: "confermata",
	...extra
});

const creaNote = async (note, chi = PERSONA) => {
	const fatte = [];
	for (const item of note) fatte.push(await cervello.crea(ORG, item, chi));
	return fatte;
};

async function documento(extra) {
	return call("db-documenti.create", {
		orgId: ORG,
		titolo: "Documento",
		file: "documento.md",
		formato: "md",
		dimensione: 10,
		tag: [],
		autore: "Sofia",
		autoreTipo: "dipendente",
		creato: Date.now(),
		modificato: Date.now(),
		modificatoDa: "Sofia",
		...extra
	});
}

async function task(extra) {
	return call("db-tasks.create", {
		orgId: ORG,
		titolo: "Task",
		agente: "Sofia",
		fase: "da-fare",
		lavoro: "",
		sessione: "",
		errore: "",
		avviso: "",
		creato: new Date().toISOString(),
		richiesta: "",
		trovato: "",
		documenti: [],
		note: "",
		...extra
	});
}

describe("il protocollo", () => {
	test("initialize, ping e l'elenco dei tre strumenti", async () => {
		mcp = startServer();
		const { result } = await mcp.request("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "prova", version: "1" }
		});
		assert.equal(result.serverInfo.name, "cervello");
		assert.ok(result.capabilities.tools);
		await mcp.request("ping");
		const { result: elenco } = await mcp.request("tools/list", {});
		expect(elenco.tools.map(t => t.name)).toStrictEqual(["cerca", "leggi", "argomenti"]);
		const cerca = elenco.tools[0];
		assert.deepEqual(cerca.inputSchema.properties.tipo.enum, ["note", "documenti", "task"]);
		assert.deepEqual(cerca.inputSchema.required, ["testo"]);
		assert.deepEqual(elenco.tools[1].inputSchema.required, ["id"]);
		expect(mcp.unexpected).toStrictEqual([]);
	});

	test("uno strumento o un metodo sconosciuto: errore del protocollo", async () => {
		mcp = startServer();
		const strumento = await mcp.request("tools/call", { name: "scrivi", arguments: {} });
		assert.equal(strumento.error.code, -32602);
		const metodo = await mcp.request("resources/list", {});
		assert.equal(metodo.error.code, -32601);
	});

	test("sqlite3 che non si carica: il server risponde lo stesso a initialize e tools/list, e cerca dà un errore leggibile", async () => {
		// Il server e la lettura copiati fuori dal programma: da lì sqlite3 non si trova.
		const fuori = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-mcp-senza-sqlite-"));
		try {
			for (const file of ["mcp-cervello.mjs", "cervello-lettura.js"])
				fs.copyFileSync(path.join(path.dirname(SERVER), file), path.join(fuori, file));
			mcp = startServer(undefined, path.join(fuori, "mcp-cervello.mjs"));
			const { result } = await mcp.request("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "prova", version: "1" }
			});
			assert.equal(result.serverInfo.name, "cervello");
			const { result: elenco } = await mcp.request("tools/list", {});
			expect(elenco.tools.map(t => t.name)).toStrictEqual(["cerca", "leggi", "argomenti"]);
			for (const [nome, argomenti] of [
				["cerca", { testo: "qualcosa" }],
				["cerca", { testo: "qualcosa", tipo: "documenti" }],
				["leggi", { id: 1 }],
				["argomenti", {}]
			]) {
				const risposta = await usa(nome, argomenti);
				assert.equal(risposta.errore, true, nome);
				assert.match(risposta.testo, /^Il cervello non è leggibile: sqlite3 non si carica/);
			}
			expect(mcp.unexpected).toStrictEqual([]);
			assert.equal(mcp.code(), null);
		} finally {
			fs.rmSync(fuori, { recursive: true, force: true });
		}
	});

	test("senza --db o --org il server non parte", async () => {
		for (const args of [[], ["--db", orgDbPath(ORG)], ["--org", ORG]]) {
			const server = startServer(args);
			await server.closed;
			assert.equal(server.code(), 1);
			assert.match(server.stderr(), /cervello/i);
		}
	});
});

describe("cerca nelle note", () => {
	test("una riga per nota con id, titolo, argomento, stato e le prime lettere; le da rivedere con l'avviso davanti", async () => {
		const [confermata, daRivedere] = await creaNote([
			nota({ testo: "qr code dinamico gratis ".repeat(30) }),
			nota({
				titolo: "Altra idea sulla parola chiave",
				argomento: "SEO",
				tipo: "lezione",
				stato: "da-rivedere",
				fonte: SOFIA
			})
		]);
		mcp = startServer();
		const { testo, errore } = await usa("cerca", { testo: "parola chiave" });
		assert.equal(errore, false);
		const righe = testo.split("\n");
		assert.equal(righe.length, 2, testo);
		const mia = righe.find(r => r.includes("Parola chiave dell'articolo 8"));
		const sua = righe.find(r => r.includes("Altra idea"));
		assert.ok(mia.startsWith(`#${confermata.id} `), mia);
		assert.ok(mia.includes("Blog") && mia.includes("confermata"), mia);
		assert.ok(!mia.includes(CONFERMA), mia);
		assert.ok(sua.startsWith(`${CONFERMA} #${daRivedere.id} `), sua);
		assert.ok(sua.includes("SEO"), sua);
		// L'anteprima è di ~160 lettere: la nota ne ha 720, la riga resta corta.
		assert.ok(mia.length < 160 + 150, `${mia.length}`);
		assert.ok(mia.includes("qr code dinamico gratis"));
	});

	test("al più 10 risultati, e lo dice quando ce ne sono di più", async () => {
		await creaNote(
			Array.from({ length: 14 }, (_, i) =>
				nota({
					titolo: `Nota prezzi ${i}`,
					argomento: "Prezzi",
					testo: "il prezzo del piano"
				})
			)
		);
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "prezzi" });
		const righe = testo.split("\n");
		assert.equal(righe.filter(r => r.startsWith("#")).length, 10);
		assert.match(righe.at(-1), /^Ce ne sono altre/);
	});

	test("non mostra le scartate né le proposte di aggiornamento", async () => {
		const [base] = await creaNote([
			nota({ titolo: "Tono del marchio", testo: "diretto e caldo" })
		]);
		const [scartata] = await creaNote([
			nota({ titolo: "Tono vecchio", testo: "tono formale", stato: "da-rivedere" })
		]);
		await cervello.modifica(ORG, scartata.id, { stato: "scartata" }, PERSONA);
		await creaNote(
			[
				nota({
					titolo: "Tono del marchio",
					testo: "tono nuovo proposto",
					stato: "da-rivedere",
					sostituisce: base.id
				})
			],
			SOFIA
		);
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "tono" });
		assert.equal(testo.split("\n").length, 1, testo);
		assert.ok(testo.startsWith(`#${base.id} `));
	});

	test("niente trovato: lo dice, senza errore", async () => {
		await creaNote([nota()]);
		mcp = startServer();
		const vuoto = await usa("cerca", { testo: "elefante" });
		assert.equal(vuoto.errore, false);
		assert.match(vuoto.testo, /^Nessuna nota/);
	});

	test("un cervello vuoto non è un errore", async () => {
		mcp = startServer();
		const { testo, errore } = await usa("cerca", { testo: "qualcosa" });
		assert.equal(errore, false);
		assert.match(testo, /^Nessuna nota/);
	});

	test("una ricerca con la sintassi di FTS5 non rompe niente", async () => {
		await creaNote([nota({ titolo: "Piano dei prezzi", testo: "prezzo base e piano" })]);
		mcp = startServer();
		for (const testo of [
			'"',
			'"prezzi',
			"*",
			"prezzi*",
			"NEAR(a b)",
			"prezzi AND OR NOT",
			"titolo:prezzi",
			"a'b",
			"(((",
			"--",
			"^prezzi",
			"{x}",
			"\u0000\n",
			"   "
		]) {
			const risposta = await usa("cerca", { testo });
			assert.equal(risposta.errore, false, `${JSON.stringify(testo)}: ${risposta.testo}`);
		}
		const buona = await usa("cerca", { testo: '"prezzi"' });
		assert.match(buona.testo, /Piano dei prezzi/);
	});

	test("un testo che non è una stringa è un errore dello strumento, non del server", async () => {
		mcp = startServer();
		for (const argomenti of [
			{},
			{ testo: 5 },
			{ testo: ["a"] },
			{ testo: "a", tipo: "altro" }
		]) {
			const risposta = await usa("cerca", argomenti);
			assert.equal(risposta.errore, true, JSON.stringify(argomenti));
		}
		// Il server è vivo.
		const { testo } = await usa("argomenti");
		assert.ok(testo);
	});
});

describe("cerca nei documenti", () => {
	test("titolo, tag e nome del file, senza badare a maiuscole e accenti; non il contenuto", async () => {
		const piano = await documento({
			titolo: "Piano editoriale gennaio",
			file: "piano-editoriale.csv",
			formato: "csv",
			tag: ["seo", "Calendario"]
		});
		const prezzi = await documento({
			titolo: "Listino",
			file: "tariffe-città.md",
			tag: ["prezzi"]
		});
		await documento({ titolo: "Altro", file: "x.md", tag: ["altro"] });
		mcp = startServer();

		const perTitolo = await usa("cerca", { testo: "EDITORIALE", tipo: "documenti" });
		assert.equal(perTitolo.testo.split("\n").length, 1, perTitolo.testo);
		assert.ok(perTitolo.testo.includes("Piano editoriale gennaio"));
		assert.ok(perTitolo.testo.includes(`${piano.id}/piano-editoriale.csv`));
		assert.ok(perTitolo.testo.includes("seo, Calendario"));

		const perTag = await usa("cerca", { testo: "calendario", tipo: "documenti" });
		assert.ok(perTag.testo.includes("Piano editoriale gennaio"));

		const perFile = await usa("cerca", { testo: "citta", tipo: "documenti" });
		assert.ok(perFile.testo.includes("Listino"), perFile.testo);
		assert.ok(perFile.testo.includes(`${prezzi.id}/`));

		const nessuno = await usa("cerca", { testo: "elefante", tipo: "documenti" });
		assert.equal(nessuno.errore, false);
		assert.match(nessuno.testo, /^Nessun documento/);
	});

	test("al più 10 risultati, i più recenti prima", async () => {
		for (let i = 0; i < 12; i++)
			await documento({ titolo: `Report ${i}`, file: `r${i}.md`, creato: 1000 + i });
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "report", tipo: "documenti" });
		const righe = testo.split("\n");
		// Dieci documenti e la riga che dice che ce ne sono altri.
		assert.equal(righe.length, 11);
		assert.ok(righe[0].includes("Report 11"));
		assert.match(righe[10], /^Ce ne sono altri/);
	});

	test("i documenti di un'altra organizzazione non si vedono", async () => {
		await documento({ titolo: "Mio" });
		await call("db-documenti.create", {
			orgId: "altra",
			titolo: "Di un'altra",
			file: "a.md",
			formato: "md",
			dimensione: 1,
			tag: [],
			creato: 1,
			modificato: 1
		});
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "altra", tipo: "documenti" });
		assert.match(testo, /^Nessun documento/);
	});
});

describe("cerca nei task", () => {
	test("solo i task aperti, con id, titolo, dipendente e fase", async () => {
		await task({ id: "t-aperto", titolo: "Scrivere l'articolo 8", fase: "in-lavorazione" });
		await task({ id: "t-fatto", titolo: "Articolo 7 scritto", fase: "fatto" });
		await task({ id: "t-backlog", titolo: "Articolo 9", agente: "Leo", fase: "backlog" });
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "articolo", tipo: "task" });
		const righe = testo.split("\n");
		assert.equal(righe.length, 2, testo);
		assert.ok(
			righe.some(r => r === "t-aperto · Scrivere l'articolo 8 · Sofia · in-lavorazione")
		);
		assert.ok(righe.some(r => r === "t-backlog · Articolo 9 · Leo · backlog"));
		assert.ok(!testo.includes("t-fatto"));
	});

	test("le fasi aperte sono le stesse che il flusso mette nel prompt", () => {
		const fasi = file => {
			const trovato = fs.readFileSync(file, "utf8").match(/FASI_APERTE\s*=\s*(\[[^\]]*\])/);
			assert.ok(trovato, `FASI_APERTE non trovata in ${file}`);
			return JSON.parse(trovato[1]);
		};
		expect(fasi(SERVER)).toStrictEqual(
			fasi(path.join(__dirname, "..", "..", "lib", "workflow.js"))
		);
	});

	test("al più 10 task", async () => {
		for (let i = 0; i < 13; i++) await task({ id: `t-${i}`, titolo: `Rifare pagina ${i}` });
		mcp = startServer();
		const { testo } = await usa("cerca", { testo: "pagina", tipo: "task" });
		const righe = testo.split("\n");
		assert.equal(righe.length, 11);
		assert.match(righe[10], /^Ce ne sono altri/);
	});
});

describe("leggi", () => {
	test("la nota intera con stato, fonte, collegate e citata da", async () => {
		const [calendario, scheda, citante] = await creaNote([
			nota({
				titolo: "Calendario del blog",
				tipo: "riferimento",
				testo: "Uscite di dicembre."
			}),
			nota({
				titolo: "Parola chiave dell'articolo 8",
				testo: "La parola è «qr code dinamico gratis». Vedi [[Calendario del blog]] e [[Non esiste]]."
			}),
			nota({
				titolo: "Idee per gennaio",
				testo: "Riprende [[Parola chiave dell'articolo 8]].",
				stato: "da-rivedere",
				fonte: SOFIA
			})
		]);
		mcp = startServer();
		const { testo, errore } = await usa("leggi", { id: scheda.id });
		assert.equal(errore, false);
		assert.ok(testo.includes("La parola è «qr code dinamico gratis»."));
		assert.ok(testo.includes("Parola chiave dell'articolo 8"));
		assert.ok(testo.includes("confermata"));
		assert.ok(testo.includes("Alessandro"));
		assert.ok(testo.includes(`#${calendario.id} Calendario del blog`));
		assert.ok(testo.includes("Non esiste"));
		assert.match(
			testo,
			new RegExp(
				`Citata da:[^\\n]*${CONFERMA.replace(/[()]/g, "\\$&")} #${citante.id} Idee per gennaio`
			)
		);
		assert.ok(!testo.startsWith(CONFERMA));
	});

	test("una nota da rivedere ha l'avviso in testa, anche se è una proposta", async () => {
		const [base] = await creaNote([nota({ testo: "testo vecchio" })]);
		const [rivedere, proposta] = await creaNote(
			[
				nota({
					titolo: "Un'idea",
					testo: "forse così",
					stato: "da-rivedere",
					fonte: SOFIA
				}),
				nota({
					testo: "testo nuovo",
					stato: "da-rivedere",
					sostituisce: base.id,
					fonte: SOFIA
				})
			],
			SOFIA
		);
		mcp = startServer();
		for (const id of [rivedere.id, proposta.id]) {
			const { testo } = await usa("leggi", { id });
			assert.ok(testo.startsWith(CONFERMA), testo);
			assert.ok(testo.includes("Sofia"), testo);
		}
		const { testo } = await usa("leggi", { id: proposta.id });
		assert.ok(testo.includes(`#${base.id}`), "la proposta dice quale nota vuole cambiare");
	});

	test("collegata a e citata da: al più 20 voci, poi «e altre N»", async () => {
		const [hub] = await creaNote([nota({ titolo: "Hub", testo: "Centro." })]);
		const satelliti = await creaNote(
			Array.from({ length: 25 }, (_, i) =>
				nota({
					titolo: `Satellite ${String(i + 1).padStart(2, "0")}`,
					testo: "Vedi [[Hub]]."
				})
			)
		);
		const elencoLink = satelliti.map(n => `[[${n.titolo}]]`).join(" ");
		await cervello.modifica(ORG, hub.id, { testo: `Centro: ${elencoLink}` }, PERSONA);
		mcp = startServer();
		const { testo } = await usa("leggi", { id: hub.id });
		for (const parte of ["Collegata a: ", "Citata da: "]) {
			const riga = testo.split("\n\n").find(r => r.startsWith(parte));
			assert.ok(riga, parte);
			expect(riga.match(/#\d+ Satellite/g)).toHaveLength(20);
			assert.ok(riga.endsWith("; e altre 5"), riga);
		}
		// Una nota con meno di 20 voci non ha il resto.
		const { testo: breve } = await usa("leggi", { id: satelliti[0].id });
		assert.ok(!breve.includes("e altre"), breve);
	});

	test("«Contraddice la nota confermata #N» solo finché quella nota è confermata", async () => {
		const [confermata] = await creaNote([nota({ titolo: "Regola" })]);
		const [contraria] = await creaNote(
			[
				nota({
					titolo: "Contraria",
					stato: "da-rivedere",
					contrasto: confermata.id,
					fonte: SOFIA
				})
			],
			SOFIA
		);
		mcp = startServer();
		const frase = `Contraddice la nota confermata #${confermata.id}.`;
		assert.ok((await usa("leggi", { id: contraria.id })).testo.includes(frase));
		// La nota di riferimento non è più confermata: il contrasto non si dice.
		await cervello.modifica(ORG, confermata.id, { stato: "da-rivedere" }, PERSONA);
		const dopo = await usa("leggi", { id: contraria.id });
		assert.equal(dopo.errore, false);
		assert.ok(!dopo.testo.includes("Contraddice"), dopo.testo);
	});

	test("un id che non c'è, scartato, non numerico o di un'altra org: errore chiaro, senza lanciare", async () => {
		const [scartata] = await creaNote([nota({ stato: "da-rivedere", fonte: SOFIA })], SOFIA);
		await cervello.modifica(ORG, scartata.id, { stato: "scartata" }, PERSONA);
		mcp = startServer();
		for (const id of [9999, scartata.id, "abc", -1, 1.5, null]) {
			const risposta = await usa("leggi", { id });
			assert.equal(risposta.errore, true, `${id}`);
			assert.match(risposta.testo, /Nota non trovata|id/i);
		}
		assert.equal((await usa("leggi", {})).errore, true);
		// Un id scritto come testo («12») vale quanto il numero.
		const [viva] = await creaNote([nota({ titolo: "Viva" })]);
		assert.equal((await usa("leggi", { id: String(viva.id) })).errore, false);
	});
});

describe("argomenti", () => {
	test("una riga per argomento con le confermate e le da rivedere; le scartate non contano", async () => {
		const note = await creaNote([
			nota({ titolo: "a", argomento: "Blog" }),
			nota({ titolo: "b", argomento: "Blog" }),
			nota({ titolo: "c", argomento: "Blog", stato: "da-rivedere", fonte: SOFIA }),
			nota({ titolo: "d", argomento: "Marchio" }),
			nota({ titolo: "e", argomento: "Marchio", stato: "da-rivedere", fonte: SOFIA })
		]);
		await cervello.modifica(ORG, note[4].id, { stato: "scartata" }, PERSONA);
		mcp = startServer();
		const { testo } = await usa("argomenti");
		expect(testo.split("\n")).toStrictEqual([
			"Blog: 2 confermate, 1 da rivedere",
			"Marchio: 1 confermata, 0 da rivedere"
		]);
	});

	test("un cervello vuoto lo dice", async () => {
		mcp = startServer();
		const { testo, errore } = await usa("argomenti");
		assert.equal(errore, false);
		assert.match(testo, /vuoto|nessuna nota/i);
	});
});

describe("sola lettura", () => {
	test("l'handle del server rifiuta ogni scrittura, mentre il programma scrive", async () => {
		await creaNote([nota()]);
		const handle = await apriSolaLettura(sqlite3, orgDbPath(ORG));
		try {
			const esegui = sql =>
				new Promise((resolve, reject) =>
					handle.run(sql, errore => (errore ? reject(errore) : resolve()))
				);
			for (const sql of [
				"INSERT INTO note (orgId, titolo) VALUES ('qrevely', 'x')",
				"UPDATE note SET titolo = 'cambiato'",
				"DELETE FROM note",
				"DROP TABLE note",
				"CREATE TABLE intruso (a)",
				"INSERT INTO note_fts (rowid, titolo, argomento, testo) VALUES (99, 'x', 'y', 'z')"
			]) {
				await assert.rejects(esegui(sql), /readonly|read-only|attempt to write/i, sql);
			}
		} finally {
			await new Promise(resolve => handle.close(resolve));
		}
		const [{ n }] = await call("db-note.leggiSql", {
			sql: "SELECT COUNT(*) AS n FROM note",
			params: []
		});
		assert.equal(n, 1);
	});

	test("il server legge anche le note scritte dopo che è partito (WAL, programma acceso)", async () => {
		mcp = startServer();
		assert.match((await usa("cerca", { testo: "tono" })).testo, /^Nessuna nota/);
		await creaNote([nota({ titolo: "Tono del marchio", testo: "diretto" })]);
		assert.match((await usa("cerca", { testo: "tono" })).testo, /Tono del marchio/);
	});

	test("il database che manca: errore dello strumento, e il file non viene creato", async () => {
		const manca = path.join(path.dirname(orgDbPath(ORG)), "non-c-e.sqlite");
		mcp = startServer(["--db", manca, "--org", ORG]);
		for (const [nome, argomenti] of [
			["cerca", { testo: "x" }],
			["leggi", { id: 1 }],
			["argomenti", {}]
		]) {
			const risposta = await usa(nome, argomenti);
			assert.equal(risposta.errore, true, nome);
			assert.match(risposta.testo, /cervello/i);
		}
		assert.ok(!fs.existsSync(manca));
		assert.ok(!fs.existsSync(`${manca}-wal`));
	});

	test("senza la tabella delle note (organizzazione che non ha mai usato il cervello): cervello vuoto", async () => {
		// Un database con le sole tabelle dell'organizzazione: lo creo senza il servizio delle note.
		const vuoto = path.join(path.dirname(orgDbPath(ORG)), "vuoto.sqlite");
		await new Promise((resolve, reject) => {
			const db = new sqlite3.Database(vuoto, errore => {
				if (errore) return reject(errore);
				db.exec("CREATE TABLE tasks (id TEXT)", errore2 => {
					db.close(() => (errore2 ? reject(errore2) : resolve()));
				});
			});
		});
		mcp = startServer(["--db", vuoto, "--org", ORG]);
		assert.match((await usa("cerca", { testo: "x" })).testo, /^Nessuna nota/);
		assert.match((await usa("argomenti")).testo, /vuoto|nessuna nota/i);
		assert.equal((await usa("leggi", { id: 1 })).errore, true);
	});
});
