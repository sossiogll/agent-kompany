"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const {
	avvia,
	cartellaDati,
	envDelServer,
	fileDiLog,
	messaggioScaduto,
	righeSicure,
	senzaSegreti,
	serverGiaAcceso
} = require("../lib/server-locale");

// Un utilityProcess finto: stdout e stderr come stream, postMessage che
// registra, kill che fa uscire. I messaggi del figlio arrivano con emit.
function figlioFinto({ esceAlKill = true } = {}) {
	const figlio = new EventEmitter();
	figlio.stdout = new PassThrough();
	figlio.stderr = new PassThrough();
	figlio.pid = 4242;
	figlio.inviati = [];
	figlio.uccisioni = 0;
	figlio.postMessage = messaggio => figlio.inviati.push(messaggio);
	figlio.kill = () => {
		figlio.uccisioni += 1;
		if (esceAlKill) setImmediate(() => figlio.emit("exit", 15));
		return true;
	};
	return figlio;
}

function forkFinto(figlio) {
	const chiamate = [];
	const fork = (...argomenti) => {
		chiamate.push(argomenti);
		return figlio;
	};
	fork.chiamate = chiamate;
	return fork;
}

const pausa = ms => new Promise(resolve => setTimeout(resolve, ms));

test("avvia lancia server.js della cartella con l'ambiente e stdio pipe", async () => {
	const figlio = figlioFinto();
	const fork = forkFinto(figlio);
	const env = { AI_COMPANY_PORT: "0" };
	const promessa = avvia({ serverDir: "/srv/app", env, fork });
	figlio.emit("message", { tipo: "pronto", porta: 51234 });
	const server = await promessa;
	assert.equal(server.porta, 51234);
	assert.equal(server.pid, 4242);
	assert.equal(fork.chiamate.length, 1);
	const [file, args, opzioni] = fork.chiamate[0];
	assert.equal(file, path.join("/srv/app", "server.js"));
	assert.deepEqual(args, []);
	assert.equal(opzioni.env, env);
	assert.equal(opzioni.stdio, "pipe");
});

test("avvia rifiuta con il messaggio del server e tiene le righe del log", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio) });
	figlio.stdout.write("riga uno\nriga due\n");
	figlio.stderr.write("ai-company non parte: cartella già usata (in-uso.pid)\n");
	await pausa(5);
	figlio.emit("message", { tipo: "errore", messaggio: "cartella già usata (in-uso.pid)" });
	await assert.rejects(promessa, errore => {
		assert.equal(errore.message, "cartella già usata (in-uso.pid)");
		assert.deepEqual(errore.righe, [
			"riga uno",
			"riga due",
			"ai-company non parte: cartella già usata (in-uso.pid)"
		]);
		return true;
	});
});

test("avvia rifiuta se il server esce prima di essere pronto", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio) });
	figlio.stderr.write("Error: Cannot find module 'moleculer'\n");
	await pausa(5);
	figlio.emit("exit", 1);
	await assert.rejects(promessa, errore => {
		assert.match(errore.message, /Il server si è fermato prima di partire \(codice 1\)/);
		assert.deepEqual(errore.righe, ["Error: Cannot find module 'moleculer'"]);
		return true;
	});
});

test("avvia rifiuta dopo il tempo massimo e ferma il processo", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio), timeoutMs: 30 });
	await assert.rejects(promessa, errore => {
		assert.match(errore.message, /^Il server non è partito entro/);
		assert.ok(Array.isArray(errore.righe));
		return true;
	});
	assert.equal(figlio.uccisioni, 1);
});

test("messaggioScaduto: «Il server non è partito entro 30 s»", () => {
	assert.equal(messaggioScaduto(30000), "Il server non è partito entro 30 s");
	assert.equal(messaggioScaduto(1500), "Il server non è partito entro 2 s");
});

test("il log tiene solo le ultime 50 righe, senza colori e senza segreti", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio) });
	for (let i = 1; i <= 60; i++) figlio.stdout.write(`riga ${i}\n`);
	figlio.stdout.write("\u001b[32m[INFO]\u001b[39m colorata\n");
	figlio.stdout.write("Bacheca: http://127.0.0.1:5000/api/session?chiave=abcdef0123\n");
	figlio.stdout.write("Crea il proprietario: http://127.0.0.1:5000/crea-proprietario?codice=0011\n");
	// una riga spezzata in due pezzi arriva intera
	figlio.stderr.write("met");
	figlio.stderr.write("à\n");
	await pausa(5);
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	const server = await promessa;
	const righe = server.righe();
	assert.equal(righe.length, 50);
	assert.equal(righe.at(-1), "metà");
	assert.equal(righe.at(-2), "[INFO] colorata");
	assert.ok(righe.every(riga => !/chiave=|codice=/.test(riga)));
	assert.equal(righe[0], "riga 13");
});

test("righeSicure toglie colori e righe con chiave= o codice=, e tiene le ultime 50", () => {
	const righe = ["\u001b[1mgrassetto\u001b[22m", "x?chiave=1", "y codice=2", "normale"];
	assert.deepEqual(righeSicure(righe), ["grassetto", "normale"]);
	const tante = Array.from({ length: 70 }, (_, i) => `r${i}`);
	assert.deepEqual(righeSicure(tante), tante.slice(20));
});

test("senzaSegreti nasconde i valori di chiave= e codice=", () => {
	assert.equal(senzaSegreti("vai a /x?chiave=abc&y=1 o codice=99"), "vai a /x?chiave=…&y=1 o codice=…");
	assert.equal(senzaSegreti("nessun segreto"), "nessun segreto");
});

test("ferma manda «spegni» e aspetta l'uscita del server", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio) });
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	const server = await promessa;
	let finito = false;
	const fermo = server.ferma().then(() => (finito = true));
	await pausa(5);
	assert.deepEqual(figlio.inviati, [{ tipo: "spegni" }]);
	assert.equal(finito, false);
	figlio.emit("exit", 0);
	await fermo;
	assert.equal(figlio.uccisioni, 0);
	assert.equal(await server.uscita, 0);
});

test("ferma uccide il server se non esce entro il tempo dato", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio), fermaMs: 20 });
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	const server = await promessa;
	await server.ferma();
	assert.deepEqual(figlio.inviati, [{ tipo: "spegni" }]);
	assert.equal(figlio.uccisioni, 1);
});

test("ferma finisce anche se il server non esce neanche dopo kill (bloccato)", async () => {
	const figlio = figlioFinto({ esceAlKill: false });
	const uccisi = [];
	const promessa = avvia({
		serverDir: "/srv/app",
		env: {},
		fork: forkFinto(figlio),
		fermaMs: 20,
		forzaMs: 20,
		uccidiPid: pid => uccisi.push(pid)
	});
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	const server = await promessa;
	const inizio = Date.now();
	await server.ferma();
	assert.ok(Date.now() - inizio < 1000);
	assert.equal(figlio.uccisioni, 1);
	assert.deepEqual(uccisi, [4242]);
});

test("ferma su un server già uscito non manda nulla", async () => {
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio) });
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	const server = await promessa;
	figlio.emit("exit", 1);
	assert.equal(await server.uscita, 1);
	await server.ferma();
	await server.ferma();
	assert.deepEqual(figlio.inviati, []);
});

test("envDelServer: porta 0, codice, PATH, claude e nessun repository", () => {
	const env = envDelServer({
		base: { HOME: "/Users/x", ELECTRON_RUN_AS_NODE: "1", AI_COMPANY_PORT: "4700" },
		impostazioni: { repository: "" },
		codice: "ab".repeat(16),
		path: "/opt/homebrew/bin:/usr/bin",
		claude: "/opt/homebrew/bin/claude"
	});
	assert.equal(env.HOME, "/Users/x");
	assert.equal(env.AI_COMPANY_PORT, "0");
	assert.equal(env.AI_COMPANY_CODICE_AVVIO, "ab".repeat(16));
	assert.equal(env.AI_COMPANY_REPO, "");
	assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin");
	assert.equal(env.CLAUDE_BIN, "/opt/homebrew/bin/claude");
	assert.equal("ELECTRON_RUN_AS_NODE" in env, false);
	assert.equal("AI_COMPANY_DB" in env, false);
});

test("envDelServer passa CODEX_BIN quando codex c'è, e mai quello ereditato", () => {
	const con = envDelServer({
		base: { CODEX_BIN: "/vecchio/codex" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: "/opt/homebrew/bin/claude",
		codex: "/opt/homebrew/bin/codex"
	});
	assert.equal(con.CODEX_BIN, "/opt/homebrew/bin/codex");
	assert.equal(con.CLAUDE_BIN, "/opt/homebrew/bin/claude");
	const senza = envDelServer({
		base: { CODEX_BIN: "/vecchio/codex" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: "/opt/homebrew/bin/claude"
	});
	assert.equal("CODEX_BIN" in senza, false);
});

test("envDelServer con il solo codex: CODEX_BIN sì, CLAUDE_BIN no", () => {
	const env = envDelServer({
		base: { CLAUDE_BIN: "/vecchio/claude" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: null,
		codex: "/Applications/Codex.app/Contents/Resources/codex"
	});
	assert.equal(env.CODEX_BIN, "/Applications/Codex.app/Contents/Resources/codex");
	assert.equal("CLAUDE_BIN" in env, false);
});

test("envDelServer senza claude non imposta CLAUDE_BIN", () => {
	const env = envDelServer({
		base: { CLAUDE_BIN: "/vecchio/claude" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: null
	});
	assert.equal("CLAUDE_BIN" in env, false);
});

// Dopo la separazione dei repository il database di prima non sta più in
// <repository>/ai-company/data: l'app non passa mai AI_COMPANY_DB e
// AI_COMPANY_ROOT, né ereditati né dal repository, e il server usa il suo.
test("envDelServer non passa mai AI_COMPANY_DB e AI_COMPANY_ROOT, né ereditati né dal repository", () => {
	const ereditati = { AI_COMPANY_DB: "/altrove/ai-company.sqlite", AI_COMPANY_ROOT: "/altrove" };
	const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-repo-"));
	try {
		// Anche con un database di prima dove lo cercava il desktop di prima.
		fs.mkdirSync(path.join(repo, "ai-company", "data"), { recursive: true });
		fs.writeFileSync(path.join(repo, "ai-company", "data", "ai-company.sqlite"), "");
		for (const repository of ["", repo]) {
			const env = envDelServer({
				base: ereditati,
				impostazioni: { repository },
				codice: "c",
				path: "/usr/bin",
				claude: null
			});
			assert.equal(env.AI_COMPANY_REPO, repository);
			assert.equal("AI_COMPANY_DB" in env, false);
			assert.equal("AI_COMPANY_ROOT" in env, false);
		}
		assert.equal(ereditati.AI_COMPANY_DB, "/altrove/ai-company.sqlite");
	} finally {
		fs.rmSync(repo, { recursive: true, force: true });
	}
});

// Dentro l'app il server gira col binario di Electron: il node degli agenti
// (sviluppatore, server MCP) glielo passa l'app, se l'ha trovato.
test("envDelServer passa AI_COMPANY_NODE quando node c'è, e mai quello ereditato", () => {
	const con = envDelServer({
		base: { AI_COMPANY_NODE: "/vecchio/node" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: null,
		node: "/Users/x/.nvm/versions/node/v24.13.0/bin/node"
	});
	assert.equal(con.AI_COMPANY_NODE, "/Users/x/.nvm/versions/node/v24.13.0/bin/node");
	const senza = envDelServer({
		base: { AI_COMPANY_NODE: "/vecchio/node" },
		impostazioni: { repository: "" },
		codice: "c",
		path: "/usr/bin",
		claude: null,
		node: null
	});
	assert.equal("AI_COMPANY_NODE" in senza, false);
});

// Il log del server sul disco (~/Library/Logs/ai-company-app/server.log):
// le stesse righe della pagina d'errore, senza colori né segreti.
test("avvia scrive anche nel file di log le righe senza colori né segreti", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-log-"));
	const file = path.join(dir, "Logs", "server.log");
	const figlio = figlioFinto();
	const promessa = avvia({ serverDir: "/srv/app", env: {}, fork: forkFinto(figlio), log: fileDiLog({ file }) });
	figlio.stdout.write("\u001b[32m[INFO]\u001b[39m in ascolto su http://127.0.0.1:5000\n");
	figlio.stdout.write("Bacheca: http://127.0.0.1:5000/api/session?chiave=abcdef0123\n");
	figlio.stderr.write("Crea il proprietario: http://127.0.0.1:5000/crea-proprietario?codice=0011\n");
	figlio.stderr.write("met");
	figlio.stderr.write("à\n");
	await pausa(5);
	figlio.emit("message", { tipo: "pronto", porta: 5000 });
	await promessa;
	const testo = fs.readFileSync(file, "utf8");
	assert.equal(testo, "[INFO] in ascolto su http://127.0.0.1:5000\nmetà\n");
	assert.doesNotMatch(testo, /chiave|codice|abcdef|\u001b/);
});

test("fileDiLog ruota a dimensione: server.log.1, una sola copia", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-log-"));
	const file = path.join(dir, "server.log");
	const scrivi = fileDiLog({ file, massimo: 30 });
	scrivi("prima riga lunga 20!"); // 21 byte con l'a capo
	scrivi("seconda di venti...."); // 42 > 30: prima si ruota
	assert.equal(fs.readFileSync(`${file}.1`, "utf8"), "prima riga lunga 20!\n");
	assert.equal(fs.readFileSync(file, "utf8"), "seconda di venti....\n");
	scrivi("terza riga, ventuno!");
	// La copia di prima si sostituisce: mai più di due file.
	assert.equal(fs.readFileSync(`${file}.1`, "utf8"), "seconda di venti....\n");
	assert.equal(fs.readFileSync(file, "utf8"), "terza riga, ventuno!\n");
	assert.deepEqual(fs.readdirSync(dir).sort(), ["server.log", "server.log.1"]);
});

test("fileDiLog riparte dalla dimensione del file che c'è già", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-log-"));
	const file = path.join(dir, "server.log");
	fs.writeFileSync(file, "x".repeat(25));
	fileDiLog({ file, massimo: 30 })("nuova riga");
	assert.equal(fs.readFileSync(`${file}.1`, "utf8"), "x".repeat(25));
	assert.equal(fs.readFileSync(file, "utf8"), "nuova riga\n");
});

test("fileDiLog: un file che non si scrive non ferma nulla", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-log-"));
	// La cartella del log è un file: niente si scrive, nessuna eccezione.
	fs.writeFileSync(path.join(dir, "Logs"), "");
	const errori = [];
	const scrivi = fileDiLog({ file: path.join(dir, "Logs", "server.log"), avvisa: e => errori.push(e) });
	scrivi("uno");
	scrivi("due");
	assert.equal(errori.length, 1);
});

test("cartellaDati: AI_COMPANY_DATA o la cartella di Application Support", () => {
	assert.equal(cartellaDati({ env: { AI_COMPANY_DATA: "/tmp/dati" }, home: "/Users/x" }), "/tmp/dati");
	assert.equal(
		cartellaDati({ env: {}, home: "/Users/x" }),
		"/Users/x/Library/Application Support/ai-company"
	);
});

test("serverGiaAcceso legge pid e porta di in-uso.pid, solo di un programma vivo", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-in-uso-"));
	const file = path.join(dir, "in-uso.pid");
	const vivi = new Set([4242]);
	const eVivo = pid => vivi.has(pid);
	try {
		assert.equal(serverGiaAcceso(dir, { eVivo }), null);
		fs.writeFileSync(file, "4242\n4711\n");
		assert.deepEqual(serverGiaAcceso(dir, { eVivo }), {
			pid: 4242,
			porta: 4711,
			base: "http://127.0.0.1:4711"
		});
		// Un server di prima, senza la porta: niente da raggiungere.
		fs.writeFileSync(file, "4242");
		assert.equal(serverGiaAcceso(dir, { eVivo }), null);
		// Un programma che non c'è più.
		fs.writeFileSync(file, "4343\n4711\n");
		assert.equal(serverGiaAcceso(dir, { eVivo }), null);
		fs.writeFileSync(file, "4242\n99999\n");
		assert.equal(serverGiaAcceso(dir, { eVivo }), null);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
