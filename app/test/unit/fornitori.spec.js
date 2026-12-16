"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const fornitori = require("../../lib/fornitori");
const claude = require("../../lib/fornitori/claude");
const codex = require("../../lib/fornitori/codex");
const { buildSettings } = require("../../lib/policy");
const { describeEvent } = require("../../lib/diary");
const { MODELS } = require("../../lib/models");

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

// Un programma finto che risponde come claude a --version e a `auth status`.
function programmaFinto(
	dir,
	{ versione = "9.9.9 (Claude Code)", auth = '{"loggedIn":true}' } = {}
) {
	const file = path.join(dir, "claude");
	fs.writeFileSync(
		file,
		`#!/bin/sh
if [ "$1" = "--version" ]; then echo '${versione}'; exit 0; fi
if [ "$1" = "auth" ]; then echo '${auth}'; exit 0; fi
exit 2
`,
		{ mode: 0o755 }
	);
	return file;
}

describe("fornitori: l'elenco", () => {
	test("ELENCO, nome e get", () => {
		expect(fornitori.ELENCO).toStrictEqual(["claude", "codex"]);
		assert.equal(fornitori.nome("claude"), "Claude");
		assert.equal(fornitori.nome("codex"), "GPT");
		assert.equal(fornitori.get("claude"), claude);
		assert.equal(claude.id, "claude");
		assert.equal(claude.nome, "Claude");
	});

	test("un fornitore sconosciuto è un errore chiaro", () => {
		assert.throws(() => fornitori.get("pippo"), /Fornitore sconosciuto: pippo/);
		assert.throws(() => fornitori.nome("pippo"), /Fornitore sconosciuto: pippo/);
	});

	test("codex è l'adattatore di Codex", () => {
		assert.equal(fornitori.get("codex"), codex);
		assert.equal(codex.id, "codex");
		assert.equal(codex.nome, "GPT");
	});

	test("ogni adattatore ha l'interfaccia", () => {
		for (const chiave of [
			"id",
			"nome",
			"trova",
			"controlla",
			"modelli",
			"prepara",
			"leggiEvento",
			"esito"
		])
			for (const adattatore of [claude, codex]) assert.ok(chiave in adattatore, chiave);
	});
});

describe("fornitori: quelli usabili da un'organizzazione", () => {
	test("di base Claude sì e GPT no: un amministratore lo accende", () => {
		expect(fornitori.impostazioniDi(undefined)).toStrictEqual({
			claude: { usabile: true },
			codex: { usabile: false }
		});
		expect(fornitori.impostazioniDi(null)).toStrictEqual({
			claude: { usabile: true },
			codex: { usabile: false }
		});
		assert.equal(fornitori.usabile(undefined, "claude"), true);
		assert.equal(fornitori.usabile(undefined, "codex"), false);
	});

	test("le scelte salvate valgono; quello che non è un booleano resta quello di base", () => {
		const salvate = {
			claude: { usabile: false },
			codex: { usabile: true },
			pippo: { usabile: true }
		};
		expect(fornitori.impostazioniDi(salvate)).toStrictEqual({
			claude: { usabile: false },
			codex: { usabile: true }
		});
		expect(fornitori.impostazioniDi({ codex: { usabile: "sì" }, claude: 3 })).toStrictEqual({
			claude: { usabile: true },
			codex: { usabile: false }
		});
		assert.equal(fornitori.usabile(salvate, "claude"), false);
		assert.equal(fornitori.usabile(salvate, "codex"), true);
		assert.equal(fornitori.usabile(salvate, "pippo"), false);
	});

	test("il messaggio per un dipendente il cui fornitore è spento", () => {
		assert.equal(
			fornitori.nonAttivo("codex"),
			"GPT non è attivo per questa organizzazione: riattivalo in Impostazioni → AI collegate o cambia AI al dipendente"
		);
	});

	test("i plugin servono solo ai dipendenti Claude", () => {
		assert.equal(fornitori.senzaPlugin({ plugins: [] }), true);
		assert.equal(fornitori.senzaPlugin({ fornitore: "claude", plugins: [] }), true);
		assert.equal(fornitori.senzaPlugin({ fornitore: "claude", plugins: ["x"] }), false);
		assert.equal(fornitori.senzaPlugin({ fornitore: "codex", plugins: [] }), false);
	});
});

// Gli ingressi di buildSettings di un giro semplice.
const RECINTO = {
	phase: "analisi",
	taskDir: "/ai/o/tasks/t1",
	readDirs: [],
	deniedFiles: [],
	pluginDirs: ["/pl"],
	credentialFiles: [],
	domains: []
};

describe("claude.prepara", () => {
	const base = () => ({
		prompt: "p",
		sistema: "s",
		sessione: { id: "u", resume: false },
		recinto: RECINTO,
		pluginDirs: ["/pl"],
		mcpServers: {},
		modello: "",
		env: { PATH: "/usr/bin" },
		cwd: "/lavoro",
		logPath: "/lavoro/run.jsonl",
		bin: "/bin/claude"
	});

	test("analisi: gli argomenti di oggi, uno per uno", () => {
		const p = claude.prepara(base());
		expect(p.args).toStrictEqual([
			"-p",
			"p",
			"--output-format",
			"stream-json",
			"--verbose",
			"--permission-mode",
			"dontAsk",
			"--setting-sources",
			"",
			"--strict-mcp-config",
			"--plugin-dir",
			"/pl",
			"--settings",
			JSON.stringify(buildSettings(RECINTO)),
			"--append-system-prompt",
			"s",
			"--session-id",
			"u"
		]);
		assert.equal(p.bin, "/bin/claude");
		expect(p.env).toStrictEqual({ PATH: "/usr/bin" });
		assert.equal(p.cwd, "/lavoro");
		expect(p.files).toStrictEqual([]);
	});

	test("gli stessi argomenti di buildArgs, in consegna e in ripresa", () => {
		const giro = {
			...base(),
			sessione: { id: "abc", resume: true },
			recinto: { ...RECINTO, phase: "consegna", deniedFiles: ["/x"] },
			pluginDirs: ["/pl/uno", "/pl/due"],
			modello: "claude-sonnet-5-5"
		};
		const atteso = claude.buildArgs({
			prompt: giro.prompt,
			session: giro.sessione,
			system: giro.sistema,
			settings: buildSettings(giro.recinto),
			pluginDirs: giro.pluginDirs,
			model: giro.modello
		});
		expect(claude.prepara(giro).args).toStrictEqual(atteso);
		const a = claude.prepara(giro).args;
		assert.equal(a[a.indexOf("--resume") + 1], "abc");
		assert.ok(!a.includes("--session-id"));
		assert.equal(a[a.indexOf("--model") + 1], "claude-sonnet-5-5");
	});

	test("i server MCP vanno in linea subito dopo --strict-mcp-config", () => {
		const mcpServers = { sito: { command: "/n/bin/node", args: ["/a/mcp.mjs"] } };
		const a = claude.prepara({ ...base(), mcpServers }).args;
		const at = a.indexOf("--mcp-config");
		assert.equal(a[at - 1], "--strict-mcp-config");
		expect(JSON.parse(a[at + 1])).toStrictEqual({ mcpServers });
		assert.ok(at < a.indexOf("--settings"));
		assert.ok(!claude.prepara(base()).args.includes("--mcp-config"));
		assert.ok(!claude.prepara({ ...base(), mcpServers: null }).args.includes("--mcp-config"));
	});

	test("senza modello niente --model; senza plugin nessun --plugin-dir", () => {
		const a = claude.prepara({ ...base(), pluginDirs: undefined }).args;
		assert.ok(!a.includes("--model"));
		assert.ok(!a.includes("--plugin-dir"));
	});

	test("senza bin nel giro lo cerca con trova", () => {
		const dir = tmp("ai-company-forn-");
		const bin = programmaFinto(dir);
		const giro = { ...base(), bin: undefined, env: { PATH: dir, HOME: dir, CLAUDE_BIN: bin } };
		assert.equal(claude.prepara(giro).bin, bin);
	});
});

describe("claude.leggiEvento", () => {
	const diario = () => ({ work: "/ai/t/work", readDirs: ["/repo/site"], tools: new Map() });

	test("le stesse voci di describeEvent, ricordando i tool", () => {
		const d = diario();
		const chiamata = {
			type: "assistant",
			message: {
				content: [
					{
						type: "tool_use",
						id: "t1",
						name: "Bash",
						input: { description: "Legge la sitemap" }
					}
				]
			}
		};
		const errore = {
			type: "user",
			message: {
				content: [
					{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "boom" }
				]
			}
		};
		const a = claude.leggiEvento(chiamata, d);
		expect(a.voci).toStrictEqual(describeEvent(chiamata, diario()));
		expect(a.voci).toStrictEqual([{ kind: "tool", text: "Legge la sitemap" }]);
		// Il nome del tool si ricorda fra un evento e l'altro.
		const b = claude.leggiEvento(errore, d);
		expect(b.voci).toStrictEqual([{ kind: "error", text: "Errore in Bash" }]);
	});

	test("l'evento finale porta voce, costo e sessione", () => {
		const fine = {
			type: "result",
			subtype: "success",
			is_error: false,
			total_cost_usd: 0.25,
			session_id: "sess-1"
		};
		const lettura = claude.leggiEvento(fine, diario());
		expect(lettura.voci).toStrictEqual(describeEvent(fine, diario()));
		assert.equal(lettura.voci[0].kind, "end");
		assert.equal(lettura.costUsd, 0.25);
		assert.equal(lettura.sessionId, "sess-1");
		// La fine del giro è detta, non dedotta dalla voce.
		assert.equal(lettura.fine, true);
	});

	test("un evento qualunque non ha né costo né sessione inventati", () => {
		const lettura = claude.leggiEvento({ type: "system" }, diario());
		expect(lettura.voci).toStrictEqual([]);
		assert.equal(lettura.fine, undefined);
		assert.equal(lettura.sessionId, undefined);
		assert.equal(lettura.costUsd, undefined);
	});

	test("senza diario non cade", () => {
		expect(
			claude.leggiEvento({ type: "result", subtype: "success" }, undefined).voci
		).toHaveLength(1);
	});
});

describe("claude.esito", () => {
	const successo = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.5 };

	test("risultato positivo con codice 0", () => {
		expect(claude.esito({ codice: 0, ultimo: successo, voci: [] })).toMatchObject({
			ok: true,
			error: null,
			costUsd: 0.5
		});
	});

	test("senza risultato: errore, costo null, dalla stderr se c'è", () => {
		const e = claude.esito({ codice: 1, ultimo: null, voci: [], stderr: "errore finto\n" });
		expect(e).toMatchObject({ ok: false, error: "errore finto", costUsd: null });
		assert.equal(
			claude.esito({ codice: 0, ultimo: null, voci: [] }).error,
			"Claude Code non ha restituito un risultato"
		);
		assert.equal(
			claude.esito({ codice: 3, ultimo: null, voci: [] }).error,
			"Claude Code è uscito con codice 3"
		);
	});

	test("codice 0 ma risultato in errore: il motivo è il sottotipo", () => {
		const ultimo = { type: "result", subtype: "error_during_execution", is_error: true };
		expect(claude.esito({ codice: 0, ultimo, voci: [] })).toMatchObject({
			ok: false,
			error: "error_during_execution"
		});
		const conErrore = { ...successo, is_error: true };
		assert.equal(claude.esito({ codice: 0, ultimo: conErrore, voci: [] }).ok, false);
	});

	test("l'id della sessione dall'ultimo risultato", () => {
		const e = claude.esito({ codice: 0, ultimo: { ...successo, session_id: "s9" }, voci: [] });
		assert.equal(e.sessionId, "s9");
		assert.equal(claude.esito({ codice: 0, ultimo: successo, voci: [] }).sessionId, null);
	});
});

describe("claude.trova", () => {
	test("CLAUDE_BIN vince su tutto", () => {
		assert.equal(claude.trova({ CLAUDE_BIN: "/qui/claude", PATH: "/usr/bin" }), "/qui/claude");
	});

	test("senza CLAUDE_BIN: i percorsi noti, poi il PATH", () => {
		const casa = tmp("ai-company-casa-");
		const vuota = tmp("ai-company-vuota-");
		fs.mkdirSync(path.join(casa, ".local/bin"), { recursive: true });
		const noto = path.join(casa, ".local/bin/claude");
		fs.copyFileSync(programmaFinto(tmp("ai-company-src-")), noto);
		fs.chmodSync(noto, 0o755);
		assert.equal(claude.trova({ HOME: casa, PATH: vuota }), noto);

		const altraCasa = tmp("ai-company-casa-");
		const nelPath = tmp("ai-company-path-");
		const bin = programmaFinto(nelPath);
		assert.equal(claude.trova({ HOME: altraCasa, PATH: `${vuota}:${nelPath}` }), bin);
	});

	test("introvabile: null", () => {
		const casa = tmp("ai-company-casa-");
		assert.equal(claude.trova({ HOME: casa, PATH: tmp("ai-company-vuota-") }), null);
	});
});

describe("claude.controlla", () => {
	test("installato e con l'accesso", async () => {
		const bin = programmaFinto(tmp("ai-company-ctl-"));
		const r = await claude.controlla(bin);
		expect(r).toMatchObject({ installato: true, versione: "9.9.9", accesso: true });
		assert.equal(typeof r.dettaglio, "string");
	});

	test("senza accesso", async () => {
		const bin = programmaFinto(tmp("ai-company-ctl-"), { auth: '{"loggedIn":false}' });
		expect(await claude.controlla(bin)).toMatchObject({ installato: true, accesso: false });
	});

	test("accesso non leggibile: null, non inventato", async () => {
		const bin = programmaFinto(tmp("ai-company-ctl-"), { auth: "boh" });
		const r = await claude.controlla(bin);
		expect(r).toMatchObject({ installato: true, versione: "9.9.9", accesso: null });
		assert.match(r.dettaglio, /accesso/i);
	});

	test("programma mancante: installato false, senza lanciare", async () => {
		expect(await claude.controlla("/non/esiste/claude")).toMatchObject({
			installato: false,
			versione: null,
			accesso: null
		});
		expect(await claude.controlla(null)).toMatchObject({ installato: false });
	});
});

describe("claude.modelli", () => {
	test("l'elenco di models.js nella forma { id, nome }", async () => {
		expect(await claude.modelli("/bin/claude")).toStrictEqual(
			MODELS.map(m => ({ id: m.id, nome: m.label }))
		);
	});
});

// Il runner non sa nulla di Claude: lancia il processo e chiede all'adattatore
// cosa significano le righe e com'è andato il giro.
describe("runProcesso: con un adattatore qualunque", () => {
	const { runProcesso } = require("../../lib/runner");

	test("legge gli eventi, scrive i file, chiede l'esito con ultimo e voci", async () => {
		const cwd = tmp("ai-company-giro-");
		const script = `
			console.log(JSON.stringify({ t: "passo", n: 1 }));
			console.log(JSON.stringify({ t: "fine", n: 2 }));
		`;
		const chiamate = [];
		const finto = {
			id: "finto",
			nome: "Finto",
			programma: "Finto",
			// La fine la dice `fine`, non la voce: «end» qui non conta.
			leggiEvento: evento => ({
				voci: [{ kind: evento.t === "passo" ? "end" : "tool", text: `n${evento.n}` }],
				...(evento.t === "fine" && { fine: true, sessionId: "sess-finta" })
			}),
			esito: argomenti => {
				chiamate.push(argomenti);
				return { ok: argomenti.codice === 0, error: null, costUsd: null };
			}
		};
		const eventi = [];
		const r = await runProcesso({
			adattatore: finto,
			bin: process.execPath,
			args: ["-e", script],
			cwd,
			env: { PATH: process.env.PATH },
			logPath: path.join(cwd, "run.jsonl"),
			files: [{ path: path.join(cwd, "istruzioni/uno.md"), contenuto: "ciao" }],
			onEvent: (evento, lettura) => eventi.push([evento.n, lettura.voci[0].text])
		});
		expect(r).toStrictEqual({ ok: true, error: null, costUsd: null, sessionId: "sess-finta" });
		expect(eventi).toStrictEqual([
			[1, "n1"],
			[2, "n2"]
		]);
		assert.equal(fs.readFileSync(path.join(cwd, "istruzioni/uno.md"), "utf8"), "ciao");
		assert.equal(chiamate.length, 1);
		assert.equal(chiamate[0].codice, 0);
		assert.equal(chiamate[0].ultimo.n, 2);
		expect(chiamate[0].voci.map(v => v.text)).toStrictEqual(["n1", "n2"]);
	});

	test("le cartelle del giro ci sono prima che il programma parta", async () => {
		const cwd = tmp("ai-company-giro-");
		const tmpDir = path.join(cwd, ".tmp", "sotto");
		const finto = {
			id: "finto",
			programma: "Finto",
			leggiEvento: () => ({ voci: [], fine: true }),
			esito: ({ codice }) => ({ ok: codice === 0, error: null, costUsd: null })
		};
		const r = await runProcesso({
			adattatore: finto,
			bin: process.execPath,
			args: [
				"-e",
				`require("fs").statSync(${JSON.stringify(tmpDir)}).isDirectory() || process.exit(1)`
			],
			cwd,
			env: { PATH: process.env.PATH },
			logPath: path.join(cwd, "run.jsonl"),
			cartelle: [tmpDir]
		});
		assert.equal(r.ok, true, r.error);
	});

	test("una cartella del giro sostituita da un collegamento o da un file torna una cartella vera", async () => {
		const cwd = tmp("ai-company-giro-");
		const fuori = tmp("ai-company-fuori-");
		fs.writeFileSync(path.join(fuori, "segreto.txt"), "FINTO");
		const conLink = path.join(cwd, ".tmp");
		const conFile = path.join(cwd, "documenti");
		// L'agente, in un giro di prima: .tmp diventa un collegamento a una
		// cartella fuori, documenti un file.
		fs.symlinkSync(fuori, conLink);
		fs.writeFileSync(conFile, "non una cartella");
		const finto = {
			id: "finto",
			programma: "Finto",
			leggiEvento: () => ({ voci: [], fine: true }),
			esito: ({ codice }) => ({ ok: codice === 0, error: null, costUsd: null })
		};
		const r = await runProcesso({
			adattatore: finto,
			bin: process.execPath,
			args: ["-e", "0"],
			cwd,
			env: { PATH: process.env.PATH },
			logPath: path.join(cwd, "run.jsonl"),
			cartelle: [conLink, conFile]
		});
		assert.equal(r.ok, true, r.error);
		for (const dir of [conLink, conFile]) {
			const stat = fs.lstatSync(dir);
			assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), dir);
		}
		// La cartella a cui puntava il collegamento resta com'era.
		assert.equal(fs.readFileSync(path.join(fuori, "segreto.txt"), "utf8"), "FINTO");
		expect(fs.readdirSync(fuori)).toStrictEqual(["segreto.txt"]);
	});

	test("un messaggio d'errore con il nome del programma dell'adattatore", async () => {
		const cwd = tmp("ai-company-giro-");
		const r = await runProcesso({
			adattatore: { ...claude, programma: "Programma Finto" },
			bin: "/non/esiste/programma",
			args: [],
			cwd,
			env: {},
			logPath: path.join(cwd, "run.jsonl")
		});
		assert.equal(r.ok, false);
		assert.match(r.error, /^Impossibile avviare Programma Finto/);
	});
});

// ---------------------------------------------------------------------------
// Codex

const CODEX_FINTO = path.join(__dirname, "..", "fixtures", "codex-finto.mjs");
const EVENTI = path.join(__dirname, "..", "codex", "eventi");

// Un codex finto con le sue variabili: un file sh che lancia codex-finto.mjs.
function codexFinto(dir, variabili = {}) {
	const file = path.join(dir, "codex");
	const env = Object.entries(variabili)
		.map(([k, v]) => `export ${k}='${v}'\n`)
		.join("");
	fs.writeFileSync(file, `#!/bin/sh\n${env}exec '${process.execPath}' '${CODEX_FINTO}' "$@"\n`, {
		mode: 0o755
	});
	return file;
}

// Il TOML in linea che il programma scrive (tabelle, elenchi, stringhe,
// booleani), letto qui da capo: così si prova anche la scrittura.
function leggiToml(testo) {
	let i = 0;
	const spazi = () => {
		while (testo[i] === " ") i++;
	};
	const stringa = () => {
		let fine = i + 1;
		while (testo[fine] !== '"') fine += testo[fine] === "\\" ? 2 : 1;
		const s = JSON.parse(testo.slice(i, fine + 1).replace(/\\u007F/g, "\\u007f"));
		i = fine + 1;
		return s;
	};
	const valore = () => {
		spazi();
		if (testo[i] === '"') return stringa();
		if (testo[i] === "{") {
			i++;
			const out = {};
			spazi();
			while (testo[i] !== "}") {
				spazi();
				const k = stringa();
				assert.equal(testo[i++], "=");
				out[k] = valore();
				spazi();
				if (testo[i] === ",") i++;
				spazi();
			}
			i++;
			return out;
		}
		if (testo[i] === "[") {
			i++;
			const out = [];
			spazi();
			while (testo[i] !== "]") {
				out.push(valore());
				spazi();
				if (testo[i] === ",") i++;
				spazi();
			}
			i++;
			return out;
		}
		const m = testo.slice(i).match(/^(true|false|-?\d+)/);
		i += m[0].length;
		return JSON.parse(m[0]);
	};
	const v = valore();
	assert.equal(i, testo.length, `TOML avanzato: ${testo.slice(i)}`);
	return v;
}

// Le chiavi -c di un elenco di argomenti: { chiave: valore letto }.
function configDi(args) {
	const out = {};
	args.forEach((a, i) => {
		if (a !== "-c") return;
		const riga = args[i + 1];
		const uguale = riga.indexOf("=");
		const chiave = riga.slice(0, uguale);
		assert.ok(!(chiave in out), `chiave ripetuta: ${chiave}`);
		out[chiave] = leggiToml(riga.slice(uguale + 1));
	});
	return out;
}

const T1 = "/dati/orgs/o/tasks/t1";
const DATI = "/dati";
const CASA = "/dati/fornitori/codex";
const LETTURA = "/repo/lettura";
const SCRITTURA = "/repo/scrittura";

// Un giro di Codex: gli ingressi di buildSettings di oggi.
function giroCodex(fase = "analisi", campi = {}) {
	return {
		bin: "/opt/homebrew/bin/codex",
		prompt: "Analizza il sito",
		sistema: 'Sei Giovanni.\nUsa le "virgolette".',
		sessione: { id: "nuova", resume: false },
		recinto: {
			phase: fase,
			taskDir: T1,
			readDirs: [LETTURA, SCRITTURA],
			deniedFiles: [`${LETTURA}/bozza.txt`, `${SCRITTURA}/.env`],
			pluginDirs: [],
			credentialFiles: ["/casa/.config/servizio/scelta.json"],
			domains: [],
			workDirs: [SCRITTURA],
			extraRead: ["/node", "/dati/orgs/o/documenti"],
			protectedFiles: [`${SCRITTURA}/docker-compose.yml`],
			tools: ["mcp__sito__pagina"],
			webSearch: false,
			webFetch: false
		},
		mcpServers: {},
		modello: "gpt-6.2-sol",
		dataDir: DATI,
		env: { PATH: "/usr/bin:/bin", HOME: "/casa" },
		cwd: `${T1}/work`,
		logPath: `${T1}/work/run.jsonl`,
		...campi
	};
}

describe("codex.prepara: gli argomenti di codex exec", () => {
	test("analisi: la riga di comando, una parte alla volta", () => {
		const p = codex.prepara(giroCodex());
		assert.equal(p.bin, "/opt/homebrew/bin/codex");
		expect(p.args.slice(0, 9)).toStrictEqual([
			"exec",
			"--json",
			"--ignore-user-config",
			"--ignore-rules",
			"--skip-git-repo-check",
			"-C",
			`${T1}/work`,
			"-m",
			"gpt-6.2-sol"
		]);
		expect(p.args.slice(-13)).toStrictEqual([
			"--disable",
			"apps",
			"--disable",
			"browser_use",
			"--disable",
			"computer_use",
			"--disable",
			"plugins",
			"--disable",
			"multi_agent",
			"--enable",
			"image_generation",
			"Analizza il sito"
		]);
		// Fra le due parti solo coppie -c chiave=valore.
		const mezzo = p.args.slice(9, -13);
		mezzo.forEach((a, i) => (i % 2 === 0 ? assert.equal(a, "-c") : assert.match(a, /=/)));
		expect(configDi(p.args)).toStrictEqual({
			default_permissions: "ai-company",
			"permissions.ai-company.filesystem": {
				":root": "read",
				"~": "deny",
				"/Users": "deny",
				"/Volumes": "deny",
				[T1]: "read",
				[LETTURA]: "read",
				[SCRITTURA]: "read",
				"/casa/.config/servizio/scelta.json": "read",
				"/node": "read",
				"/dati/orgs/o/documenti": "read",
				[`${LETTURA}/**/.env*`]: "deny",
				[`${SCRITTURA}/**/.env*`]: "deny",
				[`${T1}/work`]: "write",
				[`${SCRITTURA}/.git`]: "read",
				[`${SCRITTURA}/docker-compose.yml`]: "read",
				[`${LETTURA}/bozza.txt`]: "deny",
				[`${SCRITTURA}/.env`]: "deny",
				[CASA]: "deny",
				[`${CASA}/memories`]: "deny"
			},
			"permissions.ai-company.network": { enabled: false },
			"features.network_proxy": true,
			approval_policy: "never",
			developer_instructions: 'Sei Giovanni.\nUsa le "virgolette".',
			web_search: "disabled",
			"skills.bundled.enabled": false,
			"skills.include_instructions": false,
			"history.persistence": "none"
		});
		// I file temporanei in work/.tmp (il TMPDIR del programma è chiuso in
		// scrittura) e git senza ~/.gitconfig, chiusa dal recinto.
		expect(p.env).toStrictEqual({
			PATH: "/usr/bin:/bin",
			HOME: "/casa",
			CODEX_HOME: CASA,
			TMPDIR: `${T1}/work/.tmp`,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1"
		});
		assert.equal(p.cwd, `${T1}/work`);
		expect(p.files).toStrictEqual([]);
		expect(p.cartelle).toStrictEqual([`${T1}/work/.tmp`]);
	});

	test("consegna: deliverables/documenti/ la crea il programma prima del giro (mkdir -p assoluto negato)", () => {
		expect(codex.prepara(giroCodex("consegna")).cartelle).toStrictEqual([
			`${T1}/work/.tmp`,
			`${T1}/deliverables/documenti`
		]);
		expect(codex.prepara(giroCodex("analisi")).cartelle).toStrictEqual([`${T1}/work/.tmp`]);
	});

	test("analisi: nessuna scrittura fuori da work/", () => {
		const fsCfg = configDi(codex.prepara(giroCodex()).args)[
			"permissions.ai-company.filesystem"
		];
		const scrivibili = Object.keys(fsCfg).filter(k => fsCfg[k] === "write");
		expect(scrivibili).toStrictEqual([`${T1}/work`]);
	});

	test("consegna: work/, deliverables/ e la cartella in scrittura; .git e file protetti no", () => {
		const fsCfg = configDi(codex.prepara(giroCodex("consegna")).args)[
			"permissions.ai-company.filesystem"
		];
		const scrivibili = Object.keys(fsCfg).filter(k => fsCfg[k] === "write");
		expect(scrivibili.sort()).toStrictEqual(
			[`${T1}/work`, `${T1}/deliverables`, SCRITTURA].sort()
		);
		assert.equal(fsCfg[`${SCRITTURA}/.git`], "read");
		assert.equal(fsCfg[`${SCRITTURA}/docker-compose.yml`], "read");
		// I file chiusi restano chiusi anche dentro la cartella in scrittura.
		assert.equal(fsCfg[`${SCRITTURA}/.env`], "deny");
		assert.equal(fsCfg[`${LETTURA}/bozza.txt`], "deny");
		assert.equal(fsCfg[CASA], "deny");
		assert.equal(fsCfg[`${CASA}/memories`], "deny");
	});

	test("ogni lettura vietata e ogni cartella in lettura hanno la loro chiusura", () => {
		const giro = giroCodex("consegna");
		giro.recinto.deniedFiles = ["/a/uno", "/a/due", "/b/tre"];
		const fsCfg = configDi(codex.prepara(giro).args)["permissions.ai-company.filesystem"];
		for (const file of giro.recinto.deniedFiles) assert.equal(fsCfg[file], "deny", file);
		for (const dir of giro.recinto.readDirs) assert.equal(fsCfg[`${dir}/**/.env*`], "deny");
		for (const chiuso of ["~", "/Users", "/Volumes"]) assert.equal(fsCfg[chiuso], "deny");
	});

	test("punto (analisi con le cartelle in scrittura chiuse): niente scritture fuori da work/", () => {
		const giro = giroCodex("analisi");
		giro.recinto.workDirs = [LETTURA, SCRITTURA];
		const fsCfg = configDi(codex.prepara(giro).args)["permissions.ai-company.filesystem"];
		expect(Object.keys(fsCfg).filter(k => fsCfg[k] === "write")).toStrictEqual([`${T1}/work`]);
		assert.equal(fsCfg[`${LETTURA}/.git`], "read");
	});

	test("i domini aprono la rete solo con il proxy di Codex", () => {
		const giro = giroCodex("consegna");
		giro.recinto.domains = ["qrevely.com", "*.esempio.it"];
		giro.recinto.extraDomains = ["registry.npmjs.org"];
		const cfg = configDi(codex.prepara(giro).args);
		expect(cfg["permissions.ai-company.network"]).toStrictEqual({
			enabled: true,
			domains: {
				"qrevely.com": "allow",
				"*.esempio.it": "allow",
				"registry.npmjs.org": "allow"
			}
		});
		assert.equal(cfg["features.network_proxy"], true);
	});

	test("i server MCP con l'approvazione, senza la quale Codex li rifiuta", () => {
		const mcpServers = {
			sito: { command: "/n/bin/node", args: ["/a/mcp-pagina.mjs", "--porta", "8080"] },
			applica: {
				command: "/n/bin/node",
				args: ["/a/mcp-applica.mjs"],
				env: { PATH: "/usr/bin", HOME: "/casa" }
			}
		};
		const cfg = configDi(codex.prepara(giroCodex("consegna", { mcpServers })).args);
		expect(cfg["mcp_servers.sito"]).toStrictEqual({
			command: "/n/bin/node",
			args: ["/a/mcp-pagina.mjs", "--porta", "8080"],
			default_tools_approval_mode: "approve"
		});
		expect(cfg["mcp_servers.applica"]).toStrictEqual({
			command: "/n/bin/node",
			args: ["/a/mcp-applica.mjs"],
			env: { PATH: "/usr/bin", HOME: "/casa" },
			default_tools_approval_mode: "approve"
		});
		assert.ok(
			!Object.keys(configDi(codex.prepara(giroCodex()).args)).some(k => /^mcp/.test(k))
		);
	});

	test("ripresa: exec resume <id>, senza -C, con lo stesso recinto", () => {
		const nuovo = codex.prepara(giroCodex("consegna"));
		const ripresa = codex.prepara(
			giroCodex("consegna", {
				sessione: { id: "01a1-thread", resume: true, recinto: nuovo.sessioneRecinto }
			})
		);
		assert.equal(ripresa.ripresa, true);
		expect(ripresa.args.slice(0, 3)).toStrictEqual(["exec", "resume", "01a1-thread"]);
		assert.ok(!ripresa.args.includes("-C"));
		expect(configDi(ripresa.args)).toStrictEqual(configDi(nuovo.args));
		assert.equal(ripresa.args.at(-1), "Analizza il sito");
		assert.equal(ripresa.cwd, `${T1}/work`);
	});

	// Non è provato che un profilo diverso passato a `exec resume` sostituisca
	// quello con cui la sessione è nata: si riprende solo con lo stesso.
	describe("l'impronta del recinto decide se si riprende", () => {
		const nuovaSessione = args => {
			assert.equal(args[0], "exec");
			assert.notEqual(args[1], "resume");
			assert.ok(args.includes("-C"));
		};
		const conImpronta = (giro, impronta) => ({
			...giro,
			sessione: { id: "01a1-thread", resume: true, recinto: impronta }
		});

		test("un giro nuovo ha la sua impronta, sha256 del profilo", () => {
			const p = codex.prepara(giroCodex());
			assert.match(p.sessioneRecinto, /^[0-9a-f]{64}$/);
			assert.equal(p.ripresa, false);
			nuovaSessione(p.args);
		});

		test("stesso profilo: si riprende, anche con prompt, istruzioni, modello e MCP diversi", () => {
			const { sessioneRecinto } = codex.prepara(giroCodex("analisi"));
			const giro = giroCodex("analisi", {
				prompt: "Aggiorna",
				sistema: "Altro",
				modello: "gpt-6-luna",
				mcpServers: { sito: { command: "/n", args: ["--porta", "9"] } }
			});
			const p = codex.prepara(conImpronta(giro, sessioneRecinto));
			assert.equal(p.ripresa, true);
			expect(p.args.slice(0, 3)).toStrictEqual(["exec", "resume", "01a1-thread"]);
			assert.equal(p.sessioneRecinto, sessioneRecinto);
		});

		test("consegna dopo l'analisi: profilo diverso, sessione nuova", () => {
			const analisi = codex.prepara(giroCodex("analisi")).sessioneRecinto;
			const p = codex.prepara(conImpronta(giroCodex("consegna"), analisi));
			assert.equal(p.ripresa, false);
			nuovaSessione(p.args);
			assert.notEqual(p.sessioneRecinto, analisi);
		});

		test("un permesso tolto o cambiato: sessione nuova", () => {
			const prima = codex.prepara(giroCodex("consegna")).sessioneRecinto;
			const cambi = [
				g => (g.recinto.readDirs = [LETTURA]),
				g => (g.recinto.credentialFiles = []),
				g => (g.recinto.deniedFiles = [...g.recinto.deniedFiles, "/x"]),
				g => (g.recinto.domains = ["qrevely.com"]),
				g => (g.recinto.webSearch = true)
			];
			for (const cambia of cambi) {
				const giro = giroCodex("consegna");
				cambia(giro);
				const p = codex.prepara(conImpronta(giro, prima));
				assert.equal(p.ripresa, false, String(cambia));
				nuovaSessione(p.args);
			}
		});

		test("una sessione senza impronta (nata con Claude o prima di questo) non si riprende", () => {
			const p = codex.prepara(
				giroCodex("consegna", { sessione: { id: "01a1-thread", resume: true } })
			);
			assert.equal(p.ripresa, false);
			nuovaSessione(p.args);
		});
	});

	test("senza modello niente -m; un prompt che comincia con «-» non diventa un'opzione", () => {
		const p = codex.prepara(giroCodex("analisi", { modello: "", prompt: "--help" }));
		assert.ok(!p.args.includes("-m"));
		assert.ok(!p.args.at(-1).startsWith("-"));
		assert.match(p.args.at(-1), /--help$/);
	});

	test("istruzioni con caratteri difficili arrivano intere", () => {
		const sistema = 'a\tb\\c"d\u007fe\u0001f é 😀 \ud800';
		const cfg = configDi(codex.prepara(giroCodex("analisi", { sistema })).args);
		assert.equal(cfg.developer_instructions, sistema.toWellFormed());
	});

	test("ricerca: spenta con disabled, accesa con live; la lettura web non apre nulla", () => {
		const giro = giroCodex();
		giro.recinto.webFetch = true;
		assert.equal(configDi(codex.prepara(giro).args).web_search, "disabled");
		giro.recinto.webSearch = true;
		assert.equal(configDi(codex.prepara(giro).args).web_search, "live");
	});

	test("plugin e copia dello sviluppatore non esistono per Codex: errore, non un recinto diverso", () => {
		const conPlugin = giroCodex();
		conPlugin.recinto.pluginDirs = ["/pl"];
		assert.throws(() => codex.prepara(conPlugin), /plugin/);
		const sviluppatore = giroCodex();
		sviluppatore.recinto.cloneDir = `${T1}/repo`;
		assert.throws(() => codex.prepara(sviluppatore), /sviluppo/i);
	});

	test("la casa Codex sta nella cartella dati", () => {
		assert.equal(codex.casaCodex("/x/dati"), "/x/dati/fornitori/codex");
	});
});

// Per Codex 0.170 una voce con [ ] * ? è un glob (verifica del 18/11, prove
// gratuite G-glob): un deny «a[1].txt» non chiude il file a[1].txt, e un deny
// glob chiude solo il percorso stesso, non quello che c'è sotto.
describe("profiloCodex: i caratteri dei glob nei percorsi", () => {
	const fsDi = giro => configDi(codex.prepara(giro).args)["permissions.ai-company.filesystem"];

	test("un file o una cartella negati con [ ] * ? si chiudono come percorsi letterali, e sotto", () => {
		const giro = giroCodex("consegna");
		giro.recinto.deniedFiles = [
			`${LETTURA}/a[1].txt`,
			`${LETTURA}/[slug]`,
			`${LETTURA}/st*r.txt`,
			`${LETTURA}/q?.txt`,
			`${LETTURA}/c]d.txt`
		];
		const fsCfg = fsDi(giro);
		for (const [voce, letterale] of [
			[`${LETTURA}/a[[]1[]].txt`, `${LETTURA}/a[1].txt`],
			[`${LETTURA}/[[]slug[]]`, `${LETTURA}/[slug]`],
			[`${LETTURA}/st[*]r.txt`, `${LETTURA}/st*r.txt`],
			[`${LETTURA}/q[?].txt`, `${LETTURA}/q?.txt`],
			[`${LETTURA}/c[]]d.txt`, `${LETTURA}/c]d.txt`]
		]) {
			assert.equal(fsCfg[voce], "deny", voce);
			assert.equal(fsCfg[`${voce}/**`], "deny", `${voce}/**`);
			// Mai la forma che Codex leggerebbe come glob.
			assert.equal(fsCfg[letterale], undefined, letterale);
		}
	});

	test("i percorsi senza quei caratteri restano quelli di sempre, senza /** in più", () => {
		const fsCfg = fsDi(giroCodex("consegna"));
		assert.equal(fsCfg[`${LETTURA}/bozza.txt`], "deny");
		assert.equal(fsCfg[`${LETTURA}/bozza.txt/**`], undefined);
		assert.equal(fsCfg[`${LETTURA}/**/.env*`], "deny");
	});

	test("la casa Codex con [ nel percorso resta chiusa, memories/ compresa", () => {
		const fsCfg = fsDi(giroCodex("analisi", { dataDir: "/dati[1]" }));
		for (const voce of ["/dati[[]1[]]/fornitori/codex", "/dati[[]1[]]/fornitori/codex/memories"]) {
			assert.equal(fsCfg[voce], "deny", voce);
			assert.equal(fsCfg[`${voce}/**`], "deny", `${voce}/**`);
		}
	});

	test("un percorso da aprire con [ ] * ?: Codex non lo sa aprire, il giro non parte con un errore chiaro", () => {
		const casi = [
			["cartella in lettura", g => (g.recinto.readDirs = [...g.recinto.readDirs, "/repo/br[a]ck"])],
			["cartella del task", g => (g.recinto.taskDir = "/dati/orgs/o/tasks/t[1]")],
			["credenziale", g => (g.recinto.credentialFiles = ["/casa/.config/x*.json"])],
			["lettura in più", g => (g.recinto.extraRead = ["/node?"])],
			["cartella in scrittura", g => (g.recinto.workDirs = ["/repo/scr]ttura"])]
		];
		for (const [cosa, cambia] of casi) {
			const giro = giroCodex("consegna");
			cambia(giro);
			assert.throws(
				() => codex.prepara(giro),
				/Codex non sa aprire un percorso con \[, \], \* o \? nel nome: /,
				cosa
			);
		}
	});
});

describe("codex.leggiEvento: gli eventi veri diventano voci del diario", () => {
	const diario = () => ({
		work: "/prova/casa/dati/orgs/o1/tasks/t1/work",
		readDirs: [],
		tools: new Map()
	});
	const eventi = nome =>
		fs
			.readFileSync(path.join(EVENTI, `${nome}.jsonl`), "utf8")
			.split("\n")
			.filter(Boolean)
			// Negli esempi la cartella di prova è «<PROVA>»: qui un percorso assoluto.
			.map(riga => JSON.parse(riga.replaceAll("<PROVA>", "/prova")));
	const leggi = nome => {
		const d = diario();
		return eventi(nome).map(evento => codex.leggiEvento(evento, d));
	};
	const voci = letture => letture.flatMap(l => l.voci);

	test("analisi semplice: il comando senza il suo testo, poi la fine", () => {
		const letture = leggi("analisi-semplice");
		expect(voci(letture)).toStrictEqual([
			{ kind: "tool", text: "Esegue un comando" },
			{ kind: "end", text: "Giro finito" }
		]);
		assert.equal(letture[0].sessionId, eventi("analisi-semplice")[0].thread_id);
		expect(letture.filter(l => l.fine)).toHaveLength(1);
		assert.equal(letture.at(-1).fine, true);
		for (const l of letture) assert.equal(l.costUsd ?? null, null);
		assert.ok(!JSON.stringify(voci(letture)).includes("task.md"));
	});

	test("comando negato dalla rete: permesso negato, il comando non si vede", () => {
		const v = voci(leggi("comando-negato"));
		expect(v).toStrictEqual([
			{ kind: "tool", text: "Esegue un comando" },
			{ kind: "tool", text: "Esegue un comando" },
			{ kind: "denied", text: "Permesso negato: un comando" },
			{ kind: "end", text: "Giro finito" }
		]);
		assert.ok(!JSON.stringify(v).includes("example"));
	});

	test("file scritti: appunti/ per work, il nome per il resto", () => {
		expect(voci(leggi("scrittura-file"))).toStrictEqual([
			{ kind: "tool", text: "Scrive appunti/patch-ok.txt" },
			{ kind: "tool", text: "Scrive patch-ok.md" },
			{ kind: "end", text: "Giro finito" }
		]);
	});

	test("strumento MCP", () => {
		expect(voci(leggi("strumento-mcp"))).toStrictEqual([
			{ kind: "tool", text: "Usa mcp__sito__pagina" },
			{ kind: "end", text: "Giro finito" }
		]);
	});

	test("ogni esempio vero si legge senza errori e finisce una volta sola", () => {
		for (const file of fs.readdirSync(EVENTI)) {
			const letture = leggi(file.replace(/\.jsonl$/, ""));
			expect(letture.filter(l => l.fine)).toHaveLength(1);
			assert.match(letture[0].sessionId, /^[0-9a-f-]{36}$/);
		}
	});

	test("un elemento visto solo a fine passo ha comunque la sua voce; un errore di MCP", () => {
		const d = diario();
		const fine = {
			type: "item.completed",
			item: {
				id: "item_9",
				type: "mcp_tool_call",
				server: "browser",
				tool: "apri",
				arguments: {},
				result: null,
				error: { message: "boom" },
				status: "failed"
			}
		};
		expect(codex.leggiEvento(fine, d).voci).toStrictEqual([
			{ kind: "tool", text: "Usa mcp__browser__apri" },
			{ kind: "error", text: "Errore in mcp__browser__apri" }
		]);
	});

	test("un comando fallito senza diniego è un errore; turn.failed ed error chiudono con errore", () => {
		const d = diario();
		const comando = (status, extra) => ({
			type: "item.completed",
			item: {
				id: "c1",
				type: "command_execution",
				command: "/bin/zsh -lc 'cat segreto'",
				aggregated_output: "segreto",
				exit_code: 1,
				status,
				...extra
			}
		});
		expect(codex.leggiEvento(comando("failed"), d).voci).toStrictEqual([
			{ kind: "tool", text: "Esegue un comando" },
			{ kind: "error", text: "Errore in un comando" }
		]);
		const negato = comando("failed", { aggregated_output: "cat: x: Operation not permitted" });
		assert.equal(codex.leggiEvento(negato, d).voci.at(-1).kind, "denied");
		const errore = codex.leggiEvento({ type: "error", message: "limite raggiunto" }, d);
		expect(errore.voci).toStrictEqual([{ kind: "error", text: "limite raggiunto" }]);
		// Se è l'ultimo, dice com'è finito il giro (un turn.failed dopo lo sostituisce).
		assert.equal(errore.fine, true);
		const fallito = codex.leggiEvento(
			{ type: "turn.failed", error: { message: "limite raggiunto" } },
			d
		);
		expect(fallito.voci).toStrictEqual([{ kind: "end", text: "Giro finito con errore" }]);
		assert.equal(fallito.fine, true);
	});

	test("senza diario non cade", () => {
		expect(codex.leggiEvento({ type: "turn.completed" }, undefined).voci).toHaveLength(1);
		expect(codex.leggiEvento(null, undefined).voci).toStrictEqual([]);
	});
});

describe("codex.esito", () => {
	const finito = { type: "turn.completed", usage: { input_tokens: 1 } };

	test("turno completato e codice 0: riuscito, costo null", () => {
		expect(codex.esito({ codice: 0, ultimo: finito, voci: [] })).toStrictEqual({
			ok: true,
			error: null,
			costUsd: null,
			sessionId: null
		});
	});

	test("turno fallito: il suo messaggio", () => {
		const ultimo = { type: "turn.failed", error: { message: "limite raggiunto" } };
		expect(codex.esito({ codice: 1, ultimo, voci: [], stderr: "rumore" })).toMatchObject({
			ok: false,
			error: "limite raggiunto",
			costUsd: null
		});
	});

	test("senza turno chiuso: l'evento error, poi stderr, poi i testi fissi", () => {
		// Gli errori degli strumenti non sono il motivo del giro fallito.
		const voci = [{ kind: "error", text: "Errore in un comando" }];
		const ultimo = { type: "error", message: "modello rifiutato" };
		assert.equal(codex.esito({ codice: 1, ultimo, voci }).error, "modello rifiutato");
		assert.equal(
			codex.esito({ codice: 1, ultimo: null, voci }).error,
			"Codex è uscito con codice 1"
		);
		assert.equal(
			codex.esito({ codice: 1, ultimo: null, voci: [], stderr: "errore finto\n" }).error,
			"errore finto"
		);
		assert.equal(
			codex.esito({ codice: 0, ultimo: null, voci: [] }).error,
			"Codex non ha restituito un risultato"
		);
		assert.equal(
			codex.esito({ codice: 2, ultimo: null, voci: [] }).error,
			"Codex è uscito con codice 2"
		);
		// Codice diverso da 0 anche con il turno completato: non riuscito.
		assert.equal(codex.esito({ codice: 1, ultimo: finito, voci: [] }).ok, false);
	});
});

describe("codex.recintoCodex: l'esito della verifica", () => {
	const scrivi = (dati, contenuto) => {
		const file = path.join(dati, "fornitori", "codex-recinto.json");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			typeof contenuto === "string" ? contenuto : JSON.stringify(contenuto)
		);
	};
	const passata = {
		versione: "0.170.0",
		data: "2026-11-18T10:00:00.000Z",
		esito: "passata",
		note: "",
		permessiNonApplicati: ["ricerca", "letturaWeb"]
	};

	test("passata per la versione installata: ok, con i permessi non applicati", () => {
		const dati = tmp("ai-company-dati-");
		scrivi(dati, passata);
		expect(codex.recintoCodex(dati, "0.170.0")).toMatchObject({
			ok: true,
			permessiNonApplicati: ["ricerca", "letturaWeb"]
		});
	});

	test("versione diversa, non passata, mancante, rotta, versione ignota: non ok", () => {
		const dati = tmp("ai-company-dati-");
		const no = versione => {
			const r = codex.recintoCodex(dati, versione);
			assert.equal(r.ok, false);
			assert.equal(typeof r.motivo, "string");
			assert.ok(r.motivo.length > 0);
			return r;
		};
		assert.match(no("0.170.0").motivo, /nessuna verifica/i);
		scrivi(dati, passata);
		assert.match(no("0.171.0").motivo, /0\.170\.0.*0\.171\.0/);
		no(null);
		scrivi(dati, { ...passata, esito: "non passata" });
		assert.match(no("0.170.0").motivo, /non passata/i);
		scrivi(dati, { ...passata, esito: "incompleta" });
		no("0.170.0");
		scrivi(dati, "{ rotto");
		no("0.170.0");
	});

	test("«passata» senza un elenco valido dei permessi non applicati: non verificato", () => {
		const dati = tmp("ai-company-dati-");
		for (const elenco of [undefined, null, "ricerca", [1], ["ricerca", {}]]) {
			scrivi(dati, { ...passata, permessiNonApplicati: elenco });
			const r = codex.recintoCodex(dati, "0.170.0");
			assert.equal(r.ok, false, JSON.stringify(elenco));
			assert.match(r.motivo, /permessi non applicati/);
			// Per chi lo mostra: quelli della verifica del 18/11.
			expect(r.permessiNonApplicati).toStrictEqual(["ricerca", "letturaWeb"]);
		}
		scrivi(dati, { ...passata, permessiNonApplicati: ["domini"] });
		expect(codex.recintoCodex(dati, "0.170.0")).toMatchObject({
			ok: true,
			permessiNonApplicati: ["domini"]
		});
		scrivi(dati, { ...passata, permessiNonApplicati: [] });
		assert.equal(codex.recintoCodex(dati, "0.170.0").ok, true);
	});

	test("pronto: la casa Codex c'è ed è solo del proprietario, anche se c'era già", async () => {
		const dati = tmp("ai-company-dati-");
		scrivi(dati, passata);
		const casa = codex.casaCodex(dati);
		fs.mkdirSync(casa, { recursive: true, mode: 0o755 });
		fs.chmodSync(casa, 0o755);
		const bin = codexFinto(tmp("ai-company-pronto-"));
		expect(await codex.pronto({ bin, dataDir: dati })).toMatchObject({
			ok: true,
			permessiNonApplicati: ["ricerca", "letturaWeb"]
		});
		assert.equal(fs.statSync(casa).mode & 0o777, 0o700);
		const nuova = tmp("ai-company-dati-");
		scrivi(nuova, passata);
		assert.equal((await codex.pronto({ bin, dataDir: nuova })).ok, true);
		assert.equal(fs.statSync(codex.casaCodex(nuova)).mode & 0o777, 0o700);
	});

	test("il messaggio del runner", () => {
		assert.equal(
			codex.RECINTO_NON_VERIFICATO,
			"Il recinto di Codex non è verificato per questa versione: rifai la verifica in Impostazioni → AI collegate"
		);
	});
});

describe("codex.spegniNonApplicati", () => {
	test("i permessi che il recinto di Codex non applica si spengono", () => {
		const permessi = {
			ricerca: true,
			letturaWeb: true,
			domini: ["a.it"],
			browser: { attivo: true, siti: ["b.it"] },
			cartelle: [{ percorso: "website", permesso: "scrittura", ramo: "", applica: ["x"] }],
			sitiLocali: [8080],
			credenziali: ["/c.json"]
		};
		expect(codex.spegniNonApplicati(permessi, ["ricerca", "letturaWeb"])).toStrictEqual({
			...permessi,
			ricerca: false,
			letturaWeb: false
		});
		expect(
			codex.spegniNonApplicati(permessi, [
				"domini",
				"credenziali",
				"browser",
				"sitiLocali",
				"applica"
			])
		).toStrictEqual({
			...permessi,
			domini: [],
			credenziali: [],
			browser: { attivo: false, siti: [] },
			sitiLocali: [],
			cartelle: [{ percorso: "website", permesso: "scrittura", ramo: "", applica: [] }]
		});
		// L'originale non cambia.
		assert.equal(permessi.ricerca, true);
	});
});

describe("codex.trova, controlla, modelli", () => {
	test("CODEX_BIN vince; poi i percorsi noti in ordine; poi il PATH; null", () => {
		const scelto = codexFinto(tmp("ai-company-scelto-"));
		assert.equal(codex.trova({ CODEX_BIN: scelto, PATH: "/usr/bin" }), scelto);
		// Un CODEX_BIN che non c'è non diventa un altro Codex.
		assert.equal(codex.trova({ CODEX_BIN: "/non/esiste/codex", PATH: "/usr/bin" }), null);
		const a = codexFinto(tmp("ai-company-noti-"));
		const b = codexFinto(tmp("ai-company-noti-"));
		const vuota = tmp("ai-company-vuota-");
		assert.equal(codex.trova({ PATH: vuota }, { noti: ["/non/c/e", a, b] }), a);
		const nelPath = codexFinto(tmp("ai-company-path-"));
		assert.equal(
			codex.trova({ PATH: `${vuota}:${path.dirname(nelPath)}` }, { noti: ["/non/c/e"] }),
			nelPath
		);
		assert.equal(codex.trova({ PATH: vuota }, { noti: [] }), null);
	});

	test("i percorsi noti: Homebrew prima, l'app per ultima", () => {
		expect(codex.NOTI).toStrictEqual([
			"/opt/homebrew/bin/codex",
			"/usr/local/bin/codex",
			"/Applications/Codex.app/Contents/Resources/codex"
		]);
	});

	test("versione, controllo con e senza accesso, nella casa Codex di ai-company", async () => {
		const dati = tmp("ai-company-dati-");
		const bin = codexFinto(tmp("ai-company-ctl-"));
		assert.equal(await codex.versione(bin), "0.170.0");
		expect(await codex.controlla(bin, { dataDir: dati })).toMatchObject({
			installato: true,
			versione: "0.170.0",
			accesso: true
		});
		const senza = codexFinto(tmp("ai-company-ctl-"), { FAKE_CODEX_ACCESSO: "no" });
		const r = await codex.controlla(senza, { dataDir: dati });
		expect(r).toMatchObject({ installato: true, accesso: false });
		// Il comando con il programma trovato, non «codex» del PATH.
		assert.equal(
			r.dettaglio,
			`Codex non ha l'accesso: apri Terminale e lancia CODEX_HOME='${path.join(dati, "fornitori", "codex")}' '${senza}' login`
		);
		expect(await codex.controlla("/non/esiste/codex", { dataDir: dati })).toMatchObject({
			installato: false,
			versione: null,
			accesso: null
		});
		expect(await codex.controlla(null, { dataDir: dati })).toMatchObject({ installato: false });
		assert.equal(await codex.versione("/non/esiste/codex"), null);
	});

	test("il comando dell'accesso: valori fra apici, che la shell passa tali e quali", () => {
		assert.equal(codex.perShell("a'b c"), "'a'\\''b c'");
		// Un «codex» in una cartella con spazi, apici e $: scrive quello che riceve.
		const strana = path.join(tmp("ai-company-login-"), "Codex App $HOME `x` l'altra");
		fs.mkdirSync(strana);
		const bin = path.join(strana, "codex");
		fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s|%s" "$CODEX_HOME" "$1"\n', { mode: 0o755 });
		const dataDir = path.join(strana, "Application Support");
		const comando = codex.comandoLogin(bin, dataDir);
		assert.match(comando, /^CODEX_HOME='.*' '.*' login$/);
		for (const shell of ["/bin/zsh", "/bin/sh"]) {
			const letto = execFileSync(shell, ["-c", comando], { encoding: "utf8" });
			assert.equal(letto, `${path.join(dataDir, "fornitori", "codex")}|login`);
		}
	});

	test("i modelli da app-server (model/list), senza i nascosti; se non si leggono, nessuno", async () => {
		const dati = tmp("ai-company-dati-");
		const bin = codexFinto(tmp("ai-company-mod-"));
		expect(await codex.modelli(bin, { dataDir: dati })).toStrictEqual([
			{ id: "gpt-6.2-sol", nome: "GPT-6.2-Sol" },
			{ id: "gpt-6-luna", nome: "GPT-6-Luna" }
		]);
		// Per la verifica del recinto anche quale è il predefinito dell'account.
		expect(await codex.modelli(bin, { dataDir: dati, predefinito: true })).toStrictEqual([
			{ id: "gpt-6.2-sol", nome: "GPT-6.2-Sol", predefinito: true },
			{ id: "gpt-6-luna", nome: "GPT-6-Luna", predefinito: false }
		]);
		const rotto = codexFinto(tmp("ai-company-mod-"), { FAKE_CODEX_MODELLI: "rotto" });
		expect(await codex.modelli(rotto, { dataDir: dati })).toStrictEqual([]);
		expect(await codex.modelli("/non/esiste/codex", { dataDir: dati })).toStrictEqual([]);
	});
});

describe("runProcesso con l'adattatore Codex e il programma finto", () => {
	const { runProcesso } = require("../../lib/runner");

	test("eventi in voci, sessione dal thread, costo null", async () => {
		const cwd = tmp("ai-company-giro-");
		const voci = [];
		const r = await runProcesso({
			adattatore: codex,
			bin: CODEX_FINTO,
			args: ["exec", "--json", "Analizza [eventi:scrittura-file]"],
			cwd,
			env: { PATH: process.env.PATH, CODEX_HOME: tmp("ai-company-casa-") },
			logPath: path.join(cwd, "run.jsonl"),
			onEvent: (evento, lettura) => voci.push(...lettura.voci)
		});
		assert.equal(r.ok, true, r.error);
		assert.equal(r.costUsd, null);
		assert.match(r.sessionId, /^[0-9a-f-]{36}$/);
		assert.equal(voci.at(-1).kind, "end");
		assert.match(fs.readFileSync(path.join(cwd, "run.jsonl"), "utf8"), /thread\.started/);
	});

	test("turno fallito: il messaggio del turno", async () => {
		const cwd = tmp("ai-company-giro-");
		const r = await runProcesso({
			adattatore: codex,
			bin: CODEX_FINTO,
			args: ["exec", "--json", "[finto:fallisce]"],
			cwd,
			env: { PATH: process.env.PATH, CODEX_HOME: tmp("ai-company-casa-") },
			logPath: path.join(cwd, "run.jsonl")
		});
		expect(r).toMatchObject({ ok: false, error: "limite finto raggiunto", costUsd: null });
	});
});

describe("codex: le immagini generate passano in deliverables/documenti/", () => {
	const PNG = Buffer.from("png finto");
	const prepara = () => {
		const dati = tmp("ai-company-dati-");
		const thread = "01a1-thread";
		const cartella = path.join(codex.casaCodex(dati), "generated_images", thread);
		fs.mkdirSync(cartella, { recursive: true });
		const deliverables = path.join(tmp("ai-company-task-"), "deliverables");
		fs.mkdirSync(deliverables);
		return { dati, thread, cartella, deliverables };
	};

	test("solo quelle nuove di questo giro, mai sopra un file che c'è già", () => {
		const { dati, thread, cartella, deliverables } = prepara();
		fs.writeFileSync(path.join(cartella, "vecchia.png"), PNG);
		const prima = codex.immaginiPrima({
			dataDir: dati,
			sessione: { id: thread, resume: true }
		});
		fs.writeFileSync(path.join(cartella, "nuova.png"), PNG);
		fs.writeFileSync(path.join(cartella, "doppia.png"), PNG);
		fs.mkdirSync(path.join(deliverables, "documenti"));
		fs.writeFileSync(path.join(deliverables, "documenti", "doppia.png"), "dell'agente");
		const r = codex.conservaImmagini({ dataDir: dati, sessionId: thread, prima, deliverables });
		expect(fs.readdirSync(path.join(deliverables, "documenti")).sort()).toStrictEqual([
			"doppia.png",
			"nuova.png"
		]);
		assert.equal(
			fs.readFileSync(path.join(deliverables, "documenti", "doppia.png"), "utf8"),
			"dell'agente"
		);
		assert.equal(r.copiate, 1);
		assert.equal(r.avvisi.length, 1);
		assert.match(r.avvisi[0], /doppia\.png/);
	});

	test("una sessione nuova non ha immagini di prima; senza immagini nessuna cartella", () => {
		const { dati, deliverables } = prepara();
		const prima = codex.immaginiPrima({ dataDir: dati, sessione: { id: "x", resume: false } });
		expect([...prima]).toStrictEqual([]);
		const r = codex.conservaImmagini({
			dataDir: dati,
			sessionId: "altro",
			prima,
			deliverables
		});
		expect(r).toStrictEqual({ copiate: 0, avvisi: [] });
		assert.ok(!fs.existsSync(path.join(deliverables, "documenti")));
	});

	test("documenti/ sostituita da un collegamento: niente copia fuori", () => {
		const { dati, thread, cartella, deliverables } = prepara();
		fs.writeFileSync(path.join(cartella, "nuova.png"), PNG);
		const fuori = tmp("ai-company-fuori-");
		fs.symlinkSync(fuori, path.join(deliverables, "documenti"));
		const r = codex.conservaImmagini({
			dataDir: dati,
			sessionId: thread,
			prima: new Set(),
			deliverables
		});
		assert.equal(r.copiate, 0);
		assert.equal(r.avvisi.length, 1);
		expect(fs.readdirSync(fuori)).toStrictEqual([]);
	});

	test("solo file veri con nomi validi: niente collegamenti né cartelle", () => {
		const { dati, thread, cartella, deliverables } = prepara();
		fs.symlinkSync("/etc/hosts", path.join(cartella, "link.png"));
		fs.mkdirSync(path.join(cartella, "sotto"));
		fs.writeFileSync(path.join(cartella, "buona.png"), PNG);
		const r = codex.conservaImmagini({
			dataDir: dati,
			sessionId: thread,
			prima: new Set(),
			deliverables
		});
		assert.equal(r.copiate, 1);
		expect(fs.readdirSync(path.join(deliverables, "documenti"))).toStrictEqual(["buona.png"]);
	});

	test("un id di sessione storto non apre altre cartelle", () => {
		const { dati, deliverables } = prepara();
		const r = codex.conservaImmagini({
			dataDir: dati,
			sessionId: "../../..",
			prima: new Set(),
			deliverables
		});
		expect(r).toStrictEqual({ copiate: 0, avvisi: [] });
	});
});
