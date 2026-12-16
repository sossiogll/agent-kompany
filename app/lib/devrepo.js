"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

// Il sito che lo sviluppatore può toccare: il ramo `website` del repo, la
// cartella `website/` e, dentro, il tema e i contenuti da migrare. Il resto è
// fuori dal suo lavoro. Nel tema passano solo le voci di contenuto (quelle del
// tema sul ramo `website`): tutto il resto (package.json, tools/, file di
// configurazione del build, dotfile…) gira sul Mac con npm e si segnala.
const SITE = {
	branch: "website",
	folder: "website",
	theme: "website/wp-content/themes/qrevely",
	allowed: ["website/wp-content/themes/qrevely/", "website/migrazione/contenuti/"],
	themeContent: [
		"assets/",
		"build/",
		"inc/",
		"parts/",
		"patterns/",
		"src/",
		"styles/",
		"templates/",
		"functions.php",
		"style.css",
		"theme.json"
	]
};

// Anche dentro le cartelle di contenuto: babel, postcss e browserslist leggono
// la configurazione dalla cartella del file in su, npm i package.json.
const BUILD_CONFIG = [/^\./, /\.config\.[cm]?[jt]s$/, /^package(-lock)?\.json$/];

// Modi git di un link simbolico e di un sottomodulo: chi fa checkout del ramo
// li segue sul suo Mac.
const LINK_MODES = new Set(["120000", "160000"]);

const SRC_WITHOUT_BUILD = "src/ cambiato ma build/ no: il rilascio porterebbe il build vecchio";

// Il ref in cui il pacchetto atterra prima di essere controllato: il ramo
// vero si sposta solo a controllo fatto.
const TEMP_REF = "refs/ai-company/import";
const SHA = /^[0-9a-f]{40,64}$/;

// Mai una shell, e gli hook del repo (della copia o del repo vero) non girano.
function git(cwd, args) {
	return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "pipe"]
	});
}

function exists(file) {
	try {
		fs.lstatSync(file);
		return true;
	} catch {
		return false;
	}
}

function assertBase(base) {
	if (typeof base !== "string" || !SHA.test(base))
		throw new Error("Copia di partenza non valida");
}

// `ref` finisce in `refs/heads/<ref>`: check-ref-format rifiuta spazi, `..`,
// segmenti che iniziano con un punto e il resto di ciò che git non accetta.
function assertRef(root, ref) {
	let valid = typeof ref === "string" && ref !== "" && !ref.startsWith("-");
	if (valid) {
		try {
			git(root, ["check-ref-format", `refs/heads/${ref}`]);
		} catch {
			valid = false;
		}
	}
	if (!valid) throw new Error("Nome del ramo non valido");
}

// La copia ridotta del repo: un solo commit del ramo `website` (la storia non
// c'è), nella cartella di lavoro solo `website/`, senza remoto. Gli oggetti
// della punta di `website` stanno comunque in .git, app compresa: la copia
// nasconde la storia e il resto dei file, non è una barriera di riservatezza.
function prepareClone({ repoRoot, dest }) {
	if (exists(dest)) throw new Error("Copia del repo già presente");
	const target = path.resolve(dest);
	try {
		git(undefined, [
			"clone",
			"--no-local",
			"--single-branch",
			"--branch",
			SITE.branch,
			"--depth",
			"1",
			"--no-checkout",
			pathToFileURL(repoRoot).href,
			target
		]);
		// --no-cone: il modo a cono porta fuori anche i file alla radice (README,
		// .env.example, docker-compose…); qui deve esserci solo `website/`.
		git(target, ["sparse-checkout", "set", "--no-cone", `/${SITE.folder}/`]);
		git(target, ["checkout", SITE.branch]);
		git(target, ["remote", "remove", "origin"]);
		return { base: git(target, ["rev-parse", "HEAD"]).trim() };
	} catch (err) {
		// La cartella l'abbiamo creata noi: non la lasciamo a metà.
		fs.rmSync(target, { recursive: true, force: true });
		throw err;
	}
}

// Copia i byte del pacchetto in un file nostro. L'agente può avere ancora un
// processo vivo che sostituisce `ramo.bundle` fra un controllo e l'altro (con
// una cartella o un gitfile): si apre il percorso una volta sola, senza
// seguire i link, e git lavora solo sulla copia.
function copyBundle(bundle, to) {
	let fd;
	try {
		// O_NONBLOCK: aprire una FIFO non deve bloccare in attesa di chi scrive.
		fd = fs.openSync(
			bundle,
			fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
		);
	} catch {
		throw new Error("Il pacchetto non è un file vero");
	}
	try {
		if (!fs.fstatSync(fd).isFile()) throw new Error("Il pacchetto non è un file vero");
		const out = fs.openSync(to, "wx", 0o600);
		try {
			const chunk = Buffer.alloc(1024 * 1024);
			let n;
			while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0)
				fs.writeSync(out, chunk, 0, n);
		} finally {
			fs.closeSync(out);
		}
	} finally {
		fs.closeSync(fd);
	}
}

// Porta nel repo vero il ramo che l'agente ha consegnato in un pacchetto.
// Il pacchetto lo scrive l'agente: deve essere un file vero (non un link che
// punta altrove), integro, e il suo ramo deve discendere dalla copia di
// partenza, altrimenti porterebbe dentro una storia estranea.
function importBundle({ repoRoot, bundle, base, ref }) {
	assertBase(base);
	assertRef(repoRoot, ref);
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "devrepo-import-"));
	try {
		const file = path.join(work, "consegna.bundle");
		copyBundle(bundle, file);
		git(repoRoot, ["bundle", "verify", file]);
		try {
			// Un pacchetto fatto con `<base>..HEAD` porta solo il ref HEAD. Gli
			// oggetti li ha scritti l'agente: fsck li controlla prima che entrino
			// nel repo vero, e i sottomoduli non si scaricano.
			git(repoRoot, [
				"-c",
				"fetch.fsckObjects=true",
				"-c",
				"transfer.fsckObjects=true",
				"fetch",
				"--no-tags",
				"--no-recurse-submodules",
				file,
				`+HEAD:${TEMP_REF}`
			]);
			const sha = git(repoRoot, ["rev-parse", "--verify", `${TEMP_REF}^{commit}`]).trim();
			try {
				git(repoRoot, ["merge-base", "--is-ancestor", base, sha]);
			} catch (err) {
				// Stato 1 = non è un antenato; altro è un errore vero di git.
				if (err.status === 1) throw new Error("Il ramo non parte dalla copia di partenza");
				throw err;
			}
			git(repoRoot, ["update-ref", `refs/heads/${ref}`, sha]);
			return sha;
		} finally {
			try {
				git(repoRoot, ["update-ref", "-d", TEMP_REF]);
			} catch {
				// Il ref temporaneo può non esserci se il fetch è fallito.
			}
		}
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

// I percorsi che chi rilegge deve guardare con più attenzione: quelli fuori
// dal tema e dai contenuti, e nel tema tutto ciò che non è contenuto.
function flaggedFiles(paths) {
	return paths.filter(file => {
		if (!SITE.allowed.some(prefix => file.startsWith(prefix))) return true;
		if (!file.startsWith(`${SITE.theme}/`)) return false;
		const inTheme = file.slice(SITE.theme.length + 1);
		const content = SITE.themeContent.some(entry =>
			entry.endsWith("/") ? inTheme.startsWith(entry) : inTheme === entry
		);
		if (!content) return true;
		return inTheme.split("/").some(part => BUILD_CONFIG.some(re => re.test(part)));
	});
}

// I percorsi cambiati che sono, prima o dopo, un link o un sottomodulo.
// `--raw -z`: «:<modo prima> <modo dopo> <sha> <sha> <stato>» e il percorso,
// separati da NUL.
function linkedFiles(repoRoot, base, head) {
	const parts = git(repoRoot, ["diff", "--raw", "--no-renames", "-z", base, head]).split("\0");
	const linked = [];
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const [before, after] = parts[i].slice(1).split(" ");
		if (LINK_MODES.has(before) || LINK_MODES.has(after)) linked.push(parts[i + 1]);
	}
	return linked;
}

// Cosa c'è nel ramo importato rispetto alla copia di partenza. `base..ref`
// e `diff base ref` guardano solo il lavoro dell'agente, non ciò che è
// entrato in `website` dopo la copia.
function describeBranch({ repoRoot, base, ref }) {
	assertBase(base);
	assertRef(repoRoot, ref);
	const head = `refs/heads/${ref}`;

	const commits = git(repoRoot, ["log", "--format=%H%x09%s", `${base}..${head}`])
		.split("\n")
		.filter(Boolean)
		.map(line => {
			const tab = line.indexOf("\t");
			return { sha: line.slice(0, tab), titolo: line.slice(tab + 1) };
		});

	// -z: i percorsi arrivano senza virgolette, qualunque sia il nome.
	const file = git(repoRoot, ["diff", "--numstat", "--no-renames", "-z", base, head])
		.split("\0")
		.filter(Boolean)
		.map(entry => {
			const [added, removed, ...rest] = entry.split("\t");
			// Nei file binari git scrive «-»: nessuna riga contata.
			return {
				path: rest.join("\t"),
				aggiunte: Number(added) || 0,
				tolte: Number(removed) || 0
			};
		});

	const avvisi = branchWarnings(
		repoRoot,
		base,
		head,
		file.map(f => f.path)
	);
	return { ramo: ref, commits, file, avvisi };
}

// I file da guardare prima di build o test fra `base` e `head`: quelli fuori
// dal tema e dai contenuti, i link e i sottomoduli, e src/ senza build/.
function branchWarnings(repoRoot, base, head, paths) {
	const avvisi = [...new Set([...flaggedFiles(paths), ...linkedFiles(repoRoot, base, head)])];
	// Il rilascio porta build/ così com'è nel ramo: se cambia solo src/, porta
	// il build di prima.
	const touched = dir => paths.some(p => p.startsWith(`${SITE.theme}/${dir}/`));
	if (touched("src") && !touched("build")) avvisi.push(SRC_WITHOUT_BUILD);
	return avvisi;
}

module.exports = {
	SITE,
	branchWarnings,
	describeBranch,
	flaggedFiles,
	importBundle,
	linkedFiles,
	prepareClone
};
