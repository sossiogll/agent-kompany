// Prova vera della 8093, con Docker acceso e la :8090 accesa:
//   node test/sito-agente/prova.mjs
// Accende il sito di prova su una copia come quella dello sviluppatore (il tema
// del worktree, preso da git in una cartella temporanea), controlla che
// risponda con il tema, che un link messo nella copia verso un file del Mac non
// lo serva, che wordpress non esca su internet, che nelle tabelle con dati
// personali non resti una email vera; poi lo spegne e controlla che non resti
// nulla. Stampa solo esiti e numeri, mai valori del database.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createSitoAgente, PROGETTO } = require("../../lib/sito-agente.js");

const qui = path.dirname(fileURLToPath(import.meta.url));
const { REPO_ROOT } = require("../../lib/paths.js");
const siteDir = path.join(REPO_ROOT, ".worktrees/website/website");
const TEMA = "website/wp-content/themes/qrevely";
const PORTA = 8093;
const SEGNO = "SEGRETO-DEL-MAC-8093";

// Ruling 5: solo le tabelle con dati personali; le pagine pubbliche hanno
// indirizzi di contatto legittimi.
const TABELLE = ["users", "usermeta", "comments", "commentmeta", "cmplz_dnsmpd", "options"];
const EMAIL = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}`;
const FINTA = String.raw`[A-Za-z0-9._%+-]+@example\\.invalid`;

let falliti = 0;
function esito(ok, testo) {
	console.log(`${ok ? "ok" : "NO"}  ${testo}`);
	if (!ok) falliti++;
}

function docker(args, input) {
	return spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

// Query nel db della 8093: le credenziali sono nell'ambiente del container.
function sql(query) {
	const r = docker(
		[
			"compose",
			"-p",
			PROGETTO,
			"exec",
			"-T",
			"db",
			"sh",
			"-c",
			'MYSQL_PWD="$MARIADB_PASSWORD" exec mariadb -N -B -u"$MARIADB_USER" "$MARIADB_DATABASE"'
		],
		query
	);
	if (r.status !== 0) throw new Error(`query non riuscita (uscita ${r.status})`);
	return r.stdout
		.trim()
		.split("\n")
		.filter(Boolean)
		.map(riga => riga.split("\t"));
}

function prefisso() {
	const riga = fs
		.readFileSync(path.join(siteDir, ".env"), "utf8")
		.match(/^TABLE_PREFIX=(\w+)\s*$/m);
	if (!riga) throw new Error("TABLE_PREFIX mancante nel .env del sito");
	return riga[1];
}

// Righe per tabella con almeno un indirizzo che non sia @example.invalid, su
// tutte le colonne di testo. Escono solo i conteggi.
function emailVere() {
	const p = prefisso();
	const nomi = TABELLE.map(t => `'${p}${t}'`).join(", ");
	const colonne = sql(
		`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${nomi})
		AND DATA_TYPE IN ('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext');`
	);
	const conteggi = {};
	for (const t of TABELLE) {
		const cols = colonne.filter(([tab]) => tab === p + t).map(([, c]) => c);
		if (cols.length === 0) throw new Error(`tabella ${t} senza colonne di testo o assente`);
		const condizione = cols
			.map(c => `REGEXP_REPLACE(\`${c}\`, '${FINTA}', '') REGEXP '${EMAIL}'`)
			.join(" OR ");
		conteggi[t] = Number(sql(`SELECT COUNT(*) FROM \`${p}${t}\` WHERE ${condizione};`)[0][0]);
	}
	return conteggi;
}

function risorseDelProgetto() {
	const ids = docker(["ps", "-aq", "--filter", `label=com.docker.compose.project=${PROGETTO}`])
		.stdout.split("\n")
		.filter(Boolean);
	// I volumi anonimi (core di WordPress, dati di MariaDB) non hanno l'etichetta del progetto.
	const volumi = ids.length
		? docker([
				"inspect",
				"--format",
				'{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}',
				...ids
			])
				.stdout.split(/\s+/)
				.filter(Boolean)
		: [];
	return { ids, volumi };
}

// La copia: solo il tema, com'è committato nel worktree (git archive, nessun
// .env). Accanto, fuori dalla copia, un file del «Mac» con un segno; nel tema
// un link verso di lui, come lo metterebbe l'agente.
function copiaDiProva() {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sito-agente-prova-")));
	const copia = path.join(base, "repo");
	fs.mkdirSync(copia);
	const archivio = spawnSync("git", ["-C", path.dirname(siteDir), "archive", "HEAD", TEMA], {
		maxBuffer: 512 * 1024 * 1024
	});
	if (archivio.status !== 0) throw new Error(`git archive uscito con ${archivio.status}`);
	const tar = spawnSync("tar", ["-x", "-C", copia], { input: archivio.stdout });
	if (tar.status !== 0) throw new Error(`tar uscito con ${tar.status}`);
	const mac = path.join(base, "segreto.txt");
	fs.writeFileSync(mac, `${SEGNO}\n`);
	fs.symlinkSync(mac, path.join(copia, TEMA, "segreto.txt"));
	return { base, copia };
}

const sito = createSitoAgente({ siteDir, port: PORTA });
let risorse = { ids: [], volumi: [] };
let prova = null;
try {
	prova = copiaDiProva();
	await sito.start({ copyDir: prova.copia });
	risorse = risorseDelProgetto();

	const url = `http://127.0.0.1:${PORTA}`;
	const res = await fetch(`${url}/`, { redirect: "manual" });
	const html = await res.text();
	esito(res.status === 200, `la ${PORTA} risponde su / (${res.status})`);
	esito(html.includes("/wp-content/themes/qrevely/"), "la pagina usa il tema qrevely");

	// Il tema è un link nel container: Apache lo deve seguire.
	const stile = await fetch(`${url}/wp-content/themes/qrevely/style.css`);
	const css = await stile.text();
	esito(
		stile.status === 200 && /Theme Name:/i.test(css),
		`Apache serve i file del tema attraverso il link (${stile.status})`
	);

	// Il link dell'agente si risolve nel container, dove il file del Mac non
	// c'è: Apache risponde 403 (link senza bersaglio) o 404, mai il file.
	const link = await fetch(`${url}/wp-content/themes/qrevely/segreto.txt`);
	const testo = await link.text();
	esito(
		!testo.includes(SEGNO) && [403, 404].includes(link.status),
		`un link della copia verso un file del Mac non lo serve (${link.status})`
	);
	const dentro = docker([
		"compose",
		"-p",
		PROGETTO,
		"exec",
		"-T",
		"wordpress",
		"test",
		"-e",
		"/var/www/html/wp-content/themes/qrevely/segreto.txt"
	]);
	esito(dentro.status === 1, `nel container il link non porta a nessun file (test -e: ${dentro.status})`);

	// 6: nessun DNS verso fuori; 7: nessuna rotta; 28: tempo scaduto.
	const curl = docker([
		"compose",
		"-p",
		PROGETTO,
		"exec",
		"-T",
		"wordpress",
		"curl",
		"-sS",
		"-m",
		"5",
		"https://example.com",
		"-o",
		"/dev/null"
	]);
	esito(
		[6, 7, 28].includes(curl.status),
		`wordpress non esce su internet (curl esce con ${curl.status})`
	);

	const conteggi = emailVere();
	const totale = Object.values(conteggi).reduce((a, b) => a + b, 0);
	const dettaglio = Object.entries(conteggi)
		.map(([t, n]) => `${t} ${n}`)
		.join(", ");
	esito(totale === 0, `nessuna email vera nelle tabelle dei dati personali (${dettaglio})`);
} catch (err) {
	esito(false, `prova interrotta: ${err.message}`);
} finally {
	await sito.stop();
	if (prova) fs.rmSync(prova.base, { recursive: true, force: true });
	const dopo = risorseDelProgetto();
	const volumiRimasti = risorse.volumi.filter(v => docker(["volume", "inspect", v]).status === 0);
	const reti = docker([
		"network",
		"ls",
		"-q",
		"--filter",
		`label=com.docker.compose.project=${PROGETTO}`
	]).stdout.trim();
	esito(
		dopo.ids.length === 0 && volumiRimasti.length === 0 && reti === "",
		`spenta: nessun container, volume o rete del progetto (container ${dopo.ids.length}, volumi ${volumiRimasti.length})`
	);
}
process.exit(falliti ? 1 : 0);
