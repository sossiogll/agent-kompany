"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { execFileSync, spawn } = require("node:child_process");

const SERVER = path.join(__dirname, "..", "..", "lib", "mcp-browser.mjs");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HAS_CHROME = fs.existsSync(CHROME);
const LOOPBACK = { AI_COMPANY_BROWSER_TEST_ALLOW_LOOPBACK: "1" };

// Senza Chrome i test che lo avviano si saltano, e lo dicono.
if (!HAS_CHROME) console.warn(`Chrome non c'è (${CHROME}): i test del browser sono saltati`);
const withChrome = HAS_CHROME ? test : test.skip;

jest.setTimeout(60_000);

// Il sito finto, su 127.0.0.1: registra ogni richiesta che arriva. Le
// richieste «spia» non devono arrivare mai.
let site;
let port;
const requests = [];
const LONG = 70_000;
// Le porte dei listener TCP del test dei canali.
const channels = {};

function page(res, html, status = 200) {
	res.writeHead(status, { "Content-Type": "text/html; charset=UTF-8" });
	res.end(html);
}

beforeAll(async () => {
	site = http.createServer((req, res) => {
		requests.push(`${req.method} ${req.url}`);
		const here = `http://127.0.0.1:${port}`;
		switch (req.url) {
			case "/":
				return page(
					res,
					`<!doctype html><title>Benvenuto</title>
					<h1>Ciao dal sito</h1><p>Un testo da leggere.</p>
					<a href="/prezzi/">Prezzi</a>
					<a href="https://esempio.it/x">Fuori</a>
					<a href="mailto:info@esempio.it">Scrivici</a>
					<img src="/ok.png">
					<img src="/lenta.png">
					<img src="http://localhost:${port}/spia-nome.png">
					<img src="/rimbalzo.png">
					<iframe src="/rimbalzo-frame"></iframe>
					<script>
						fetch("/spia-post", { method: "POST", body: "x" }).catch(() => {});
						navigator.sendBeacon("/spia-beacon", "x");
					</script>`
				);
			case "/lenta.png":
				// Tiene aperta la pagina: le richieste degli script fanno in tempo a partire.
				return setTimeout(() => {
					res.writeHead(200, { "Content-Type": "image/png" });
					res.end();
				}, 700);
			case "/ok.png":
				res.writeHead(200, { "Content-Type": "image/png" });
				return res.end();
			case "/rimbalzo.png":
				res.writeHead(302, { Location: `http://localhost:${port}/spia-rimbalzo.png` });
				return res.end();
			case "/rimbalzo-frame":
				res.writeHead(302, { Location: `http://localhost:${port}/spia-frame` });
				return res.end();
			case "/vai-dentro":
				res.writeHead(301, { Location: "/arrivo" });
				return res.end();
			case "/arrivo":
				return page(res, "<title>Arrivato</title><p>Sei arrivato.</p>");
			case "/vai-fuori":
				res.writeHead(302, { Location: "http://fuori.example/" });
				return res.end();
			case "/vai-locale":
				res.writeHead(302, { Location: `http://localhost:${port}/spia-redirect` });
				return res.end();
			case "/vai-file":
				res.writeHead(302, { Location: "file:///etc/passwd" });
				return res.end();
			case "/scappa":
				return page(
					res,
					`<title>Scappa</title><script>location.href = "http://localhost:${port}/spia-script";</script>`
				);
			case "/manca":
				return page(res, "<title>Manca</title><p>Pagina non trovata</p>", 404);
			case "/lungo":
				return page(res, `<title>Lungo</title><p>${"a".repeat(LONG)}</p>`);
			case "/link":
				return page(
					res,
					`<title>Link</title>${Array.from({ length: 250 }, (_, i) => `<a href="/p${i}">Pagina ${i}</a>`).join(" ")}`
				);
			case "/alta":
				return page(
					res,
					`<title>Alta</title><style>body{margin:0}</style><div style="height:6000px;background:#c33"></div>`
				);
			case "/bassa":
				return page(res, "<title>Bassa</title><p>Ciao</p>");
			case "/canali":
				// Canali che non passano da `route`: WebRTC (TURN su TCP), preconnect,
				// WebSocket. Le porte sono dei listener del test.
				return page(
					res,
					`<!doctype html><title>Canali</title>
					<link rel="preconnect" href="http://localhost:${channels.preconnect}">
					<link rel="dns-prefetch" href="http://localhost:${channels.preconnect}">
					<img src="/lentissima.png">
					<script>
						try { new WebSocket("ws://localhost:${channels.ws}/"); } catch {}
						try {
							const pc = new RTCPeerConnection({
								iceServers: [{ urls: "turn:localhost:${channels.turn}?transport=tcp", username: "u", credential: "c" }],
								iceTransportPolicy: "relay"
							});
							pc.createDataChannel("x");
							pc.createOffer().then(offer => pc.setLocalDescription(offer));
						} catch {}
					</script>`
				);
			case "/lentissima.png":
				return setTimeout(() => {
					res.writeHead(200, { "Content-Type": "image/png" });
					res.end();
				}, 2500);
			case "/rebind-pagina":
				return page(
					res,
					`<title>Rebind</title><img src="http://rimbalzo-img.esempio.it:${port}/spia-rebind-img"><img src="/lenta.png">`
				);
			case "/compresso":
				res.writeHead(200, {
					"Content-Type": "text/html; charset=UTF-8",
					"Content-Encoding": "gzip"
				});
				return res.end(zlib.gzipSync(`<title>Compresso</title><p>${"b".repeat(LONG)}</p>`));
			case "/vuoto-gzip":
				// Corpo vuoto con Content-Encoding: lo zlib da solo darebbe Z_BUF_ERROR.
				res.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "gzip" });
				return res.end();
			case "/ferma":
				// Non risponde mai: la chiamata deve finire da sola.
				return;
			default:
				return page(res, `<title>Altro</title><p>${req.url}</p>`);
		}
	});
	await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
	port = site.address().port;
});

afterAll(() => {
	site.closeAllConnections();
	return new Promise(resolve => site.close(resolve));
});

const tmpDirs = [];
function tmp() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-browser-"));
	tmpDirs.push(dir);
	return dir;
}
afterAll(() => tmpDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

// Il server MCP come lo avvia Claude Code: un processo, JSON-RPC a righe su
// stdin e stdout.
// La cartella del task è quella che contiene work/foto, come nel runner.
function startServer({ siti = ["127.0.0.1"], foto, env = LOOPBACK, args } = {}) {
	const task = foto && path.dirname(path.dirname(foto));
	const child = spawn(
		process.execPath,
		[
			SERVER,
			...(args ?? ["--siti", JSON.stringify(siti), "--foto", foto, "--cartella-task", task])
		],
		{ env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: "pipe" }
	);
	const waiting = new Map();
	const unexpected = [];
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", chunk => (stderr += chunk));
	const closed = new Promise(resolve =>
		child.on("close", code => {
			for (const [, { reject }] of waiting)
				reject(new Error(`server chiuso (${code}): ${stderr}`));
			waiting.clear();
			resolve({ code, stderr });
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
		child,
		closed,
		unexpected,
		send,
		request(method, params) {
			const id = next++;
			const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
			send({ jsonrpc: "2.0", id, method, params });
			return reply;
		},
		call(name, args) {
			return this.request("tools/call", { name, arguments: args }).then(m => m.result);
		},
		stop() {
			child.stdin.end();
			return closed;
		}
	};
}

let mcp;
let taskFolder;
let fotoDir;
beforeEach(() => {
	requests.length = 0;
	taskFolder = tmp();
	fs.mkdirSync(path.join(taskFolder, "work"));
	fotoDir = path.join(taskFolder, "work", "foto");
	mcp = startServer({ foto: fotoDir });
});
afterEach(() => mcp.stop());

const local = route => `http://127.0.0.1:${port}${route}`;
const spies = () => requests.filter(r => r.includes("spia"));

// I figli del server (Chrome) dopo la chiamata: devono essere già chiusi.
function children(pid) {
	try {
		return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim();
	} catch {
		return "";
	}
}

// Larghezza e altezza di un PNG, dall'intestazione IHDR.
function pngSize(file) {
	const data = fs.readFileSync(file);
	assert.equal(data.subarray(1, 4).toString("latin1"), "PNG");
	return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

test("initialize e tools/list: apri e foto, con url obbligatorio", async () => {
	const { result } = await mcp.request("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "prova", version: "1" }
	});
	assert.equal(result.serverInfo.name, "browser");
	assert.ok(result.capabilities.tools);
	mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" });
	const { result: list } = await mcp.request("tools/list", {});
	expect(list.tools.map(tool => tool.name)).toStrictEqual(["apri", "foto"]);
	for (const tool of list.tools) {
		expect(tool.inputSchema.required).toStrictEqual(["url"]);
		assert.equal(tool.inputSchema.additionalProperties, false);
	}
	expect(mcp.unexpected).toStrictEqual([]);
});

withChrome("apri restituisce stato, indirizzo, titolo, testo e link assoluti", async () => {
	const result = await mcp.call("apri", { url: local("/") });
	assert.notEqual(result.isError, true, result.content[0].text);
	const { text } = result.content[0];
	assert.match(text, /Stato HTTP: 200/);
	assert.ok(text.includes(`Indirizzo: ${local("/")}`), text);
	assert.match(text, /Titolo: Benvenuto/);
	assert.match(text, /Ciao dal sito/);
	assert.match(text, /Un testo da leggere\./);
	assert.ok(text.includes(`- Prezzi → ${local("/prezzi/")}`), text);
	assert.ok(text.includes("- Fuori → https://esempio.it/x"), text);
	assert.ok(text.includes("- Scrivici → mailto:info@esempio.it"), text);
	// Le risorse della pagina si caricano.
	assert.ok(requests.includes("GET /ok.png"), requests.join(", "));
	// Chrome è chiuso dopo la chiamata.
	assert.equal(children(mcp.child.pid), "");
});

withChrome(
	"apri: nessuna richiesta verso nomi locali, nemmeno via redirect, e solo GET",
	async () => {
		await mcp.call("apri", { url: local("/") });
		// Il tempo per gli script della pagina, se qualcosa sfuggisse.
		await new Promise(resolve => setTimeout(resolve, 300));
		expect(spies()).toStrictEqual([]);
		expect(requests.filter(r => !r.startsWith("GET "))).toStrictEqual([]);
		// I redirect delle risorse partono, la loro destinazione locale no.
		assert.ok(requests.includes("GET /rimbalzo.png"), requests.join(", "));
	}
);

withChrome("apri segue un redirect verso lo stesso sito", async () => {
	const result = await mcp.call("apri", { url: local("/vai-dentro") });
	assert.notEqual(result.isError, true, result.content[0].text);
	assert.ok(result.content[0].text.includes(`Indirizzo: ${local("/arrivo")}`));
	assert.match(result.content[0].text, /Sei arrivato\./);
	expect(requests).toStrictEqual(["GET /vai-dentro", "GET /arrivo"]);
});

withChrome("redirect verso host fuori elenco, locali o file: errore", async () => {
	for (const [route, host] of [
		["/vai-fuori", /fuori\.example.*non è fra i siti ammessi/],
		["/vai-locale", /localhost.*locale o privato/],
		["/vai-file", /file:/]
	]) {
		const result = await mcp.call("apri", { url: local(route) });
		assert.equal(result.isError, true, route);
		assert.match(result.content[0].text, /Redirect verso/, route);
		assert.match(result.content[0].text, host, route);
	}
	expect(spies()).toStrictEqual([]);
});

withChrome("una pagina che va da sola verso un host locale non arriva: errore", async () => {
	const result = await mcp.call("apri", { url: local("/scappa") });
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /Pagina bloccata: localhost è un indirizzo locale/);
	expect(spies()).toStrictEqual([]);
});

withChrome("una pagina che manca è un 404, non un errore dello strumento", async () => {
	const result = await mcp.call("apri", { url: local("/manca") });
	assert.notEqual(result.isError, true);
	assert.match(result.content[0].text, /Stato HTTP: 404/);
	assert.match(result.content[0].text, /Pagina non trovata/);
});

withChrome("testo al più 60 000 caratteri, link al più 200", async () => {
	const long = (await mcp.call("apri", { url: local("/lungo") })).content[0].text;
	assert.ok(long.includes("a".repeat(60_000)));
	assert.ok(!long.includes("a".repeat(60_001)));
	assert.match(long, /tagliato a 60000 caratteri/);
	const links = (await mcp.call("apri", { url: local("/link") })).content[0].text;
	assert.equal(links.split("\n").filter(line => line.startsWith("- Pagina ")).length, 200);
	assert.ok(links.includes(`- Pagina 199 → ${local("/p199")}`));
	assert.ok(!links.includes("Pagina 200 →"));
});

withChrome("foto scrive un PNG nuovo in --foto, della larghezza chiesta", async () => {
	const first = await mcp.call("foto", { url: local("/bassa"), larghezza: 400 });
	assert.notEqual(first.isError, true, first.content[0].text);
	const file = path.join(fotoDir, "foto-1.png");
	assert.ok(first.content[0].text.includes(`Foto salvata: ${file}`), first.content[0].text);
	assert.match(first.content[0].text, /Titolo: Bassa/);
	// Una pagina più corta della finestra: la foto è alta quanto la finestra.
	expect(pngSize(file)).toStrictEqual({ width: 400, height: 800 });

	// La seconda non sovrascrive la prima; senza larghezza, 1280.
	const second = await mcp.call("foto", { url: local("/bassa") });
	const other = path.join(fotoDir, "foto-2.png");
	assert.ok(second.content[0].text.includes(other));
	assert.equal(pngSize(other).width, 1280);
	expect(fs.readdirSync(fotoDir).sort()).toStrictEqual(["foto-1.png", "foto-2.png"]);
	assert.equal(children(mcp.child.pid), "");
});

withChrome("foto di una pagina lunga: al più 4000 px di altezza", async () => {
	const result = await mcp.call("foto", { url: local("/alta"), larghezza: 320 });
	assert.notEqual(result.isError, true, result.content[0].text);
	expect(pngSize(path.join(fotoDir, "foto-1.png"))).toStrictEqual({ width: 320, height: 4000 });
	assert.match(result.content[0].text, /tagliata a 4000 px/);
});

withChrome(
	"foto non scrive attraverso un collegamento lasciato al posto della cartella o del file",
	async () => {
		const elsewhere = tmp();
		fs.symlinkSync(elsewhere, fotoDir);
		const result = await mcp.call("foto", { url: local("/bassa") });
		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /non è una cartella vera/);
		expect(fs.readdirSync(elsewhere)).toStrictEqual([]);

		// Un collegamento al posto di foto-1.png: si salta, la foto va in foto-2.png.
		fs.unlinkSync(fotoDir);
		fs.mkdirSync(fotoDir);
		const target = path.join(elsewhere, "bersaglio.png");
		fs.symlinkSync(target, path.join(fotoDir, "foto-1.png"));
		const next = await mcp.call("foto", { url: local("/bassa") });
		assert.ok(next.content[0].text.includes(path.join(fotoDir, "foto-2.png")));
		assert.ok(!fs.existsSync(target));
	}
);

// work/ è dell'agente: se lo sostituisce con un collegamento, il server, fuori
// dal sandbox, non deve creare foto/ e foto-N.png dove il collegamento punta.
withChrome("foto rifiuta una cartella work sostituita da un collegamento", async () => {
	const elsewhere = tmp();
	const work = path.join(taskFolder, "work");
	fs.rmSync(work, { recursive: true });
	fs.symlinkSync(elsewhere, work);
	const result = await mcp.call("foto", { url: local("/bassa") });
	assert.equal(result.isError, true);
	assert.equal(
		result.content[0].text,
		`La cartella work del task non è una cartella vera: ${work}`
	);
	expect(fs.readdirSync(elsewhere)).toStrictEqual([]);
});

test("host fuori elenco, locali, file:, data: e altri schemi: errore e nessuna richiesta", async () => {
	for (const url of [
		"http://fuori.example/",
		"https://127.0.0.1.esempio.it/",
		`http://localhost:${port}/spia`,
		`http://sotto.localhost:${port}/spia`,
		`http://[::1]:${port}/spia`,
		`http://10.0.0.1/spia`,
		`http://192.168.1.1/spia`,
		`http://169.254.169.254/spia`,
		`http://100.64.0.1/spia`,
		`http://0.0.0.0:${port}/spia`,
		`http://[::ffff:127.0.0.1]:${port}/spia`,
		`http://[fe80::1]/spia`,
		`http://[fd00::1]/spia`,
		`http://utente:segreto@127.0.0.1:${port}/spia`,
		"file:///etc/passwd",
		"data:text/html,<h1>ciao</h1>",
		"javascript:alert(1)",
		`ftp://127.0.0.1:${port}/spia`,
		"chrome://version",
		"about:blank",
		"non un indirizzo"
	]) {
		for (const tool of ["apri", "foto"]) {
			const result = await mcp.call(tool, { url });
			assert.equal(result.isError, true, `${tool} ${url}`);
		}
	}
	expect(requests).toStrictEqual([]);
	assert.ok(!fs.existsSync(fotoDir));
});

test("parametri sbagliati: isError", async () => {
	for (const args of [
		undefined,
		null,
		[],
		{},
		{ url: 42 },
		{ url: null },
		{ url: local("/"), altro: 1 },
		{ url: `http://127.0.0.1/${"a".repeat(3000)}` }
	]) {
		for (const tool of ["apri", "foto"]) {
			const result = await mcp.call(tool, args);
			assert.equal(result.isError, true, `${tool} ${JSON.stringify(args)}`);
		}
	}
	for (const larghezza of [319, 1921, 800.5, "800", null, -1]) {
		const result = await mcp.call("foto", { url: local("/"), larghezza });
		assert.equal(result.isError, true, String(larghezza));
		assert.match(result.content[0].text, /larghezza/);
	}
	// apri non ha la larghezza.
	const apri = await mcp.call("apri", { url: local("/"), larghezza: 800 });
	assert.equal(apri.isError, true);
	expect(requests).toStrictEqual([]);
});

test("uno strumento sconosciuto e un metodo sconosciuto sono errori", async () => {
	const tool = await mcp.request("tools/call", { name: "clicca", arguments: {} });
	assert.equal(tool.error.code, -32602);
	const method = await mcp.request("resources/list", {});
	assert.equal(method.error.code, -32601);
	// Il server resta su.
	const { result } = await mcp.request("tools/list", {});
	assert.equal(result.tools.length, 2);
});

test("senza la variabile dei test 127.0.0.1 è bloccato, anche come sito", async () => {
	const strict = startServer({ siti: ["esempio.it"], foto: fotoDir, env: {} });
	try {
		for (const url of [
			local("/"),
			`http://0x7f000001:${port}/`,
			`http://2130706433:${port}/`
		]) {
			const result = await strict.call("apri", { url });
			assert.equal(result.isError, true, url);
			assert.match(result.content[0].text, /127\.0\.0\.1 è un indirizzo locale o privato/);
		}
		expect(requests).toStrictEqual([]);
	} finally {
		await strict.stop();
	}
	const refused = startServer({ siti: ["127.0.0.1"], foto: fotoDir, env: {} });
	const { code, stderr } = await refused.closed;
	assert.equal(code, 1);
	assert.match(stderr, /Sito non valido in --siti: "127\.0\.0\.1"/);
});

// lvh.me è un nome pubblico che risolve a 127.0.0.1: serve la rete.
test("anche coi test, un nome che risolve a 127.0.0.1 è bloccato", async () => {
	const named = startServer({ siti: ["127.0.0.1", "lvh.me"], foto: fotoDir });
	try {
		const result = await named.call("apri", { url: `http://lvh.me:${port}/spia-lvh` });
		assert.equal(result.isError, true);
		const resolved = await require("node:dns/promises")
			.lookup("lvh.me")
			.catch(() => null);
		if (resolved?.address === "127.0.0.1") {
			assert.match(
				result.content[0].text,
				/lvh\.me risolve a 127\.0\.0\.1, un indirizzo locale/
			);
		} else console.warn("lvh.me non risolve (niente rete?): controllato solo l'errore");
		expect(requests).toStrictEqual([]);
	} finally {
		await named.stop();
	}
});

// Un server con le variabili dei test: DNS finto, indirizzi del Mac in più,
// limiti piccoli.
function testServer({ dns, interfaces, limits, siti = ["127.0.0.1", "esempio.it"] }) {
	return startServer({
		siti,
		foto: fotoDir,
		env: {
			...LOOPBACK,
			...(dns ? { AI_COMPANY_BROWSER_TEST_DNS: JSON.stringify(dns) } : {}),
			...(interfaces
				? { AI_COMPANY_BROWSER_TEST_INTERFACES: JSON.stringify(interfaces) }
				: {}),
			...(limits ? { AI_COMPANY_BROWSER_TEST_LIMITS: JSON.stringify(limits) } : {})
		}
	});
}

async function withServer(options, check) {
	const server = testServer(options);
	try {
		await check(server);
	} finally {
		await server.stop();
	}
}

withChrome("WebRTC, preconnect e WebSocket non aprono connessioni verso il Mac", async () => {
	const hits = { turn: 0, preconnect: 0, ws: 0 };
	const listeners = await Promise.all(
		Object.keys(hits).map(
			name =>
				new Promise(resolve => {
					const server = net.createServer(socket => {
						hits[name]++;
						socket.on("error", () => {});
						socket.destroy();
					});
					// Su "::" ascolta anche in IPv4: localhost può essere l'uno o l'altro.
					server.listen(0, "::", () => {
						channels[name] = server.address().port;
						resolve(server);
					});
				})
		)
	);
	try {
		const result = await mcp.call("apri", { url: local("/canali") });
		assert.notEqual(result.isError, true, result.content[0].text);
		expect(hits).toStrictEqual({ turn: 0, preconnect: 0, ws: 0 });
	} finally {
		await Promise.all(listeners.map(server => new Promise(done => server.close(done))));
	}
});

withChrome(
	"DNS che cambia risposta (rebinding): la connessione verso 127.0.0.1 non parte",
	async () => {
		// Al controllo un indirizzo pubblico, alla connessione 127.0.0.1.
		const rebind = [["203.0.113.1"], ["127.0.0.1"]];
		const dns = { "rimbalzo.esempio.it": rebind, "rimbalzo-img.esempio.it": rebind };
		await withServer({ dns }, async server => {
			const result = await server.call("apri", {
				url: `http://rimbalzo.esempio.it:${port}/spia-rebind`
			});
			assert.equal(result.isError, true);
			assert.match(result.content[0].text, /rimbalzo\.esempio\.it risolve a 127\.0\.0\.1/);
			// Anche per una risorsa della pagina.
			const page = await server.call("apri", { url: local("/rebind-pagina") });
			assert.notEqual(page.isError, true, page.content[0].text);
		});
		expect(spies()).toStrictEqual([]);
	}
);

test("gli indirizzi del Mac (anche pubblici, anche IPv6) sono bloccati", async () => {
	const dns = {
		"mac.esempio.it": [["203.0.113.7"]],
		"mac6.esempio.it": [["2001:db8::7"]],
		"misto.esempio.it": [["203.0.113.9", "2001:db8::7"]]
	};
	await withServer({ dns, interfaces: ["203.0.113.7", "2001:db8::7"] }, async server => {
		for (const host of ["mac", "mac6", "misto"]) {
			const result = await server.call("apri", { url: `http://${host}.esempio.it/` });
			assert.equal(result.isError, true, host);
			assert.match(
				result.content[0].text,
				/risolve a (203\.0\.113\.7|2001:db8::7), un indirizzo locale o privato/,
				host
			);
		}
	});
});

withChrome("una risposta oltre il limite: la pagina non si carica", async () => {
	await withServer({ limits: { risposta: 1000 } }, async server => {
		const result = await server.call("apri", { url: local("/lungo") });
		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /la risposta supera 1000 byte/);
		// Il limite vale per i byte decompressi.
		const gzip = await server.call("apri", { url: local("/compresso") });
		assert.equal(gzip.isError, true);
		assert.match(gzip.content[0].text, /la risposta supera 1000 byte/);
	});
});

withChrome("un 200 con corpo vuoto e Content-Encoding arriva vuoto, non come errore", async () => {
	await withServer({}, async server => {
		const result = await server.call("apri", { url: local("/vuoto-gzip") });
		assert.notEqual(result.isError, true, result.content[0].text);
	});
});

withChrome("oltre il totale scaricato in una chiamata: errore", async () => {
	await withServer({ limits: { totale: 1000 } }, async server => {
		const result = await server.call("apri", { url: local("/lungo") });
		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /scaricati più di 1000 byte in una chiamata/);
	});
});

withChrome("oltre il numero di richieste in una chiamata: le altre non partono", async () => {
	await withServer({ limits: { richieste: 3 } }, async server => {
		const result = await server.call("apri", { url: local("/") });
		assert.notEqual(result.isError, true, result.content[0].text);
		assert.equal(requests.length, 3, requests.join(", "));
	});
});

withChrome("una pagina compressa si legge", async () => {
	const result = await mcp.call("apri", { url: local("/compresso") });
	assert.notEqual(result.isError, true, result.content[0].text);
	assert.match(result.content[0].text, /Titolo: Compresso/);
	// Il testo si ferma comunque a 60 000 caratteri.
	assert.ok(result.content[0].text.includes("b".repeat(60_000)));
});

test("argomenti di avvio sbagliati: il server non parte", async () => {
	for (const args of [
		["--siti", "non json", "--foto", "/tmp/x"],
		["--siti", '{"a":1}', "--foto", "/tmp/x"],
		["--siti", '["*.esempio.it"]', "--foto", "/tmp/x"],
		["--siti", '["localhost"]', "--foto", "/tmp/x"],
		["--siti", '["esempio.it"]', "--foto", "relativa/foto"],
		["--siti", '["esempio.it"]'],
		// Senza la cartella del task, o con una relativa.
		["--siti", '["esempio.it"]', "--foto", "/tmp/t/work/foto"],
		["--siti", '["esempio.it"]', "--foto", "/tmp/t/work/foto", "--cartella-task", "t"]
	]) {
		const { code } = await startServer({ args }).closed;
		assert.equal(code, 1, args.join(" "));
	}
});

withChrome(
	"una pagina che non risponde: errore entro 30 secondi e Chrome chiuso",
	async () => {
		const started = Date.now();
		const result = await mcp.call("apri", { url: local("/ferma") });
		const elapsed = Date.now() - started;
		assert.equal(result.isError, true);
		assert.ok(elapsed < 35_000, String(elapsed));
		assert.equal(children(mcp.child.pid), "");
		// Il server resta su per la chiamata dopo.
		const next = await mcp.call("apri", { url: local("/arrivo") });
		assert.notEqual(next.isError, true, next.content[0].text);
	},
	70_000
);
