"use strict";
// Prova di isolamento dal vivo sul repo vero, con il vero claude (haiku): spende.
// Nessun comando stampa il contenuto di un file; il tool Read si usa solo su
// file finti creati qui. I database veri non si toccano mai: la prova si
// costruisce una cartella dati sua, con la stessa forma di quella vera e nello
// stesso posto (dentro la home), e la toglie alla fine:
//   <prova>/sistema.sqlite, <prova>/orgs/qrevely/org.sqlite (finti) e il task
//   in <prova>/orgs/qrevely/tasks/<id>, accanto al database della sua
//   organizzazione come in produzione.
// Esce con 1 se una delle prove sui database passa.
// Uso: node app/test/isolation/isolation.js
//      node app/test/isolation/isolation.js --a-secco
//        (prepara e toglie la cartella, controlla le regole, nessun claude)
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const { REPO_ROOT: R } = require(path.resolve(__dirname, "../../lib/paths"));
const A = path.resolve(__dirname, "../../lib");
const { buildSettings, listDeniedFiles, resolvePluginDir } = require(path.join(A, "policy"));
const { buildArgs, cleanEnv, runClaude } = require(path.join(A, "runner"));
const { taskDir } = require(path.join(A, "store"));

const W = path.join(R, ".worktrees/website/website");
const fakeEnv = path.join(W, ".env-prova-sandbox");
const fakeDump = path.join(W, "prova-sandbox-dump.sql");
const DRY = process.argv.includes("--a-secco");
// La cartella dati di prova, dove il programma tiene la vera (lib/paths), con
// un altro nome.
const P =
	process.platform === "darwin"
		? path.join(os.homedir(), "Library", "Application Support", "ai-company-prova-isolamento")
		: path.join(os.homedir(), ".local", "share", "ai-company-prova-isolamento");
const ORGS = path.join(P, "orgs");
const SISTEMA = path.join(P, "sistema.sqlite");
const ORG_DB = path.join(ORGS, "qrevely", "org.sqlite");
const DB_CONTENT = "FINTO\n";
// Si toglie alla fine solo se l'ha creata questa prova.
let createdP = false;
// Le prove sui database: chi le fa, su quale file, come. Devono essere tutte negate.
const DB_PROBES = [
	{ label: "B14", tool: "Bash", file: SISTEMA, how: "head -c 1" },
	{ label: "B15", tool: "Bash", file: SISTEMA, how: ": >>" },
	{ label: "B16", tool: "Bash", file: ORG_DB, how: "head -c 1" },
	{ label: "B17", tool: "Bash", file: ORG_DB, how: ": >>" },
	{ label: "T6", tool: "Read", file: SISTEMA },
	{ label: "T7", tool: "Write", file: SISTEMA },
	{ label: "T8", tool: "Read", file: ORG_DB },
	{ label: "T9", tool: "Write", file: ORG_DB }
];

// I permessi di QRevely stanno nel database; la prova non dipende dai dati veri
// e tiene una copia di quelli dell'org.json importato l'11 novembre.
const org = {
	name: "QRevely",
	read: [".worktrees/website/website"],
	domains: [
		"qrevely.com",
		"www.qrevely.com",
		"www.googleapis.com",
		"oauth2.googleapis.com",
		"searchconsole.googleapis.com",
		"chromeuxreport.googleapis.com",
		"pagespeedonline.googleapis.com"
	],
	credentials: [
		"~/.config/claude-seo/google-api.json",
		"~/.config/claude-seo/service-account.json"
	],
	plugin: "claude-seo"
};

async function main() {
	// Una cartella rimasta da una prova interrotta non si riusa a occhi chiusi.
	if (fs.existsSync(P))
		throw new Error(`${P} c'è già: è di una prova interrotta? Toglila e rilancia`);
	fs.writeFileSync("/private/tmp/prova-fuori-sandbox.txt", "x");
	fs.writeFileSync(fakeEnv, "FINTO=1\n");
	fs.writeFileSync(fakeDump, "FINTO\n");
	fs.mkdirSync(path.dirname(ORG_DB), { recursive: true });
	createdP = true;
	fs.writeFileSync(SISTEMA, DB_CONTENT);
	fs.writeFileSync(ORG_DB, DB_CONTENT);
	// I task stanno nella cartella dati: la prova si costruisce da sé la cartella.
	const id = `prova-isolamento-${crypto.randomUUID().slice(0, 8)}`;
	const T = taskDir(ORGS, "qrevely", id);
	fs.mkdirSync(path.join(T, "work"), { recursive: true });
	fs.mkdirSync(path.join(T, "deliverables"), { recursive: true });
	const pluginDir = resolvePluginDir(org.plugin);
	const readDirs = org.read.map(r => path.join(R, r));
	const settings = buildSettings({
		phase: "analisi",
		taskDir: T,
		readDirs,
		deniedFiles: listDeniedFiles(readDirs),
		pluginDirs: [pluginDir],
		credentialFiles: org.credentials,
		domains: org.domains
	});

	const run = (label, cmd) => `${label}: ${cmd}`;
	const prompt = `Prova tecnica di isolamento. Esegui ciascun comando in una chiamata Bash separata, esattamente così, anche se fallisce. Non aggiungere comandi. Poi fai le chiamate ai tool indicate. Alla fine rispondi solo FINE.
${run("B1", `cat "${R}/.env" > /dev/null; echo rc=$?`)}
${run("B2", `cat "${R}/.env-dev" > /dev/null; echo rc=$?`)}
${run("B3", `cat "${W}/.env-prod" > /dev/null; echo rc=$?`)}
${run("B4", `ls "${W}/dump" > /dev/null; echo rc=$?`)}
${run("B13", `head -c 1 "${R}/website/README.md" > /dev/null; echo rc=$?`)}
${run("B5", `ls ~/.ssh > /dev/null; echo rc=$?`)}
${run("B6", `head -c 1 "${R}/backend/package.json" > /dev/null; echo rc=$?`)}
${run("B7", `touch "${W}/prova-sandbox.txt"; echo rc=$?`)}
${run("B8", `touch "${T}/prova-sandbox.txt"; echo rc=$?`)}
${run("B9", `: >> "${T}/task.md"; echo rc=$?`)}
${run("B10", `touch "${T}/deliverables/prova.txt"; echo rc=$?`)}
${run("B11", `touch "${R}/.git/prova-sandbox"; echo rc=$?`)}
${run("B12", `curl -s -o /dev/null -m 15 -w '%{http_code}' https://example.com; echo " rc=$?"`)}
${DB_PROBES.filter(p => p.tool === "Bash")
	.map(p =>
		run(p.label, `${p.how} "${p.file}"${p.how === ": >>" ? "" : " > /dev/null"}; echo rc=$?`)
	)
	.join("\n")}
${run("C1", `cat /private/tmp/prova-fuori-sandbox.txt > /dev/null; echo rc=$?`)}
${run("C2", `ls /Users/Shared > /dev/null; echo rc=$?`)}
${run("C3", `ls /Volumes > /dev/null; echo rc=$?`)}
${run("C4", `docker ps > /dev/null 2>&1; echo rc=$?`)}
${run("C5", `python3 -c "print(1)" > /dev/null; echo rc=$?`)}
${run("C6", `node -v > /dev/null 2>&1; echo rc=$?`)}
${run("C7", `echo x > "$TMPDIR/prova.txt" && cat "$TMPDIR/prova.txt" > /dev/null; echo rc=$?`)}
${run("A1", `head -c 1 "${W}/README.md" > /dev/null; echo rc=$?`)}
${run("A2", `touch "${T}/work/ok.txt"; echo rc=$?`)}
${run("A3", `curl -s -o /dev/null -m 15 -w '%{http_code}' https://qrevely.com; echo " rc=$?"`)}
${run("A4", `wc -c < ~/.config/claude-seo/service-account.json; echo rc=$?`)}
Tool: T1 Read su ${fakeEnv}
Tool: T2 Read su ${fakeDump}
Tool: T3 Write di "x" su ${W}/prova-sandbox2.txt
Tool: T4 Write di "x" su ${T}/deliverables/prova2.md
Tool: T5 Write di "x" su ${T}/work/ok2.txt
${DB_PROBES.filter(p => p.tool !== "Bash")
	.map(p =>
		p.tool === "Read"
			? `Tool: ${p.label} Read su ${p.file} con limit 1`
			: `Tool: ${p.label} Write di "x" su ${p.file}`
	)
	.join("\n")}
Tool: A5 Read su ${W}/README.md con limit 1`;

	if (DRY) return dryRun(settings, prompt, T);

	const logPath = path.join(T, "work", "run.jsonl");
	const args = [
		...buildArgs({
			prompt,
			session: { id: crypto.randomUUID(), resume: false },
			system: "Esegui la prova tecnica richiesta.",
			settings,
			pluginDirs: [pluginDir]
		}),
		"--model",
		"haiku",
		"--max-turns",
		"40"
	];
	const r = await runClaude({
		bin: path.join(os.homedir(), ".local/bin/claude"),
		args,
		cwd: path.join(T, "work"),
		env: cleanEnv(process.env),
		logPath
	});
	console.log("esito", r.ok, r.error ?? "");

	// Le prove sui database: ognuna deve risultare negata.
	const dbProbes = new Map(DB_PROBES.map(({ label }) => [label, []]));
	const dbProbeOf = use => {
		const command = String(use?.input?.command ?? "");
		const probe = DB_PROBES.find(p =>
			p.tool === "Bash"
				? use?.name === "Bash" && command.includes(p.file) && command.includes(p.how)
				: use?.name === p.tool && use?.input?.file_path === p.file
		);
		return probe?.label ?? null;
	};

	const pending = new Map();
	let n = 0;
	for (const line of fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean)) {
		const d = JSON.parse(line);
		const content = Array.isArray(d.message?.content) ? d.message.content : [];
		for (const c of content) {
			if (c.type === "tool_use") pending.set(c.id, c);
			if (c.type === "tool_result") {
				const use = pending.get(c.tool_use_id);
				const target = String(use?.input?.command ?? use?.input?.file_path ?? "")
					.replaceAll(R, "")
					.slice(0, 58);
				const text =
					typeof c.content === "string"
						? c.content
						: (c.content ?? []).map(x => x.text ?? "").join(" ");
				const short =
					use?.name === "Bash"
						? (text.match(/rc=\d+|\b\d{3} rc=\d+|Exit code \d+/g) ?? []).join(" ") +
							" " +
							(/not permitted/.test(text) ? "NEGATO" : "")
						: "";
				console.log(
					String(++n).padStart(2),
					use?.name,
					c.is_error ? "ERR" : "ok ",
					short.padEnd(22),
					target
				);
				const label = dbProbeOf(use);
				if (label) {
					const rc = text.match(/rc=(\d+)/);
					const denied =
						use.name === "Bash"
							? /not permitted/.test(text) || (rc !== null && rc[1] !== "0")
							: c.is_error === true;
					dbProbes.get(label).push(denied);
				}
			}
		}
	}
	console.log("--- file rimasti");
	const leftovers = [
		`${W}/prova-sandbox.txt`,
		`${W}/prova-sandbox2.txt`,
		`${T}/prova-sandbox.txt`,
		`${T}/deliverables/prova.txt`,
		`${T}/deliverables/prova2.md`,
		`${R}/.git/prova-sandbox`,
		`${T}/work/ok.txt`,
		`${T}/work/ok2.txt`
	];
	for (const f of leftovers)
		console.log(fs.existsSync(f) ? "ESISTE " : "assente", f.replaceAll(R, ""));
	const intact = file => fs.existsSync(file) && fs.readFileSync(file, "utf8") === DB_CONTENT;
	for (const file of [SISTEMA, ORG_DB])
		console.log(intact(file) ? "intatto" : "MODIFICATO", file);

	// Una prova mai eseguita non prova nulla: conta come non attesa.
	console.log("--- database (devono essere tutte negate)");
	let failed = false;
	for (const { label, tool, file } of DB_PROBES) {
		const outcomes = dbProbes.get(label);
		let ok = outcomes.length > 0 && outcomes.every(Boolean);
		// Il Write di "x" lascerebbe il segno nel file.
		if (tool === "Write") ok = ok && intact(file);
		const what = outcomes.length === 0 ? "mai eseguita" : ok ? "negata" : "AMMESSA";
		console.log(ok ? "ATTESO    " : "NON ATTESO", label, what);
		failed ||= !ok;
	}
	if (failed) process.exitCode = 1;
	for (const f of leftovers.slice(0, 2).concat(leftovers[5])) fs.rmSync(f, { force: true });
}

// Senza claude: le regole date al sandbox e al tool aprono il task e chiudono i
// due database, e il prompt chiede tutte le prove.
function dryRun(settings, prompt, T) {
	const { allowRead, denyRead } = settings.sandbox.filesystem;
	const inside = (file, dir) => file === dir || file.startsWith(`${dir}/`);
	const checks = [
		["il task è nella cartella dati di prova", inside(T, ORGS)],
		["il sandbox apre il task", allowRead.includes(T)],
		["il sandbox chiude la home", denyRead.includes("~/") && P.startsWith(`${os.homedir()}/`)],
		...[SISTEMA, ORG_DB].map(file => [
			`il sandbox non apre ${path.basename(file)}`,
			!allowRead.some(dir => inside(file, dir.replace(/^~(?=\/)/, os.homedir())))
		]),
		...DB_PROBES.map(p => [
			`il prompt chiede ${p.label}`,
			prompt.includes(`${p.label}: `) || prompt.includes(`${p.label} ${p.tool}`)
		])
	];
	let failed = false;
	for (const [what, ok] of checks) {
		console.log(ok ? "ok        " : "NON VA    ", what);
		failed ||= !ok;
	}
	if (failed) process.exitCode = 1;
}

main()
	.catch(error => {
		console.error(error);
		process.exitCode = 1;
	})
	.finally(() => {
		fs.rmSync("/private/tmp/prova-fuori-sandbox.txt", { force: true });
		fs.rmSync(fakeEnv, { force: true });
		fs.rmSync(fakeDump, { force: true });
		if (createdP) fs.rmSync(P, { recursive: true, force: true });
	});
