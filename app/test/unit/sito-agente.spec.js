"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createSitoAgente } = require("../../lib/sito-agente");

const PASSWORD = "segreto-finto-123";
const DUMP = "-- dump finto\nINSERT INTO `wpx_posts` VALUES (1);\n";

const roots = [];
afterAll(() => {
	for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

// Un sito finto: solo il .env con le chiavi che il programma legge.
function sitoFinto(prefisso = "wpx_") {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sito agente "));
	roots.push(dir);
	fs.writeFileSync(
		path.join(dir, ".env"),
		[
			"# commento",
			"DB_NAME=nome_finto",
			"DB_USER=utente_finto",
			`DB_PASSWORD=${PASSWORD}`,
			"DB_ROOT_PASSWORD=radice-finta",
			`TABLE_PREFIX=${prefisso}`,
			""
		].join("\n")
	);
	return dir;
}

// Registra ogni comando; il dump restituisce un contenuto riconoscibile.
function runFinto({ fallisce = false } = {}) {
	const calls = [];
	const run = async (cmd, args, opts = {}) => {
		calls.push({ cmd, args, opts });
		if (fallisce) throw new Error("Docker non risponde");
		if (args.some(a => a.includes("mariadb-dump"))) return { stdout: DUMP };
		return { stdout: "" };
	};
	return { calls, run };
}

const isDown = c => c.args.includes("down") && c.args.includes("-v");
const isDump = c => c.args.some(a => a.includes("mariadb-dump"));
const isImport = c => c.opts.input === DUMP;
const isPulizia = c => typeof c.opts.input === "string" && c.opts.input.includes("users`");
const isUp = c => c.args.includes("up") && c.args.includes("-d");

function sito(siteDir, run, extra = {}) {
	return createSitoAgente({
		siteDir,
		run,
		attesa: 50,
		intervallo: 5,
		risponde: async () => true,
		...extra
	});
}

test("start: down -v, dump, import, pulizia e poi up -d, in quest'ordine", async () => {
	const { calls, run } = runFinto();
	await sito(sitoFinto(), run).start({ copyDir: "/copia/repo" });

	const down = calls.findIndex(isDown);
	const dump = calls.findIndex(isDump);
	const imp = calls.findIndex(isImport);
	const pulizia = calls.findIndex(isPulizia);
	const up = calls.findLastIndex(isUp);
	for (const i of [down, dump, imp, pulizia, up]) assert.notEqual(i, -1);
	assert.ok(down < dump && dump < imp && imp < pulizia && pulizia < up);
	// L'ultimo up accende tutto, non solo il database.
	assert.ok(!calls[up].args.includes("db"));
	// Il dump legge dal database della :8090, senza passare dal suo compose.
	assert.equal(calls[dump].cmd, "docker");
	assert.equal(calls[dump].args[0], "exec");
	assert.ok(calls[dump].args.includes("qrevely-sito-db-1"));
	for (const c of calls.filter(c => c.args.includes("compose")))
		assert.ok(c.args.includes("qrevely-sito-agente"));
});

test("il compose riceve la radice della copia, mai la cartella del tema", async () => {
	const { calls, run } = runFinto();
	const siteDir = sitoFinto();
	await sito(siteDir, run).start({ copyDir: "/copia/repo" });
	const ups = calls.filter(isUp);
	assert.ok(ups.length >= 2);
	for (const c of ups) {
		assert.equal(c.opts.env.COPIA, "/copia/repo");
		assert.equal(c.opts.env.SITO, siteDir);
		assert.ok(!("TEMA" in c.opts.env));
	}
});

// Il tema non si monta dal Mac: un link messo dall'agente nella copia (al
// posto del tema o di una cartella sopra) Docker lo seguirebbe sul Mac. Si
// monta la radice della copia, che l'agente non può sostituire, e il tema è un
// link fatto dentro il container: ogni link della copia si risolve lì dentro.
test("docker-compose.yml: dalla copia solo la radice, in sola lettura, e il tema è un link nel container", () => {
	const compose = fs.readFileSync(
		path.join(__dirname, "..", "..", "sito-agente", "docker-compose.yml"),
		"utf8"
	);
	const volumes = compose.match(/^\s+- \$\{[A-Z]+:\?\}.*$/gm).map(v => v.trim());
	assert.ok(volumes.includes("- ${COPIA:?}:/sviluppo:ro"), volumes.join("\n"));
	assert.equal(volumes.filter(v => v.startsWith("- ${COPIA")).length, 1);
	assert.ok(volumes.every(v => v.endsWith(":ro")), volumes.join("\n"));
	assert.doesNotMatch(compose, /\$\{TEMA/);
	assert.doesNotMatch(compose, /:\/var\/www\/html\/wp-content\/themes/);
	assert.match(
		compose,
		/ln -s \/sviluppo\/website\/wp-content\/themes\/qrevely wp-content\/themes\/qrevely/
	);
});

test("le password non passano mai in argv: quella del .env e quella generata", async () => {
	const { calls, run } = runFinto();
	await sito(sitoFinto(), run).start({ copyDir: "/copia/repo" });

	for (const c of calls) {
		for (const a of [c.cmd, ...c.args]) {
			assert.ok(!a.includes(PASSWORD), `password del .env in argv: ${c.args[0]}`);
			assert.ok(!a.includes("radice-finta"));
			assert.ok(!a.includes("utente_finto"), "anche l'utente passa per ambiente");
		}
	}
	// Arriva per ambiente al dump.
	const dump = calls.find(isDump);
	assert.ok(Object.values(dump.opts.env).includes(PASSWORD));

	// Quella generata per la 8093 arriva al compose per ambiente, mai in argv.
	const up = calls.findLast(isUp);
	const generata = up.opts.env.SITO_AGENTE_DB_PASSWORD;
	assert.match(generata, /^[0-9a-f]{32,}$/);
	for (const c of calls) assert.ok(!c.args.some(a => a.includes(generata)));
});

test("una password nuova a ogni start", async () => {
	const { calls, run } = runFinto();
	const s = sito(sitoFinto(), run);
	await s.start({ copyDir: "/copia/repo" });
	await s.start({ copyDir: "/copia/repo" });
	const ups = calls.filter(isUp).map(c => c.opts.env.SITO_AGENTE_DB_PASSWORD);
	assert.notEqual(ups[0], ups.at(-1));
});

test("pulizia.sql arriva con il prefisso del .env al posto del segnaposto", async () => {
	const { calls, run } = runFinto();
	await sito(sitoFinto("wpqr_"), run).start({ copyDir: "/copia/repo" });

	const pulizia = calls.find(isPulizia);
	assert.ok(pulizia.opts.input.includes("`wpqr_users`"));
	assert.ok(pulizia.opts.input.includes("`wpqr_options`"));
	assert.ok(!pulizia.opts.input.includes("{{prefisso}}"));
});

test("un prefisso con caratteri strani ferma tutto prima di Docker", async () => {
	const { calls, run } = runFinto();
	await assert.rejects(
		sito(sitoFinto("wp`; DROP"), run).start({ copyDir: "/copia/repo" }),
		/prefisso/i
	);
	assert.equal(calls.length, 0);
});

test("se la 8093 non risponde in tempo: down -v e l'errore", async () => {
	const { calls, run } = runFinto();
	const s = sito(sitoFinto(), run, { risponde: async () => false });

	await assert.rejects(s.start({ copyDir: "/copia/repo" }), {
		message: "Il sito di prova non è partito"
	});
	const up = calls.findLastIndex(isUp);
	const down = calls.findLastIndex(isDown);
	assert.ok(down > up, "dopo l'up mancato, il progetto si spegne");
	assert.equal(down, calls.length - 1);
});

test("stop chiama down -v sul progetto della 8093", async () => {
	const { calls, run } = runFinto();
	await sito(sitoFinto(), run).stop();
	assert.equal(calls.length, 1);
	assert.ok(isDown(calls[0]));
	assert.ok(calls[0].args.includes("qrevely-sito-agente"));
});

test("stop non lancia se Docker non risponde: scrive in console", async () => {
	const { run } = runFinto({ fallisce: true });
	const errori = jest.spyOn(console, "error").mockImplementation(() => {});
	try {
		await sito(sitoFinto(), run).stop();
		assert.equal(errori.mock.calls.length, 1);
	} finally {
		errori.mockRestore();
	}
});

// Un run finto che si ferma sul dump finché il test non lo lascia andare.
function runSospeso() {
	const calls = [];
	let lascia;
	const dumpFermo = new Promise(resolve => {
		lascia = resolve;
	});
	let dumpPartito;
	const dumpChiamato = new Promise(resolve => {
		dumpPartito = resolve;
	});
	const run = async (cmd, args, opts = {}) => {
		calls.push({ cmd, args, opts });
		if (args.some(a => a.includes("mariadb-dump"))) {
			dumpPartito();
			await dumpFermo;
			return { stdout: DUMP };
		}
		return { stdout: "" };
	};
	return { calls, run, lascia, dumpChiamato };
}

test("stop durante l'accensione: dopo il passo in corso solo un down, niente up", async () => {
	const { calls, run, lascia, dumpChiamato } = runSospeso();
	const s = sito(sitoFinto(), run);
	const accensione = s.start({ copyDir: "/copia/repo" });
	await dumpChiamato;
	await s.stop();
	const dopoLoStop = calls.length;
	lascia();
	await assert.rejects(accensione, { message: "Accensione annullata" });
	// Dopo lo stop solo lo spegnimento di sicurezza dello start annullato.
	const dopo = calls.slice(dopoLoStop);
	assert.equal(dopo.length, 1);
	assert.ok(isDown(dopo[0]));
	assert.equal(calls.filter(isUp).length, 0);
});

test("down senza ambiente monta una cartella vuota, mai la cartella del sito", async () => {
	const siteDir = sitoFinto();
	const viste = [];
	const run = async (cmd, args, opts = {}) => {
		if (isDown({ args })) {
			const { COPIA, SITO } = opts.env;
			viste.push({ COPIA, SITO, vuote: [COPIA, SITO].map(d => fs.readdirSync(d).length) });
		}
		return { stdout: "" };
	};
	await sito(siteDir, run).stop();
	assert.equal(viste.length, 1);
	const [{ COPIA, SITO, vuote }] = viste;
	for (const dir of [COPIA, SITO]) {
		assert.notEqual(dir, siteDir);
		assert.ok(dir.startsWith(os.tmpdir()), dir);
	}
	expect(vuote).toStrictEqual([0, 0]);
	// La cartella vuota non resta in giro.
	assert.ok(!fs.existsSync(COPIA));
});

test("nessun down porta la cartella del sito come COPIA o SITO", async () => {
	const siteDir = sitoFinto();
	const { calls, run } = runFinto();
	const s = sito(siteDir, run);
	await s.start({ copyDir: "/copia/repo" });
	await s.stop();
	const downs = calls.filter(isDown);
	assert.ok(downs.length >= 2);
	for (const c of downs) {
		assert.notEqual(c.opts.env.COPIA, siteDir);
		assert.notEqual(c.opts.env.SITO, siteDir);
	}
});

// Un run finto che sospende il primo comando che soddisfa `ferma`, finché il
// test non lo fa finire (bene o con un errore).
function runConPausa(ferma) {
	const calls = [];
	let fine;
	const passo = new Promise((resolve, reject) => {
		fine = { resolve, reject };
	});
	let segnala;
	const sospeso = new Promise(resolve => {
		segnala = resolve;
	});
	let usata = false;
	const run = async (cmd, args, opts = {}) => {
		calls.push({ cmd, args, opts });
		if (!usata && ferma({ cmd, args, opts })) {
			usata = true;
			segnala();
			await passo;
		}
		if (args.some(a => a.includes("mariadb-dump"))) return { stdout: DUMP };
		return { stdout: "" };
	};
	return { calls, run, sospeso, fine };
}

const isUpDb = c => isUp(c) && c.args.includes("db");
const isUpTutto = c => isUp(c) && !c.args.includes("db");

test("un passo in volo che fallisce dopo lo stop non fa altri down", async () => {
	const { calls, run, sospeso, fine } = runConPausa(isUpDb);
	const s = sito(sitoFinto(), run);
	const accensione = s.start({ copyDir: "/copia/repo" });
	await sospeso;
	await s.stop();
	const dopoLoStop = calls.length;
	fine.reject(new Error("Docker non risponde"));
	await assert.rejects(accensione);
	assert.equal(calls.length, dopoLoStop, "nessun comando dopo lo stop");
});

test("un up in volo che finisce dopo lo stop: lo start annullato rispegne una volta", async () => {
	const { calls, run, sospeso, fine } = runConPausa(isUpTutto);
	const s = sito(sitoFinto(), run);
	const accensione = s.start({ copyDir: "/copia/repo" });
	await sospeso;
	await s.stop();
	const dopoLoStop = calls.length;
	fine.resolve();
	await assert.rejects(accensione, { message: "Accensione annullata" });
	const dopo = calls.slice(dopoLoStop);
	assert.equal(dopo.length, 1);
	assert.ok(isDown(dopo[0]));
});

test("un up in volo che finisce dopo un nuovo start: lo start vecchio non tocca nulla", async () => {
	const { calls, run, sospeso, fine } = runConPausa(isUpTutto);
	const s = sito(sitoFinto(), run);
	const vecchia = s.start({ copyDir: "/copia/repo" });
	await sospeso;
	await s.stop();
	await s.start({ copyDir: "/copia/repo" });
	const dopoLaNuova = calls.length;
	fine.resolve();
	await assert.rejects(vecchia, { message: "Accensione annullata" });
	assert.equal(calls.length, dopoLaNuova, "lo start vecchio non lancia comandi");
});
