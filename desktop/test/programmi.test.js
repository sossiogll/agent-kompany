"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { NOTI_CODEX, pathDiLogin, trovaClaude, trovaCodex, trovaNode } = require("../lib/programmi");

test("pathDiLogin lancia la shell di login e restituisce il PATH", async () => {
	let chiamata;
	const esegui = async (file, args, opzioni) => {
		chiamata = { file, args, opzioni };
		return { stdout: "/usr/local/bin:/opt/homebrew/bin" };
	};
	const p = await pathDiLogin({ shell: "/bin/zsh", esegui });
	assert.equal(p, "/usr/local/bin:/opt/homebrew/bin");
	assert.equal(chiamata.file, "/bin/zsh");
	assert.deepEqual(chiamata.args, ["-ilc", 'printf %s "$PATH"']);
	assert.equal(chiamata.opzioni.timeout, 5000);
});

test("pathDiLogin è asincrono: non blocca il processo principale", () => {
	const p = pathDiLogin({ shell: "/bin/zsh", esegui: async () => "/a:/b" });
	assert.ok(p instanceof Promise);
	return p;
});

test("pathDiLogin accetta anche un esegui che restituisce una stringa", async () => {
	const p = await pathDiLogin({ shell: "/bin/zsh", esegui: async () => "/a:/b" });
	assert.equal(p, "/a:/b");
});

test("pathDiLogin usa SHELL, altrimenti /bin/zsh", async () => {
	const prima = process.env.SHELL;
	try {
		process.env.SHELL = "/bin/bash";
		let file;
		await pathDiLogin({ esegui: async f => ((file = f), { stdout: "/a" }) });
		assert.equal(file, "/bin/bash");
		delete process.env.SHELL;
		await pathDiLogin({ esegui: async f => ((file = f), { stdout: "/a" }) });
		assert.equal(file, "/bin/zsh");
	} finally {
		if (prima === undefined) delete process.env.SHELL;
		else process.env.SHELL = prima;
	}
});

test("pathDiLogin ignora il rumore delle righe prima del PATH", async () => {
	assert.equal(await pathDiLogin({ shell: "/bin/zsh", esegui: async () => "Benvenuto\n/a:/b" }), "/a:/b");
});

test("pathDiLogin prende l'ultima riga non vuota", async () => {
	assert.equal(await pathDiLogin({ shell: "/bin/zsh", esegui: async () => "Benvenuto\n/a:/b\n\n  \n" }), "/a:/b");
});

test("pathDiLogin: uscita vuota → il PATH dell'app", async () => {
	assert.equal(await pathDiLogin({ shell: "/bin/zsh", esegui: async () => "\n\n", ripiego: "/x:/y" }), "/x:/y");
	assert.equal(await pathDiLogin({ shell: "/bin/zsh", esegui: async () => ({ stdout: "" }) }), process.env.PATH);
});

test("pathDiLogin: il timeout è un errore", async () => {
	const esegui = async () => {
		const e = new Error("Command failed: timed out");
		e.killed = true;
		e.signal = "SIGTERM";
		throw e;
	};
	await assert.rejects(pathDiLogin({ shell: "/bin/zsh", esegui }), /PATH.*(tempo|timeout|scaduto)|(tempo|timeout|scaduto).*PATH/i);
});

test("pathDiLogin: lo stderr della shell finisce nel messaggio d'errore", async () => {
	const esegui = async () => {
		const e = new Error("Command failed: /bin/zsh -ilc");
		e.code = 127;
		e.stderr = "/Users/x/.zshrc:3: command not found: pyenv\n";
		throw e;
	};
	await assert.rejects(pathDiLogin({ shell: "/bin/zsh", esegui }), errore => {
		assert.match(errore.message, /PATH di login con \/bin\/zsh/);
		assert.match(errore.message, /command not found: pyenv/);
		return true;
	});
});

test("pathDiLogin con la shell vera (esegui di partenza)", async () => {
	const p = await pathDiLogin({ shell: "/bin/sh" });
	assert.equal(typeof p, "string");
	assert.ok(p.length > 0);
});

test("pathDiLogin con una shell vera che scrive su stderr ed esce con 1", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-shell-"));
	const shell = path.join(dir, "shell-rotta");
	fs.writeFileSync(shell, "#!/bin/sh\necho 'rc rotto: riga 7' >&2\nexit 1\n", { mode: 0o755 });
	await assert.rejects(pathDiLogin({ shell }), /rc rotto: riga 7/);
});

function cartellaConClaude(eseguibile = true) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-programmi-"));
	const file = path.join(dir, "claude");
	fs.writeFileSync(file, "#!/bin/sh\n");
	fs.chmodSync(file, eseguibile ? 0o755 : 0o644);
	return { dir, file };
}

test("trovaClaude: prima il percorso impostato", () => {
	const { file } = cartellaConClaude();
	const altra = cartellaConClaude();
	assert.equal(trovaClaude({ impostato: file, path: altra.dir }), file);
});

test("trovaClaude: percorso impostato inesistente → cerca nel PATH", () => {
	const { dir, file } = cartellaConClaude();
	assert.equal(trovaClaude({ impostato: "/non/esiste/claude", path: `/vuota:${dir}` }), file);
});

test("trovaClaude: percorso impostato non eseguibile → cerca nel PATH", () => {
	const nonEseguibile = cartellaConClaude(false);
	const { dir, file } = cartellaConClaude();
	assert.equal(trovaClaude({ impostato: nonEseguibile.file, path: dir }), file);
});

test("trovaClaude: nel PATH, la prima cartella che lo contiene", () => {
	const a = cartellaConClaude();
	const b = cartellaConClaude();
	assert.equal(trovaClaude({ impostato: "", path: `${a.dir}:${b.dir}` }), a.file);
});

test("trovaClaude: assente → null", () => {
	assert.equal(trovaClaude({ impostato: "", path: "/non/esiste:/nemmeno" }), null);
	assert.equal(trovaClaude({ impostato: "", path: "" }), null);
	assert.equal(trovaClaude({}), null);
});

test("trovaClaude: esiste iniettabile", () => {
	const visti = [];
	const esiste = (p) => (visti.push(p), p === "/x/bin/claude");
	assert.equal(trovaClaude({ impostato: "", path: "/y/bin:/x/bin", esiste }), "/x/bin/claude");
	assert.deepEqual(visti, ["/y/bin/claude", "/x/bin/claude"]);
});

function cartellaConCodex(eseguibile = true) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-programmi-"));
	const file = path.join(dir, "codex");
	fs.writeFileSync(file, "#!/bin/sh\n");
	fs.chmodSync(file, eseguibile ? 0o755 : 0o644);
	return { dir, file };
}

test("trovaCodex: i posti noti come il server, Homebrew prima e l'app Codex per ultima", () => {
	assert.deepEqual(NOTI_CODEX, [
		"/opt/homebrew/bin/codex",
		"/usr/local/bin/codex",
		"/Applications/Codex.app/Contents/Resources/codex"
	]);
});

test("trovaCodex: prima il percorso impostato, anche se ce n'è uno noto", () => {
	const { file } = cartellaConCodex();
	const noto = cartellaConCodex();
	assert.equal(trovaCodex({ impostato: file, path: "", noti: [noto.file] }), file);
});

test("trovaCodex: impostato inesistente o non eseguibile → i posti noti, poi il PATH", () => {
	const nonEseguibile = cartellaConCodex(false);
	const noto = cartellaConCodex();
	const nelPath = cartellaConCodex();
	assert.equal(trovaCodex({ impostato: "/non/esiste/codex", path: nelPath.dir, noti: [noto.file] }), noto.file);
	assert.equal(trovaCodex({ impostato: nonEseguibile.file, path: nelPath.dir, noti: ["/non/esiste/codex"] }), nelPath.file);
});

test("trovaCodex: senza posti noti, la prima cartella del PATH che lo contiene", () => {
	const a = cartellaConCodex();
	const b = cartellaConCodex();
	assert.equal(trovaCodex({ impostato: "", path: `/vuota:${a.dir}:${b.dir}`, noti: [] }), a.file);
});

test("trovaCodex: assente → null", () => {
	assert.equal(trovaCodex({ impostato: "", path: "/non/esiste", noti: [] }), null);
	assert.equal(trovaCodex({ noti: [] }), null);
});

test("trovaCodex: esiste iniettabile, nell'ordine impostato, noti, PATH", () => {
	const visti = [];
	const esiste = p => (visti.push(p), p === "/x/bin/codex");
	assert.equal(trovaCodex({ impostato: "/mio/codex", path: "/y/bin:/x/bin", noti: ["/noto/codex"], esiste }), "/x/bin/codex");
	assert.deepEqual(visti, ["/mio/codex", "/noto/codex", "/y/bin/codex", "/x/bin/codex"]);
});

test("trovaNode: il primo node del PATH, col percorso vero (senza collegamenti)", () => {
	const vuota = fs.mkdtempSync(path.join(os.tmpdir(), "aic-node-"));
	const versione = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aic-node-")));
	fs.mkdirSync(path.join(versione, "bin"));
	const vero = path.join(versione, "bin", "node");
	fs.writeFileSync(vero, "#!/bin/sh\n", { mode: 0o755 });
	// Come /opt/homebrew/bin/node: un collegamento alla cartella della versione.
	const collegamenti = fs.mkdtempSync(path.join(os.tmpdir(), "aic-node-"));
	fs.symlinkSync(vero, path.join(collegamenti, "node"));
	assert.equal(trovaNode({ path: `${vuota}:${collegamenti}` }), vero);
});

test("trovaNode: assente o non eseguibile → null", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aic-node-"));
	fs.writeFileSync(path.join(dir, "node"), "", { mode: 0o644 });
	assert.equal(trovaNode({ path: dir }), null);
	assert.equal(trovaNode({ path: "/non/esiste" }), null);
	assert.equal(trovaNode({ path: "" }), null);
	assert.equal(trovaNode({}), null);
});
