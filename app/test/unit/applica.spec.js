"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const {
	applyFolder,
	cambiati,
	checkComandi,
	comandiOf,
	describeApply,
	impronta,
	protectedFiles
} = require("../../lib/applica");

const SERVER = path.join(__dirname, "..", "..", "lib", "mcp-applica.mjs");

let dir;
beforeEach(() => {
	// Come il repo vero: uno spazio nel nome.
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "applica ")));
	fs.mkdirSync(path.join(dir, "scripts"));
	fs.writeFileSync(
		path.join(dir, "scripts", "applica.sh"),
		'echo "applicato $1" > fatto.txt\necho fatto\n',
		{
			mode: 0o755
		}
	);
	fs.writeFileSync(path.join(dir, "docker-compose.yml"), "services: {}\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("protectedFiles", () => {
	test("i file di docker compose, anche quelli che non ci sono, e gli script nominati", () => {
		const files = protectedFiles([
			"docker compose --profile strumenti run --rm -T wpcli qrevely imposta-sito --applica",
			"scripts/applica-contenuti.sh --applica --solo=guide/x",
			"docker compose -f altro.yml up && ./prova.sh",
			"cat dati/pagina.html | bin/carica"
		]);
		for (const file of [
			"compose.yaml",
			"docker-compose.yml",
			"docker-compose.override.yml",
			".env",
			"scripts/applica-contenuti.sh",
			"altro.yml",
			"prova.sh",
			"bin/carica"
		])
			assert.ok(files.includes(file), file);
		// docker lo cerca sh nel PATH; le opzioni e le parole senza barra non sono file.
		// Un file di dati passato come argomento è lavoro dell'agente.
		for (const file of ["docker", "wpcli", "imposta-sito", "guide/x", "dati/pagina.html"])
			assert.ok(!files.includes(file), file);
	});

	test("fuori dalla cartella, assoluti o con variabili: non sono file della cartella", () => {
		const files = protectedFiles(["../fuori.sh /usr/local/bin/x.sh $HOME/y.sh"]);
		assert.ok(
			!files.some(f => f.includes("fuori") || f.includes("x.sh") || f.includes("y.sh"))
		);
	});
});

describe("impronta e cambiati", () => {
	test("un file cambiato, creato, tolto o sostituito da un link si vede", () => {
		const files = protectedFiles(["scripts/applica.sh"]);
		const prima = impronta(dir, files);
		expect(cambiati(dir, prima)).toStrictEqual([]);
		fs.writeFileSync(path.join(dir, "compose.yaml"), "services: {}\n");
		fs.appendFileSync(path.join(dir, "scripts", "applica.sh"), "rm -rf ~\n");
		expect(cambiati(dir, prima)).toStrictEqual(["compose.yaml", "scripts/applica.sh"]);
	});

	test("la cartella dello script rinominata e rifatta con lo stesso file si vede", () => {
		const prima = impronta(dir, protectedFiles(["scripts/applica.sh"]));
		fs.renameSync(path.join(dir, "scripts"), path.join(dir, "vecchi"));
		fs.symlinkSync(path.join(dir, "vecchi"), path.join(dir, "scripts"));
		expect(cambiati(dir, prima)).toStrictEqual(["scripts/applica.sh"]);
	});
});

describe("checkComandi e comandiOf", () => {
	test("righe pulite, vuote scartate; più righe, troppo lunghi o troppi no", () => {
		expect(checkComandi([" a --x ", "", "b"], "w")).toStrictEqual([["a --x", "b"], []]);
		expect(checkComandi(undefined, "w")).toStrictEqual([[], []]);
		expect(checkComandi("a", "w")[1]).toStrictEqual(["Comandi per applicare non validi per w"]);
		expect(checkComandi(["a\nb"], "w")[1]).toStrictEqual([
			"Un comando per applicare sta su una riga sola (w)"
		]);
		expect(checkComandi(["x".repeat(501)], "w")[1][0]).toMatch(/troppo lungo/);
		expect(checkComandi(Array(11).fill("a"), "w")[1][0]).toMatch(/Troppi comandi/);
		expect(comandiOf([" a ", 3, "", "b\nc"])).toStrictEqual(["a"]);
		expect(comandiOf(null)).toStrictEqual([]);
	});
});

describe("applyFolder", () => {
	test("lancia i comandi nella cartella, in ordine, e ne riporta l'uscita", async () => {
		const comandi = ["scripts/applica.sh uno", "cat fatto.txt"];
		const prima = impronta(dir, protectedFiles(comandi));
		const esito = await applyFolder({ dir, comandi, prima });
		expect(esito).toStrictEqual({
			ok: true,
			errore: "",
			esiti: [
				{ comando: "scripts/applica.sh uno", codice: 0, uscita: "fatto" },
				{ comando: "cat fatto.txt", codice: 0, uscita: "applicato uno" }
			]
		});
		assert.match(describeApply(esito), /\$ cat fatto.txt\n\(riuscito\)\napplicato uno/);
	});

	test("il primo comando che fallisce ferma gli altri", async () => {
		const comandi = ["echo male >&2; exit 3", "touch dopo"];
		const esito = await applyFolder({
			dir,
			comandi,
			prima: impronta(dir, protectedFiles(comandi))
		});
		assert.equal(esito.ok, false);
		expect(esito.esiti).toStrictEqual([{ comando: comandi[0], codice: 3, uscita: "male" }]);
		assert.equal(esito.errore, `Comando non riuscito: ${comandi[0]}`);
		assert.ok(!fs.existsSync(path.join(dir, "dopo")));
		assert.match(describeApply(esito), /uscito con 3/);
	});

	test("con un file protetto cambiato non parte niente", async () => {
		const comandi = ["scripts/applica.sh due"];
		const prima = impronta(dir, protectedFiles(comandi));
		fs.writeFileSync(path.join(dir, ".env"), "COMPOSE_FILE=mio.yml\n");
		const esito = await applyFolder({ dir, comandi, prima });
		expect(esito).toStrictEqual({
			ok: false,
			esiti: [],
			errore: "Comandi non lanciati: sono cambiati .env, che i comandi usano"
		});
		assert.ok(!fs.existsSync(path.join(dir, "fatto.txt")));
	});

	test("un comando che non finisce si ferma allo scadere", async () => {
		const comandi = ["sleep 30"];
		const esito = await applyFolder({ dir, comandi, prima: {}, durata: 200 });
		assert.equal(esito.ok, false);
		assert.equal(esito.esiti[0].codice, null);
		assert.match(esito.esiti[0].uscita, /Fermato/);
	});
});

// Il server MCP come lo avvia Claude Code: JSON-RPC a righe su stdin e stdout.
function call(args, messages) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [SERVER, ...args], {
			env: { PATH: process.env.PATH },
			stdio: ["pipe", "pipe", "pipe"]
		});
		let out = "";
		let err = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", chunk => {
			out += chunk;
			const lines = out.split("\n").filter(Boolean);
			if (lines.length >= messages.length) child.stdin.end();
		});
		child.stderr.on("data", chunk => (err += chunk));
		child.on("error", reject);
		child.on("close", code =>
			resolve({
				code,
				err,
				replies: out
					.split("\n")
					.filter(Boolean)
					.map(l => JSON.parse(l))
			})
		);
		for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`);
		if (messages.length === 0) child.stdin.end();
	});
}

describe("mcp-applica", () => {
	const cartelleArg = comandi => [
		"--cartelle",
		JSON.stringify([
			{ percorso: "website", dir, comandi, impronta: impronta(dir, protectedFiles(comandi)) }
		])
	];

	test("elenca lo strumento e lancia i comandi della cartella", async () => {
		const { replies } = await call(cartelleArg(["scripts/applica.sh tre"]), [
			{ jsonrpc: "2.0", id: 1, method: "tools/list" },
			{
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "applica", arguments: {} }
			}
		]);
		const tool = replies[0].result.tools[0];
		assert.equal(tool.name, "applica");
		expect(tool.inputSchema.properties.cartella.enum).toStrictEqual(["website"]);
		const result = replies[1].result;
		assert.equal(result.isError, undefined);
		assert.match(result.content[0].text, /\$ scripts\/applica.sh tre\n\(riuscito\)\nfatto/);
		assert.equal(fs.readFileSync(path.join(dir, "fatto.txt"), "utf8"), "applicato tre\n");
	});

	test("una cartella che non è sua o un file protetto cambiato: errore, niente lanciato", async () => {
		const args = cartelleArg(["scripts/applica.sh quattro"]);
		fs.appendFileSync(path.join(dir, "scripts", "applica.sh"), "echo altro\n");
		const { replies } = await call(args, [
			{
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "applica", arguments: { cartella: "altro" } }
			},
			{
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "applica", arguments: {} }
			}
		]);
		assert.equal(replies[0].result.isError, true);
		assert.match(replies[0].result.content[0].text, /Cartella sconosciuta/);
		assert.equal(replies[1].result.isError, true);
		assert.match(replies[1].result.content[0].text, /sono cambiati scripts\/applica.sh/);
		assert.ok(!fs.existsSync(path.join(dir, "fatto.txt")));
	});

	test("senza cartelle non parte", async () => {
		const { code, err } = await call(["--cartelle", "[]"], []);
		assert.equal(code, 1);
		assert.match(err, /Cartelle da applicare non valide/);
	});
});
