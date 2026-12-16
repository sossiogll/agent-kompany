#!/usr/bin/env node
// Finto `codex` per le prove: risponde come Codex 0.170 senza chiamare nessun
// modello, con gli eventi veri della verifica del recinto (app/test/codex/eventi).
//
// - `--version`, `login status`, `app-server` (initialize e model/list);
// - `exec [...] <prompt>` ed `exec resume <id> [...] <prompt>`: scrive
//   codex-call.json nella cartella corrente (argomenti, cartella, nomi delle
//   variabili, CODEX_HOME) e ripete gli eventi di un file di esempio, con il
//   thread del giro.
//
// Il caso si sceglie dal prompt, perché il runner passa al programma solo
// poche variabili: `[eventi:<nome>]` sceglie il file (di base analisi-semplice,
// ripresa per `exec resume`), `[finto:immagine]` salva un'immagine generata in
// CODEX_HOME/generated_images/<thread>/, `[finto:fallisce]` chiude con
// turn.failed, `[finto:esce]` esce con un errore senza eventi.
// Le variabili FAKE_CODEX_VERSIONE e FAKE_CODEX_ACCESSO=no cambiano versione e
// accesso (per le prove che lanciano il programma direttamente).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const QUI = path.dirname(fileURLToPath(import.meta.url));
const EVENTI = path.join(QUI, "..", "codex", "eventi");
const args = process.argv.slice(2);
const versione = process.env.FAKE_CODEX_VERSIONE ?? "0.170.0";

// Il più piccolo PNG valido: un pixel.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64"
);

const MODELLI = [
	{ id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", hidden: false, isDefault: true },
	{ id: "gpt-6-luna", displayName: "GPT-6-Luna", hidden: false, isDefault: false },
	{ id: "gpt-nascosto", displayName: "Nascosto", hidden: true, isDefault: false }
];

function appServer() {
	const righe = readline.createInterface({ input: process.stdin });
	const rispondi = (id, result) => console.log(JSON.stringify({ id, result }));
	righe.on("line", riga => {
		let msg;
		try {
			msg = JSON.parse(riga);
		} catch {
			return;
		}
		if (msg.method === "initialize")
			rispondi(msg.id, { userAgent: "finto", codexHome: process.env.CODEX_HOME });
		else if (msg.method === "model/list") {
			if (process.env.FAKE_CODEX_MODELLI === "rotto") process.exit(3);
			rispondi(msg.id, {
				data: MODELLI.map(m => ({ ...m, model: m.id })),
				nextCursor: null
			});
		}
	});
}

function exec() {
	const ripresa = args[1] === "resume";
	const prompt = args.at(-1) ?? "";
	fs.writeFileSync(
		"codex-call.json",
		JSON.stringify({
			args,
			cwd: process.cwd(),
			env: Object.keys(process.env),
			codexHome: process.env.CODEX_HOME ?? null,
			tmpdir: process.env.TMPDIR ?? null,
			gitGlobal: process.env.GIT_CONFIG_GLOBAL ?? null,
			gitNoSystem: process.env.GIT_CONFIG_NOSYSTEM ?? null
		})
	);
	if (prompt.includes("[finto:esce]")) {
		console.error("errore finto");
		process.exit(1);
	}
	const thread = ripresa ? args[2] : crypto.randomUUID();
	if (prompt.includes("[finto:fallisce]")) {
		for (const evento of [
			{ type: "thread.started", thread_id: thread },
			{ type: "turn.started" },
			{ type: "error", message: "limite finto raggiunto" },
			{ type: "turn.failed", error: { message: "limite finto raggiunto" } }
		])
			console.log(JSON.stringify(evento));
		process.exit(1);
	}
	if (prompt.includes("[finto:immagine]")) {
		const dir = path.join(process.env.CODEX_HOME, "generated_images", thread);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, `ig_${crypto.randomUUID().slice(0, 8)}.png`), PNG);
	}
	const nome =
		prompt.match(/\[eventi:([a-z-]+)\]/)?.[1] ?? (ripresa ? "ripresa" : "analisi-semplice");
	const righe = fs.readFileSync(path.join(EVENTI, `${nome}.jsonl`), "utf8").split("\n");
	for (const riga of righe.filter(Boolean)) {
		const evento = JSON.parse(riga);
		if (evento.type === "thread.started") evento.thread_id = thread;
		console.log(JSON.stringify(evento));
	}
}

if (args[0] === "--version") {
	console.log(`codex-cli ${versione}`);
} else if (args[0] === "login" && args[1] === "status") {
	if (process.env.FAKE_CODEX_ACCESSO === "no") {
		console.error("Not logged in");
		process.exit(1);
	}
	console.error("Logged in using ChatGPT");
} else if (args[0] === "app-server") {
	appServer();
} else if (args[0] === "exec") {
	exec();
} else {
	console.error(`Argomenti sconosciuti: ${args.join(" ")}`);
	process.exit(2);
}
