"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SERVER = path.join(__dirname, "..", "..", "lib", "mcp-pagina.mjs");
const BIG = 200_000;

// Il sito di prova finto: registra ogni richiesta che arriva.
let site;
let port;
const requests = [];

beforeAll(async () => {
	site = http.createServer((req, res) => {
		requests.push(`${req.method} ${req.url}`);
		if (req.url === "/vai") {
			res.writeHead(302, { Location: "http://evil.example/" });
			return res.end();
		}
		if (req.url === "/grande") {
			res.writeHead(200, { "Content-Type": "text/plain" });
			return res.end("a".repeat(BIG + 5000));
		}
		if (req.url === "/manca") {
			res.writeHead(404, { "Content-Type": "text/html" });
			return res.end("<p>Pagina non trovata</p>");
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=UTF-8" });
		res.end(`<h1>Benvenuto</h1><p>${req.url}</p>`);
	});
	await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
	port = site.address().port;
});

afterAll(() => new Promise(resolve => site.close(resolve)));

// Il server MCP come lo avvia Claude Code: un processo, JSON-RPC a righe su
// stdin e stdout.
// `args` in più: la porta con --porta (la cartella di lavoro di un agente).
function startServer(args = [], env = { SITO_AGENTE_PORT: String(port) }) {
	const child = spawn(process.execPath, [SERVER, ...args], {
		env: { PATH: process.env.PATH, ...env },
		stdio: ["pipe", "pipe", "pipe"]
	});
	const waiting = new Map();
	const unexpected = [];
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", chunk => (stderr += chunk));
	// Un server che muore chiude le richieste ancora aperte invece di lasciarle appese.
	const closed = new Promise(resolve =>
		child.on("close", code => {
			for (const [, { reject }] of waiting)
				reject(new Error(`server chiuso (${code}): ${stderr}`));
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
	const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
	return {
		unexpected,
		send,
		request(method, params) {
			const id = next++;
			const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
			send({ jsonrpc: "2.0", id, method, params });
			return reply;
		},
		stop() {
			child.stdin.end();
			return closed;
		}
	};
}

let mcp;
beforeEach(() => {
	requests.length = 0;
	mcp = startServer();
});
afterEach(() => mcp.stop());

const call = percorso =>
	mcp.request("tools/call", { name: "pagina", arguments: { percorso } }).then(m => m.result);

test("initialize risponde con serverInfo e lo strumento tools", async () => {
	const { result } = await mcp.request("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "prova", version: "1" }
	});
	assert.equal(result.protocolVersion, "2025-06-18");
	assert.equal(typeof result.serverInfo.name, "string");
	assert.ok(result.capabilities.tools);
	// La notifica non ha risposta.
	mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" });
	await mcp.request("ping");
	expect(mcp.unexpected).toStrictEqual([]);
});

test("tools/list: un solo strumento, pagina, con il percorso obbligatorio", async () => {
	const { result } = await mcp.request("tools/list", {});
	expect(result.tools.map(tool => tool.name)).toStrictEqual(["pagina"]);
	expect(result.tools[0].inputSchema.required).toStrictEqual(["percorso"]);
});

test("pagina / restituisce lo stato e il corpo", async () => {
	const result = await call("/");
	assert.notEqual(result.isError, true);
	const { text } = result.content[0];
	assert.match(text, /200/);
	assert.match(text, /<h1>Benvenuto<\/h1>/);
	expect(requests).toStrictEqual(["GET /"]);
});

test("con --porta legge il sito su quella porta", async () => {
	await mcp.stop();
	mcp = startServer(["--porta", String(port)], {});
	const { content } = await call("/chi-siamo/");
	assert.match(content[0].text, /Benvenuto/);
	expect(requests).toStrictEqual(["GET /chi-siamo/"]);
});

// Un secondo sito finto, per un agente con più siti locali.
async function secondSite(body) {
	const other = http.createServer((req, res) => {
		requests.push(`ALTRO ${req.method} ${req.url}`);
		res.writeHead(200, { "Content-Type": "text/html" });
		res.end(body);
	});
	await new Promise(resolve => other.listen(0, "127.0.0.1", resolve));
	return other;
}

test("con più --porta la porta è obbligatoria e sceglie il sito", async () => {
	const other = await secondSite("<h1>Altro sito</h1>");
	const otherPort = other.address().port;
	try {
		await mcp.stop();
		mcp = startServer(["--porta", String(port), "--porta", String(otherPort)], {});
		const { result } = await mcp.request("tools/list", {});
		const schema = result.tools[0].inputSchema;
		expect(schema.required).toStrictEqual(["percorso", "porta"]);
		expect(schema.properties.porta.enum).toStrictEqual([port, otherPort]);
		assert.match(result.tools[0].description, new RegExp(`127\\.0\\.0\\.1:${otherPort}`));
		const read = porta =>
			mcp
				.request("tools/call", { name: "pagina", arguments: { percorso: "/", porta } })
				.then(m => m.result);
		assert.match((await read(otherPort)).content[0].text, /Altro sito/);
		assert.match((await read(port)).content[0].text, /Benvenuto/);
		expect(requests).toStrictEqual(["ALTRO GET /", "GET /"]);
		requests.length = 0;
		// Senza porta, o con una non ammessa: errore e nessuna richiesta.
		for (const porta of [undefined, 1, String(otherPort)]) {
			const bad = await read(porta);
			assert.equal(bad.isError, true);
			assert.match(bad.content[0].text, /Porta non valida/);
		}
		expect(requests).toStrictEqual([]);
	} finally {
		await new Promise(resolve => other.close(resolve));
	}
});

test("con un sito solo la porta si può omettere, ma non cambiare", async () => {
	const { result } = await mcp.request("tools/list", {});
	expect(result.tools[0].inputSchema.properties.porta).toBeUndefined();
	const bad = await mcp
		.request("tools/call", { name: "pagina", arguments: { percorso: "/", porta: port + 1 } })
		.then(m => m.result);
	assert.equal(bad.isError, true);
	expect(requests).toStrictEqual([]);
});

test("pagina porta percorso e query così come sono", async () => {
	const { content } = await call("/prezzi/?piano=pro");
	assert.match(content[0].text, /<p>\/prezzi\/\?piano=pro<\/p>/);
	expect(requests).toStrictEqual(["GET /prezzi/?piano=pro"]);
});

test("una pagina che manca è un 404, non un errore dello strumento", async () => {
	const result = await call("/manca");
	assert.notEqual(result.isError, true);
	assert.match(result.content[0].text, /404/);
	assert.match(result.content[0].text, /Pagina non trovata/);
});

test("i redirect non si seguono: tornano stato e Location", async () => {
	const { content } = await call("/vai");
	assert.match(content[0].text, /302/);
	assert.match(content[0].text, /http:\/\/evil\.example\//);
	expect(requests).toStrictEqual(["GET /vai"]);
});

test("il corpo si ferma a 200 000 caratteri", async () => {
	const { content } = await call("/grande");
	const { text } = content[0];
	assert.ok(text.includes("a".repeat(BIG)));
	assert.ok(!text.includes("a".repeat(BIG + 1)));
	assert.match(text, /tagliat/);
});

test("percorsi che possono uscire dalla 8093: errore e nessuna richiesta", async () => {
	const bad = [
		"//evil.example/",
		"/x@y",
		"http://evil.example/",
		"evil.example",
		"",
		"/a\\b",
		"/\\evil.example",
		"/a b",
		"/a\tb",
		"/a\nb",
		"/a\u0000b",
		"/a\u007fb",
		"/a b",
		// JSON.stringify li lascia così come sono: una riga che li contiene
		// resta una riga sola, e la richiesta ha la sua risposta.
		"/a\u2028b",
		"/a\u2029b"
	];
	for (const percorso of bad) {
		const result = await call(percorso);
		assert.equal(result.isError, true, JSON.stringify(percorso));
		assert.match(result.content[0].text, /Percorso non valido/);
	}
	for (const percorso of [undefined, 42, null]) {
		const { result } = await mcp.request("tools/call", {
			name: "pagina",
			arguments: { percorso }
		});
		assert.equal(result.isError, true, String(percorso));
	}
	expect(requests).toStrictEqual([]);
});

test("uno strumento sconosciuto e un metodo sconosciuto sono errori", async () => {
	const tool = await mcp.request("tools/call", { name: "shell", arguments: {} });
	assert.ok(tool.error || tool.result?.isError);
	const method = await mcp.request("resources/list", {});
	assert.equal(method.error.code, -32601);
});

test("sito spento: errore leggibile, il server resta su", async () => {
	site.closeAllConnections();
	await new Promise(resolve => site.close(resolve));
	try {
		const result = await call("/");
		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /non riuscita/);
		const { result: list } = await mcp.request("tools/list", {});
		assert.equal(list.tools.length, 1);
	} finally {
		await new Promise(resolve => site.listen(port, "127.0.0.1", resolve));
	}
});
