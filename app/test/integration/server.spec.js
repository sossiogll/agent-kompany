"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

// server.js come lo lancia l'app del Mac: un processo a sé, con la porta scelta
// dal sistema, una cartella dati sua e nessun repository. Ogni figlio parte con
// i dati usa e getta di test/helpers/setup.js (ai-company finta, chiave finta,
// 8093 finta) e si chiude in afterAll.

const SERVER = path.join(__dirname, "..", "..", "server.js");
const PATHS = path.join(__dirname, "..", "..", "lib", "paths.js");
const IN_ASCOLTO = /in ascolto su http:\/\/127\.0\.0\.1:(\d+)/;
const ATTESA = 30 * 1000;

// Dentro un utilityProcess di Electron c'è process.parentPort. Qui lo fa un
// EventEmitter sul canale IPC del processo figlio: postMessage manda al test,
// i messaggi del test arrivano come { data } (MessageEvent di Electron).
const PORTA_FINTA = `
const { EventEmitter } = require("node:events");
const porta = new EventEmitter();
porta.postMessage = messaggio => process.send(messaggio);
process.on("message", data => porta.emit("message", { data }));
process.parentPort = porta;
require(${JSON.stringify(SERVER)}).avvia();
`;

// Un broker il cui stop() fa il suo lavoro e poi rifiuta: a SIGTERM il processo
// deve comunque uscire con 0, scrivendo l'errore.
const STOP_CHE_RIFIUTA = `
const { ServiceBroker } = require(${JSON.stringify(require.resolve("moleculer"))});
const stop = ServiceBroker.prototype.stop;
ServiceBroker.prototype.stop = async function () {
	await stop.call(this);
	throw new Error("stop rifiutato di proposito");
};
require(${JSON.stringify(SERVER)}).avvia();
`;

const figli = new Set();
const cartelle = [];

function cartellaDati() {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-server-"));
	cartelle.push(base);
	return { base, dati: path.join(base, "dati") };
}

function avvia({ base, dati }, { portaFinta = false, stopCheRifiuta = false } = {}) {
	const env = {
		...process.env,
		AI_COMPANY_PORT: "0",
		AI_COMPANY_DATA: dati,
		// Il database di prima su un file che non c'è: nessun passaggio.
		AI_COMPANY_DB: path.join(base, "ai-company.sqlite"),
		AI_COMPANY_REPO: "",
		AI_COMPANY_CODICE_AVVIO: crypto.randomBytes(16).toString("hex")
	};
	const args = stopCheRifiuta
		? ["-e", STOP_CHE_RIFIUTA]
		: portaFinta
			? ["-e", PORTA_FINTA]
			: [SERVER];
	const child = spawn(process.execPath, args, {
		env,
		stdio: ["ignore", "pipe", "pipe", ...(portaFinta ? ["ipc"] : [])]
	});
	figli.add(child);
	child.log = "";
	child.messaggi = [];
	child.stdout.on("data", chunk => (child.log += chunk));
	child.stderr.on("data", chunk => (child.log += chunk));
	child.on("message", messaggio => child.messaggi.push(messaggio));
	child.finito = false;
	child.uscita = new Promise(resolve =>
		// "close", non "exit": dopo anche l'ultima riga del log.
		child.on("close", code => {
			child.finito = true;
			figli.delete(child);
			resolve(code);
		})
	);
	return child;
}

async function aspetta(condizione, descrizione, child, ms = ATTESA) {
	const fine = Date.now() + ms;
	for (;;) {
		const valore = condizione();
		if (valore) return valore;
		// Un figlio già uscito non lo scriverà più: inutile aspettare.
		if (child.finito || Date.now() > fine)
			throw new Error(`Non arriva ${descrizione}\n--- log ---\n${child.log}`);
		await new Promise(resolve => setTimeout(resolve, 50));
	}
}

const portaDalLog = child =>
	aspetta(() => child.log.match(IN_ASCOLTO)?.[1], "la porta nel log", child).then(Number);

function uscitaEntro(child, ms) {
	let timer;
	return Promise.race([
		child.uscita,
		new Promise((resolve, reject) => {
			timer = setTimeout(
				() => reject(new Error(`Non è uscito entro ${ms} ms\n--- log ---\n${child.log}`)),
				ms
			);
		})
	]).finally(() => clearTimeout(timer));
}

function get(porta, percorso) {
	return new Promise((resolve, reject) => {
		http.get({ host: "127.0.0.1", port: porta, path: percorso }, res => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", chunk => (body += chunk));
			res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
		}).on("error", reject);
	});
}

afterAll(async () => {
	for (const child of figli) child.kill("SIGKILL");
	await Promise.all([...figli].map(child => child.uscita));
	for (const base of cartelle) fs.rmSync(base, { recursive: true, force: true });
});

test("AI_COMPANY_REPO vuoto: nessun repository", () => {
	const leggi = repo =>
		spawnSync(
			process.execPath,
			["-e", `console.log(JSON.stringify(require(${JSON.stringify(PATHS)}).REPO_ROOT))`],
			{ env: { ...process.env, AI_COMPANY_REPO: repo }, encoding: "utf8" }
		);
	assert.equal(JSON.parse(leggi("").stdout), null);
	assert.equal(JSON.parse(leggi(os.tmpdir()).stdout), path.resolve(os.tmpdir()));
});

describe("node server.js", () => {
	let primo;
	let cartella;

	beforeAll(async () => {
		cartella = cartellaDati();
		primo = avvia(cartella);
		await portaDalLog(primo);
	}, ATTESA + 5000);

	test("scrive la porta vera e serve la bacheca, senza la 8093", async () => {
		const porta = await portaDalLog(primo);
		assert.ok(porta > 0 && porta !== 4700, String(porta));
		const pagina = await get(porta, "/");
		assert.equal(pagina.status, 200);
		assert.match(pagina.headers["content-type"], /text\/html/);
		assert.match(pagina.body, /<html/i);
		// Con un repository, all'avvio la 8093 si spegne (una consegna
		// interrotta può averla lasciata accesa): la 8093 finta lo scrive qui.
		assert.ok(!fs.existsSync(path.join(cartella.dati, "sito-agente.log")));
	});

	test(
		"un secondo server.js sulla stessa cartella dati esce con 1 e dice perché",
		async () => {
			const secondo = avvia(cartella);
			assert.equal(await uscitaEntro(secondo, ATTESA), 1);
			assert.match(secondo.log, /già usata dal programma/);
			assert.match(secondo.log, /in-uso\.pid/);
		},
		ATTESA + 5000
	);

	test(
		"dentro un utilityProcess manda l'errore della partenza ed esce con 1",
		async () => {
			const secondo = avvia(cartella, { portaFinta: true });
			assert.equal(await uscitaEntro(secondo, ATTESA), 1);
			expect(secondo.messaggi).toHaveLength(1);
			assert.equal(secondo.messaggi[0].tipo, "errore");
			assert.match(secondo.messaggi[0].messaggio, /in-uso\.pid/);
		},
		ATTESA + 5000
	);

	test(
		"SIGTERM: esce con 0 entro 10 s",
		async () => {
			primo.kill("SIGTERM");
			assert.equal(await uscitaEntro(primo, 10 * 1000), 0);
			// La cartella dati è di nuovo libera.
			assert.ok(!fs.existsSync(path.join(cartella.dati, "in-uso.pid")));
		},
		15 * 1000
	);
});

test(
	"dentro un utilityProcess: «pronto» con la porta, poi «spegni» esce con 0",
	async () => {
		const child = avvia(cartellaDati(), { portaFinta: true });
		const pronto = await aspetta(
			() => child.messaggi.find(m => m.tipo === "pronto"),
			"il messaggio pronto",
			child
		);
		const porta = await portaDalLog(child);
		// toEqual: l'oggetto arriva dall'IPC, con un prototipo di un altro contesto.
		expect(pronto).toEqual({ tipo: "pronto", porta });
		assert.equal((await get(porta, "/")).status, 200);
		child.send({ tipo: "spegni" });
		assert.equal(await uscitaEntro(child, 10 * 1000), 0);
	},
	ATTESA + 15000
);

test(
	"SIGINT: esce con 0",
	async () => {
		const child = avvia(cartellaDati());
		await portaDalLog(child);
		child.kill("SIGINT");
		assert.equal(await uscitaEntro(child, 10 * 1000), 0);
	},
	ATTESA + 15000
);

test(
	"se broker.stop() rifiuta esce comunque con 0, e scrive l'errore",
	async () => {
		const child = avvia(cartellaDati(), { stopCheRifiuta: true });
		await portaDalLog(child);
		child.kill("SIGTERM");
		assert.equal(await uscitaEntro(child, 10 * 1000), 0, child.log);
		assert.match(child.log, /stop rifiutato di proposito/);
	},
	ATTESA + 15000
);
