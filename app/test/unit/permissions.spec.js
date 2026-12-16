"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
	NOMI_PERMESSI,
	PERMESSI_DI_PRIMA,
	PERMESSI_SPENTI,
	checkAgentPermissions,
	checkAgentPlugins,
	checkNonApplicati,
	checkPermissions,
	credentialContext,
	diffPermissions,
	folderContext,
	permessiOf,
	withOrgAccess
} = require("../../lib/permissions");
const { listSkills } = require("../../lib/policy");

let base;
let ctx;
let repo;
let aiRoot;
let home;

const NONE = { read: [], domains: [], credentials: [] };

function write(file, text = "x") {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

// Un repo git con ai-company dentro una sua cartella (così la cartella che la
// contiene non è la radice), una home finta e un plugin installato finto.
beforeAll(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-perm-")));
	repo = path.join(base, "repo");
	fs.mkdirSync(repo);
	execFileSync("git", ["init", "-q"], { cwd: repo });
	write(path.join(repo, "website", "index.php"));
	write(path.join(repo, "website", "tema", "style.css"));
	write(path.join(repo, "docs", "a.md"));
	write(path.join(repo, "README.md"));
	aiRoot = path.join(repo, "strumenti", "ai-company");
	write(path.join(aiRoot, "data", "ai-company.sqlite"));
	write(path.join(aiRoot, "qrevely", "org.json"), "{}");
	// Una cartella con un .git rotto: git non la riconosce.
	write(path.join(repo, "fuori", ".git"), "gitdir: /percorso-che-non-esiste\n");
	fs.symlinkSync(aiRoot, path.join(repo, "scorciatoia"));
	fs.symlinkSync(base, path.join(repo, "esce"));

	home = path.join(base, "home");
	write(path.join(home, ".config", "claude-seo", "key.json"), "{}");
	write(path.join(home, ".ssh", "id_ed25519"));
	write(path.join(home, ".config", ".env"));
	write(path.join(home, ".config", "chiave.env"));
	write(path.join(home, ".config", "ai-company", "chiave"));
	fs.symlinkSync(path.join(home, ".ssh", "id_ed25519"), path.join(home, ".config", "fuga"));
	fs.linkSync(path.join(home, ".ssh", "id_ed25519"), path.join(home, ".config", "gemello"));

	const pluginDir = path.join(base, "plugins", "claude-seo", "1.0.0");
	write(path.join(pluginDir, "skills", "seo-geo", "SKILL.md"));
	write(path.join(pluginDir, "skills", "seo-audit", "SKILL.md"));
	fs.mkdirSync(path.join(pluginDir, "skills", "vuota"));
	write(path.join(pluginDir, "skills", "file-sciolto"));
	const pluginsFile = path.join(home, ".claude", "plugins", "installed_plugins.json");
	write(
		pluginsFile,
		JSON.stringify({ plugins: { "claude-seo@mercato": [{ installPath: pluginDir }] } })
	);

	ctx = { repoRoot: repo, aiRoot, home, pluginsFile };
});

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

// Le cartelle e le credenziali di un agente, controllate come quelle che
// erano dell'organizzazione.
const agentWhere = (extra = {}) => ({
	nome: "Leo",
	agenti: ["Leo"],
	cartelle: folderContext({ repoRoot: repo, aiRoot, dataDir: extra.dataDir }),
	credenziali: credentialContext(home),
	portaBacheca: 4700
});
const lettura = percorso => ({ percorso, permesso: "lettura" });
const scrittura = (percorso, ramo) => ({ percorso, permesso: "scrittura", ramo });
const folders = (items, extra) => checkAgentPermissions({ cartelle: items }, agentWhere(extra));
const creds = items => checkAgentPermissions({ credenziali: items }, agentWhere());

test("l'organizzazione ha solo i domini: cartelle e credenziali sono degli agenti", () => {
	const { errors, value } = checkPermissions(
		{ domains: [" QRevely.com ", "*.qrevely.com", "qrevely.com"] },
		ctx
	);
	expect(errors).toStrictEqual([]);
	expect(value).toStrictEqual({
		read: [],
		domains: ["qrevely.com", "*.qrevely.com"],
		credentials: []
	});
	const old = checkPermissions(
		{ ...NONE, read: ["website"], credentials: ["~/.config/claude-seo/key.json"] },
		ctx
	);
	expect(old.errors).toStrictEqual([
		"Le cartelle ora si danno a ogni agente, negli accessi del suo modulo",
		"Le credenziali ora si danno a ogni agente, negli accessi del suo modulo"
	]);
	expect(old.value).toStrictEqual(NONE);
	// L'app sul Mac senza un repository scelto: i domini passano.
	const where = { ...ctx, repoRoot: null };
	expect(checkPermissions({ ...NONE, domains: ["qrevely.com"] }, where).errors).toStrictEqual([]);
	expect(checkPermissions(NONE, where)).toStrictEqual({ errors: [], value: NONE });
});

test("una cartella in lettura e una in scrittura col ramo si salvano relative", () => {
	const { errors, value } = folders([lettura(" ./docs/ "), scrittura("website", " website ")]);
	expect(errors).toStrictEqual([]);
	expect(value.cartelle).toStrictEqual([
		{ percorso: "docs", permesso: "lettura", ramo: "" },
		{ percorso: "website", permesso: "scrittura", ramo: "website", applica: [] }
	]);
	// In lettura il ramo non serve e non si tiene.
	expect(folders([{ ...lettura("docs"), ramo: "x" }]).value.cartelle).toStrictEqual([
		{ percorso: "docs", permesso: "lettura", ramo: "" }
	]);
});

test("una cartella in scrittura tiene i comandi per applicare; in lettura non ne ha", () => {
	const comandi = [" scripts/applica-contenuti.sh --applica ", "", "make sito"];
	const { errors, value } = folders([{ ...scrittura("website", "website"), applica: comandi }]);
	expect(errors).toStrictEqual([]);
	expect(value.cartelle).toStrictEqual([
		{
			percorso: "website",
			permesso: "scrittura",
			ramo: "website",
			applica: ["scripts/applica-contenuti.sh --applica", "make sito"]
		}
	]);
	expect(folders([{ ...lettura("docs"), applica: ["make"] }]).errors).toStrictEqual([
		"I comandi per applicare valgono solo per le cartelle in scrittura: docs"
	]);
	// In lettura una lista vuota (il modulo la manda sempre) va bene.
	expect(folders([{ ...lettura("docs"), applica: [] }]).errors).toStrictEqual([]);
	expect(
		folders([{ ...scrittura("website", "website"), applica: ["a\nb"] }]).errors
	).toStrictEqual(["Un comando per applicare sta su una riga sola (website)"]);
	// Salvati: le righe che non vanno si scartano.
	expect(
		permessiOf({
			cartelle: [
				{ percorso: "w", permesso: "scrittura", ramo: "w", applica: ["a", 1, "b\nc"] }
			]
		}).cartelle[0].applica
	).toStrictEqual(["a"]);
});

// L'app sul Mac senza un repository scelto: le cartelle non ci sono, le
// credenziali sì.
test("senza repository le cartelle si rifiutano, le credenziali passano", () => {
	const { errors, value } = checkAgentPermissions(
		{ cartelle: [lettura("website")], credenziali: ["~/.config/claude-seo/key.json"] },
		{ ...agentWhere(), cartelle: folderContext({ repoRoot: null, aiRoot }) }
	);
	expect(errors).toStrictEqual([
		"Nessun repository impostato: sceglilo nelle impostazioni dell'app"
	]);
	expect(value.cartelle).toStrictEqual([]);
	expect(value.credenziali).toStrictEqual(["~/.config/claude-seo/key.json"]);
});

test("un repository impostato che non c'è resta un errore", () => {
	assert.throws(
		() => checkPermissions(NONE, { ...ctx, repoRoot: path.join(base, "manca") }),
		/Repository non trovato/
	);
});

test("una credenziale col percorso assoluto si salva con ~", () => {
	const file = path.join(home, ".config", "claude-seo", "key.json");
	const { errors, value } = creds([file, "~/.config/claude-seo/key.json"]);
	expect(errors).toStrictEqual([]);
	expect(value.credenziali).toStrictEqual(["~/.config/claude-seo/key.json"]);
});

test.each([
	["../", "Cartella fuori dal repo: ../"],
	["website/../..", "Cartella fuori dal repo: website/../.."],
	["esce", "Cartella fuori dal repo: esce"],
	["/etc", "Cartella fuori dal repo: /etc"],
	[".", "Cartella non ammessa: ."],
	["website/..", "Cartella non ammessa: website/.."],
	["strumenti/ai-company", "Cartella non ammessa: strumenti/ai-company"],
	["strumenti", "Cartella non ammessa: strumenti"],
	["strumenti/ai-company/qrevely", "Cartella non ammessa: strumenti/ai-company/qrevely"],
	["strumenti/ai-company/data", "Cartella non ammessa: strumenti/ai-company/data"],
	["scorciatoia", "Cartella non ammessa: scorciatoia"],
	["website/../strumenti", "Cartella non ammessa: website/../strumenti"],
	["fuori", "Cartella fuori da git: fuori"],
	[".git", "Cartella fuori da git: .git"],
	["manca", "Cartella non trovata: manca"],
	["README.md", "Cartella non trovata: README.md"],
	["", "Manca il percorso di una cartella"],
	[42, "Cartella non trovata: 42"]
])("cartella rifiutata: %p", (dir, message) => {
	for (const item of [lettura(dir), scrittura(dir, "website")]) {
		const { errors, value } = folders([item]);
		expect(errors).toStrictEqual([message]);
		expect(value.cartelle).toStrictEqual([]);
	}
});

// La cartella dati del server dentro il repo: database e task di tutte le
// organizzazioni. Né lei né chi la contiene né quello che sta dentro.
test("una cartella che contiene la cartella dati non si legge", () => {
	const dataDir = path.join(repo, "dati-server", "ai-company");
	write(path.join(dataDir, "sistema.sqlite"));
	write(path.join(dataDir, "orgs", "qrevely", "org.sqlite"));
	for (const dir of [
		"dati-server",
		"dati-server/ai-company",
		"dati-server/ai-company/orgs",
		"dati-server/ai-company/orgs/qrevely"
	]) {
		const { errors, value } = folders([lettura(dir)], { dataDir });
		expect(errors).toStrictEqual([`Cartella non ammessa: ${dir}`]);
		expect(value.cartelle).toStrictEqual([]);
	}
	const { errors, value } = folders([lettura("website")], { dataDir });
	expect(errors).toStrictEqual([]);
	expect(value.cartelle).toStrictEqual([{ percorso: "website", permesso: "lettura", ramo: "" }]);
});

test("una cartella scritta con altre maiuscole è la stessa cartella", () => {
	const { errors } = folders([lettura("STRUMENTI/AI-Company")]);
	assert.equal(errors.length, 1);
	// Su un disco che distingue le maiuscole la cartella non c'è; su macOS è ai-company.
	assert.match(errors[0], /^Cartella (non ammessa|non trovata): STRUMENTI\/AI-Company$/);
});

test.each([
	["~/.ssh/id_ed25519", "Credenziale non ammessa: ~/.ssh/id_ed25519"],
	["~/.config/.env", "Credenziale non ammessa: ~/.config/.env"],
	["~/.config/.ENV", "Credenziale non ammessa: ~/.config/.ENV"],
	["~/.config/x/.Env.local", "Credenziale non ammessa: ~/.config/x/.Env.local"],
	["~/.config/fuga", "Credenziale non ammessa: ~/.config/fuga"],
	["~/.config/gemello", "Credenziale non ammessa: ~/.config/gemello"],
	["~/.config/claude-seo", "Credenziale non ammessa: ~/.config/claude-seo"],
	["~/.config", "Credenziale non ammessa: ~/.config"],
	["~/.config/../.ssh/id_ed25519", "Credenziale non ammessa: ~/.config/../.ssh/id_ed25519"],
	["claude-seo/key.json", "Credenziale non ammessa: claude-seo/key.json"],
	["~/.config/ai-company/chiave", "Credenziale non ammessa: ~/.config/ai-company/chiave"],
	["~/.config/ai-company", "Credenziale non ammessa: ~/.config/ai-company"],
	["~/.config/AI-Company/chiave", "Credenziale non ammessa: ~/.config/AI-Company/chiave"],
	["~/.config/manca.json", "Credenziale non trovata: ~/.config/manca.json"],
	["", "Credenziale non ammessa: "]
])("credenziale rifiutata: %p", (file, message) => {
	const { errors, value } = creds([file]);
	expect(errors).toStrictEqual([message]);
	expect(value.credenziali).toStrictEqual([]);
});

test("il file del database, un file del repo e un .env non sono credenziali", () => {
	const db = path.join(aiRoot, "data", "ai-company.sqlite");
	const readme = path.join(repo, "README.md");
	const env = path.join(home, ".config", "chiave.env");
	const { errors } = creds([db, readme, env]);
	expect(errors).toStrictEqual([
		`Credenziale non ammessa: ${db}`,
		`Credenziale non ammessa: ${readme}`
	]);
	// chiave.env non inizia per .env: è ammessa.
});

test.each([
	"qrevely..com",
	"*",
	"*.com",
	"qrevely",
	"qrevely.com/x",
	7,
	// Nomi che portano a 127.0.0.1, e quindi all'API della bacheca.
	"localhost",
	"app.localhost",
	"127.0.0.1",
	"127.0.0.1.nip.io",
	"x.sslip.io",
	"x.localtest.me",
	"*.lvh.me",
	"vcap.me",
	"*.traefik.me",
	// Un jolly su un suffisso pubblico apre tutti i siti sotto.
	"*.co.uk",
	"*.com.au"
])("dominio rifiutato: %p", domain => {
	const { errors, value } = checkPermissions({ ...NONE, domains: [domain] }, ctx);
	expect(errors).toStrictEqual([`Dominio non valido: ${domain}`]);
	expect(value.domains).toStrictEqual([]);
});

test("restano ammessi i domini veri, anche con il jolly", () => {
	const domains = ["qrevely.com", "www.qrevely.com", "*.googleapis.com", "*.qrevely.co.uk"];
	const { errors, value } = checkPermissions({ ...NONE, domains }, ctx);
	expect(errors).toStrictEqual([]);
	expect(value.domains).toStrictEqual(domains);
});

test("un indirizzo incollato vale come il suo dominio, e i loopback restano fuori", () => {
	const { errors, value } = checkPermissions(
		{ ...NONE, domains: ["https://qrevely.com/", "http://API.example.com", "http://localhost/"] },
		ctx
	);
	expect(value.domains).toStrictEqual(["qrevely.com", "api.example.com"]);
	expect(errors).toStrictEqual(["Dominio non valido: http://localhost/"]);
});

// Il plugin è dell'agente: fra i permessi dell'organizzazione non c'è più, e
// un campo plugin si ignora senza errore, installato o no.
test("il plugin non è un permesso: si ignora", () => {
	for (const plugin of ["altro", "claude-seo", undefined]) {
		const { errors, value } = checkPermissions({ ...NONE, plugin }, ctx);
		expect(errors).toStrictEqual([]);
		expect(value).toStrictEqual(NONE);
	}
	const missing = checkPermissions(NONE, { ...ctx, pluginsFile: path.join(base, "manca.json") });
	expect(missing.errors).toStrictEqual([]);
});

test("gli errori si sommano e nel valore restano solo le voci accettate", () => {
	const { errors, value } = checkAgentPermissions(
		{
			cartelle: [lettura("website"), lettura(".")],
			domini: ["qrevely.com", "*"],
			credenziali: ["~/.ssh/id_ed25519"]
		},
		agentWhere()
	);
	expect(errors).toStrictEqual([
		"Dominio non valido: *",
		"Cartella non ammessa: .",
		"Credenziale non ammessa: ~/.ssh/id_ed25519"
	]);
	expect(value.domini).toStrictEqual(["qrevely.com"]);
	expect(value.cartelle).toStrictEqual([{ percorso: "website", permesso: "lettura", ramo: "" }]);
	expect(value.credenziali).toStrictEqual([]);
});

test("diffPermissions: un dominio aggiunto e una cartella tolta", () => {
	const before = {
		read: ["website", "docs"],
		domains: ["qrevely.com"],
		credentials: ["~/.config/a.json"],
		plugin: "claude-seo"
	};
	const after = { ...before, read: ["website"], domains: ["qrevely.com", "www.qrevely.com"] };
	expect(diffPermissions(before, after)).toStrictEqual({
		aggiunti: { read: [], domains: ["www.qrevely.com"], credentials: [] },
		tolti: { read: ["docs"], domains: [], credentials: [] }
	});
	// Un plugin vecchio dell'organizzazione non entra nel riepilogo.
	expect(diffPermissions(before, { ...before, plugin: "altro" })).toStrictEqual({
		aggiunti: { read: [], domains: [], credentials: [] },
		tolti: { read: [], domains: [], credentials: [] }
	});
});

test("diffPermissions: l'interruttore Pubblicazioni si accende e si spegne", () => {
	const spento = { read: [], domains: ["qrevely.com"], credentials: [], pubblicazioni: false };
	const acceso = { ...spento, pubblicazioni: true };
	expect(diffPermissions(spento, acceso)).toStrictEqual({
		aggiunti: { read: [], domains: [], credentials: [], pubblicazioni: true },
		tolti: { read: [], domains: [], credentials: [] }
	});
	expect(diffPermissions(acceso, spento)).toStrictEqual({
		aggiunti: { read: [], domains: [], credentials: [] },
		tolti: { read: [], domains: [], credentials: [], pubblicazioni: true }
	});
	// Senza l'interruttore (i permessi dell'organizzazione) il riepilogo è quello di prima.
	expect(diffPermissions(acceso, acceso)).toStrictEqual({
		aggiunti: { read: [], domains: [], credentials: [] },
		tolti: { read: [], domains: [], credentials: [] }
	});
});

test("listSkills: le cartelle di skills/ con SKILL.md, in ordine", () => {
	const pluginDir = path.join(base, "plugins", "claude-seo", "1.0.0");
	expect(listSkills(pluginDir)).toStrictEqual(["seo-audit", "seo-geo"]);
	expect(listSkills(path.join(base, "nessuno"))).toStrictEqual([]);
});

describe("checkAgentPlugins", () => {
	test("plugin installati e skill nella forma plugin:skill, senza doppioni", () => {
		const { errors, value } = checkAgentPlugins(
			{
				plugins: [" claude-seo ", "claude-seo"],
				skill: ["claude-seo:seo-geo", "claude-seo:seo-audit", "claude-seo:seo-geo"]
			},
			ctx
		);
		expect(errors).toStrictEqual([]);
		expect(value).toStrictEqual({
			plugins: ["claude-seo"],
			skill: ["claude-seo:seo-geo", "claude-seo:seo-audit"]
		});
	});

	test.each([[[]], [undefined], [null], [[""]]])("nessun plugin (%p)", plugins => {
		const { errors } = checkAgentPlugins({ plugins, skill: ["claude-seo:seo-geo"] }, ctx);
		expect(errors).toStrictEqual(["Scegli almeno un plugin"]);
	});

	test("un plugin non installato; le sue skill non si contano due volte", () => {
		const { errors } = checkAgentPlugins(
			{ plugins: ["claude-seo", "altro"], skill: ["altro:x", "claude-seo:seo-geo"] },
			ctx
		);
		expect(errors).toStrictEqual(["Plugin non installato: altro"]);
		const missing = checkAgentPlugins(
			{ plugins: ["claude-seo"], skill: [] },
			{ ...ctx, pluginsFile: path.join(base, "manca.json") }
		);
		expect(missing.errors).toStrictEqual(["Plugin non installato: claude-seo"]);
	});

	test.each([
		"seo-geo",
		"claude-seo:inventata",
		"claude-seo:vuota",
		"claude-seo:file-sciolto",
		"altro:seo-geo",
		"claude-seo:",
		":seo-geo"
	])("skill non disponibile: %p", name => {
		const { errors } = checkAgentPlugins({ plugins: ["claude-seo"], skill: [name] }, ctx);
		expect(errors).toStrictEqual([`Skill non disponibile: ${name}`]);
	});
});

describe("checkAgentPermissions", () => {
	const AGENTI = ["Sofia", "Marco", "Dario"];
	const where = { nome: "Sofia", agenti: AGENTI };

	test("tutto accettato: domini e siti in minuscolo, nomi degli agenti come sono", () => {
		const { errors, value } = checkAgentPermissions(
			{
				ricerca: true,
				letturaWeb: false,
				domini: ["API.Example.com", "*.googleapis.com", "api.example.com"],
				browser: { attivo: true, siti: ["Qrevely.com", "search.google.com"] }
			},
			where
		);
		expect(errors).toStrictEqual([]);
		expect(value).toStrictEqual({
			ricerca: true,
			letturaWeb: false,
			domini: ["api.example.com", "*.googleapis.com"],
			browser: { attivo: true, siti: ["qrevely.com", "search.google.com"] },
			cartelle: [],
			sitiLocali: [],
			credenziali: [],
			pubblicazioni: false
		});
	});

	test("un agente nuovo senza permessi ha tutto spento", () => {
		const { errors, value } = checkAgentPermissions({}, where);
		expect(errors).toStrictEqual([]);
		expect(value).toStrictEqual(PERMESSI_SPENTI);
	});

	test("le voci che mancano restano quelle di prima", () => {
		const current = {
			ricerca: true,
			letturaWeb: true,
			domini: ["qrevely.com"],
			browser: { attivo: true, siti: ["qrevely.com"] },
			cartelle: [{ percorso: "docs", permesso: "lettura", ramo: "" }],
			sitiLocali: [8090, 8091],
			credenziali: ["~/.config/claude-seo/key.json"],
			pubblicazioni: true
		};
		const { errors, value } = checkAgentPermissions(
			{ ricerca: false, browser: { siti: ["example.com"] } },
			{ ...where, current }
		);
		expect(errors).toStrictEqual([]);
		expect(value).toStrictEqual({
			...current,
			ricerca: false,
			browser: { attivo: true, siti: ["example.com"] }
		});
	});

	test("domini e siti con le regole dell'organizzazione; nessun jolly fra i siti", () => {
		const { errors, value } = checkAgentPermissions(
			{
				domini: ["localhost", "127.0.0.1", "10.0.0.1", "*.com", "x.nip.io", "ok.it"],
				browser: { attivo: true, siti: ["*.qrevely.com", "192.168.1.1", "lvh.me", "ok.it"] }
			},
			where
		);
		expect(errors).toStrictEqual([
			"Dominio non valido: localhost",
			"Dominio non valido: 127.0.0.1",
			"Dominio non valido: 10.0.0.1",
			"Dominio non valido: *.com",
			"Dominio non valido: x.nip.io",
			"Sito non valido: *.qrevely.com (i sottodomini sono già compresi)",
			"Sito non valido: 192.168.1.1",
			"Sito non valido: lvh.me"
		]);
		expect(value.domini).toStrictEqual(["ok.it"]);
		expect(value.browser.siti).toStrictEqual(["ok.it"]);
	});

	test("Pubblicazioni: un interruttore, spento di base, solo booleano", () => {
		const acceso = checkAgentPermissions({ pubblicazioni: true }, where);
		expect(acceso.errors).toStrictEqual([]);
		expect(acceso.value).toStrictEqual({ ...PERMESSI_SPENTI, pubblicazioni: true });
		// Una modifica che non lo nomina lo lascia com'era.
		const resta = checkAgentPermissions(
			{ ricerca: true },
			{ ...where, current: acceso.value }
		);
		expect(resta.value.pubblicazioni).toBe(true);
		const spento = checkAgentPermissions(
			{ pubblicazioni: false },
			{ ...where, current: acceso.value }
		);
		expect(spento.value.pubblicazioni).toBe(false);
		const { errors, value } = checkAgentPermissions({ pubblicazioni: "sì" }, where);
		expect(errors).toStrictEqual(["Pubblicazioni non valido"]);
		expect(value.pubblicazioni).toBe(false);
		expect(NOMI_PERMESSI.pubblicazioni).toBe("Pubblicazioni");
	});

	test("la delega a mano non c'è più: la chiave in ingresso si ignora, senza errori", () => {
		const { errors, value } = checkAgentPermissions({ delega: ["Leo"] }, where);
		expect(errors).toStrictEqual([]);
		expect(value).not.toHaveProperty("delega");
		const kept = checkAgentPermissions(
			{ ricerca: true, delega: ["Ignoto", "Sofia", 3] },
			where
		);
		expect(kept.errors).toStrictEqual([]);
		expect(kept.value).toStrictEqual({ ...PERMESSI_SPENTI, ricerca: true });
	});

	test("interruttori solo booleani, browser e permessi solo oggetti", () => {
		const { errors } = checkAgentPermissions(
			{ ricerca: "sì", letturaWeb: 1, browser: { attivo: "true" } },
			where
		);
		expect(errors).toStrictEqual([
			"Permesso di ricerca sul web non valido",
			"Permesso di lettura delle pagine web non valido",
			"Browser non valido"
		]);
		expect(checkAgentPermissions({ browser: ["x"] }, where).errors).toStrictEqual([
			"Browser non valido"
		]);
		for (const input of [null, "tutto", ["ricerca"], 1])
			expect(checkAgentPermissions(input, where).errors).toStrictEqual([
				"Permessi non validi"
			]);
	});
});

describe("cartelle in scrittura, sito locale e credenziali", () => {
	test("rami, permessi, doppioni e cartelle in scrittura una dentro l'altra", () => {
		const errors = items => folders(items).errors;
		expect(errors([scrittura("website", "")])).toStrictEqual(["Manca il ramo di website"]);
		expect(errors([scrittura("website")])).toStrictEqual(["Manca il ramo di website"]);
		expect(errors([scrittura("website", "a..b")])).toStrictEqual(["Ramo non valido: a..b"]);
		expect(errors([scrittura("website", "-x")])).toStrictEqual(["Ramo non valido: -x"]);
		expect(errors([{ percorso: "website", permesso: "tutto" }])).toStrictEqual([
			"Permesso non valido per website: lettura o scrittura"
		]);
		expect(errors([lettura("website"), scrittura("./website", "website")])).toStrictEqual([
			"Cartella ripetuta: website"
		]);
		expect(
			errors([scrittura("website", "website"), scrittura("website/tema", "website")])
		).toStrictEqual(["Cartelle in scrittura una dentro l'altra: website e website/tema"]);
		// Una cartella in lettura che contiene una in scrittura va bene.
		expect(errors([lettura("website"), scrittura("website/tema", "website")])).toStrictEqual(
			[]
		);
		expect(errors(["website"])).toStrictEqual(["Cartella non valida"]);
		expect(checkAgentPermissions({ cartelle: "website" }, agentWhere()).errors).toStrictEqual([
			"Cartelle non valide"
		]);
	});

	test("i siti locali: porte o indirizzi con la porta, senza doppioni, mai la bacheca", () => {
		const siti = value => checkAgentPermissions({ sitiLocali: value }, agentWhere());
		expect(
			siti(["8090", 8091, "localhost:8092", "http://127.0.0.1:8093/", " ", "8090"]).value
				.sitiLocali
		).toStrictEqual([8090, 8091, 8092, 8093]);
		expect(siti([]).value.sitiLocali).toStrictEqual([]);
		const hint = "(serve la porta, per esempio 8090 o localhost:8090)";
		expect(siti([70000, "x", "example.com:80"]).errors).toStrictEqual([
			`Sito locale non valido: 70000 ${hint}`,
			`Sito locale non valido: x ${hint}`,
			`Sito locale non valido: example.com:80 ${hint}`
		]);
		expect(siti([4700]).errors).toStrictEqual([
			"Sito locale non ammesso: 4700 è la porta della bacheca"
		]);
		expect(siti(Array.from({ length: 11 }, (_, i) => 9000 + i)).errors).toStrictEqual([
			"Al più 10 siti locali"
		]);
	});

	test("il sito locale di una bacheca aperta prima: un elenco di uno", () => {
		const sito = value => checkAgentPermissions({ sitoLocale: value }, agentWhere());
		expect(sito("8090").value.sitiLocali).toStrictEqual([8090]);
		expect(sito(null).value.sitiLocali).toStrictEqual([]);
		// Con l'elenco, il valore solo non conta.
		expect(
			checkAgentPermissions({ sitiLocali: [8091], sitoLocale: 8090 }, agentWhere()).value
				.sitiLocali
		).toStrictEqual([8091]);
	});

	test("senza dove controllarle le credenziali non passano", () => {
		const { errors, value } = checkAgentPermissions(
			{ credenziali: ["~/.config/claude-seo/key.json"] },
			{ nome: "Leo", agenti: [] }
		);
		expect(errors).toStrictEqual(["Credenziali non controllabili"]);
		expect(value.credenziali).toStrictEqual([]);
	});

	test("permessiOf: la cartella di lavoro di prima diventa una cartella in scrittura", () => {
		const value = permessiOf({
			cartella: { percorso: "website", ramo: "website", porta: 8090 }
		});
		expect(value.cartelle).toStrictEqual([
			{ percorso: "website", permesso: "scrittura", ramo: "website", applica: [] }
		]);
		expect(value.sitiLocali).toStrictEqual([8090]);
		// Salvata a metà: niente.
		expect(permessiOf({ cartella: { percorso: "website" } }).cartelle).toStrictEqual([]);
		// Le cartelle nuove valgono più della cartella di prima.
		expect(
			permessiOf({ cartelle: [], cartella: { percorso: "website", ramo: "website" } })
				.cartelle
		).toStrictEqual([]);
	});

	test("permessiOf: le cartelle salvate a metà si scartano", () => {
		expect(
			permessiOf({
				cartelle: [
					{ percorso: "docs", permesso: "lettura" },
					{ percorso: "website", permesso: "scrittura" },
					{ percorso: "", permesso: "lettura" },
					{ percorso: "x", permesso: "boh" },
					"y"
				],
				sitoLocale: "8090"
			})
		).toMatchObject({
			cartelle: [
				{ percorso: "docs", permesso: "lettura", ramo: "" },
				{ percorso: "x", permesso: "lettura", ramo: "" }
			],
			sitiLocali: []
		});
	});

	test("permessiOf: il sito locale di prima diventa un elenco di uno", () => {
		expect(permessiOf({ sitoLocale: 8090 }).sitiLocali).toStrictEqual([8090]);
		expect(permessiOf({ sitiLocali: [8090, "8091", 8090, 0, 8092] }).sitiLocali).toStrictEqual([
			8090, 8092
		]);
	});

	test("withOrgAccess: cartelle e credenziali dell'organizzazione in lettura, senza doppioni", () => {
		const current = {
			...PERMESSI_SPENTI,
			cartelle: [{ percorso: "website", permesso: "scrittura", ramo: "website" }],
			credenziali: ["~/.config/a.json"]
		};
		const { value, changed } = withOrgAccess(current, {
			read: ["website", "docs"],
			credentials: ["~/.config/a.json", "~/.config/b.json"]
		});
		expect(changed).toBe(true);
		expect(value.cartelle).toStrictEqual([
			{ percorso: "website", permesso: "scrittura", ramo: "website", applica: [] },
			{ percorso: "docs", permesso: "lettura", ramo: "" }
		]);
		expect(value.credenziali).toStrictEqual(["~/.config/a.json", "~/.config/b.json"]);
		expect(withOrgAccess(value, { read: ["docs"], credentials: [] }).changed).toBe(false);
		// Un agente di prima, con la colonna vuota, tiene ricerca e lettura web.
		expect(withOrgAccess(null, { read: ["docs"] }).value).toMatchObject({
			ricerca: true,
			letturaWeb: true,
			cartelle: [{ percorso: "docs", permesso: "lettura", ramo: "" }]
		});
	});
});

describe("permessiOf", () => {
	test("la colonna vuota degli agenti di prima: ricerca e lettura web sì", () => {
		for (const value of [null, undefined, "x", []])
			expect(permessiOf(value)).toStrictEqual(PERMESSI_DI_PRIMA);
		expect(PERMESSI_DI_PRIMA).toStrictEqual({
			ricerca: true,
			letturaWeb: true,
			domini: [],
			browser: { attivo: false, siti: [] },
			cartelle: [],
			sitiLocali: [],
			credenziali: [],
			pubblicazioni: false
		});
	});

	test("in un oggetto quello che manca o non ha il tipo giusto è spento", () => {
		expect(permessiOf({})).toStrictEqual(PERMESSI_SPENTI);
		expect(permessiOf({}).pubblicazioni).toBe(false);
		expect(PERMESSI_SPENTI.pubblicazioni).toBe(false);
		expect(permessiOf({ pubblicazioni: "sì" }).pubblicazioni).toBe(false);
		expect(permessiOf({ pubblicazioni: true }).pubblicazioni).toBe(true);
		expect(
			permessiOf({
				ricerca: 1,
				domini: ["a.it", 2],
				browser: { attivo: true }
			})
		).toStrictEqual({
			...PERMESSI_SPENTI,
			domini: ["a.it"],
			browser: { attivo: true, siti: [] }
		});
	});

	test("una delega salvata dagli agenti di prima non esce più", () => {
		const value = permessiOf({ delega: ["x"], ricerca: true });
		expect(value).not.toHaveProperty("delega");
		expect(value).toStrictEqual({ ...PERMESSI_SPENTI, ricerca: true });
	});

	test("copie fresche: chi le cambia non tocca le costanti", () => {
		const value = permessiOf(null);
		value.domini.push("x.it");
		value.browser.siti.push("x.it");
		expect(PERMESSI_DI_PRIMA.domini).toStrictEqual([]);
		expect(PERMESSI_DI_PRIMA.browser.siti).toStrictEqual([]);
	});
});

describe("checkNonApplicati: i permessi che il recinto di un fornitore non applica", () => {
	const GPT = "GPT";

	test("nessuno acceso: nessun errore", () => {
		expect(checkNonApplicati(PERMESSI_SPENTI, ["ricerca", "letturaWeb"], GPT)).toStrictEqual(
			[]
		);
		expect(checkNonApplicati(PERMESSI_DI_PRIMA, [], GPT)).toStrictEqual([]);
	});

	test("ricerca e lettura web accese: un errore per permesso, col suo nome", () => {
		expect(checkNonApplicati(PERMESSI_DI_PRIMA, ["ricerca", "letturaWeb"], GPT)).toStrictEqual([
			"Questo permesso non è disponibile con GPT: Ricerca sul web",
			"Questo permesso non è disponibile con GPT: Lettura di pagine web"
		]);
	});

	test("elenchi, browser e comandi per applicare contano se accesi", () => {
		const permessi = {
			...PERMESSI_SPENTI,
			domini: ["esempio.it"],
			browser: { attivo: true, siti: [] },
			sitiLocali: [8090],
			credenziali: ["~/.config/x.json"],
			cartelle: [
				{
					percorso: "website",
					permesso: "scrittura",
					ramo: "website",
					applica: ["npm run build"]
				}
			]
		};
		const chiavi = ["domini", "browser", "sitiLocali", "credenziali", "cartelle", "applica"];
		expect(checkNonApplicati(permessi, chiavi, GPT)).toStrictEqual([
			"Questo permesso non è disponibile con GPT: Siti web",
			"Questo permesso non è disponibile con GPT: Browser",
			"Questo permesso non è disponibile con GPT: Siti locali",
			"Questo permesso non è disponibile con GPT: Credenziali",
			"Questo permesso non è disponibile con GPT: Cartelle",
			"Questo permesso non è disponibile con GPT: Comandi per applicare"
		]);
		// Spenti: nessun errore.
		expect(checkNonApplicati(PERMESSI_SPENTI, chiavi, GPT)).toStrictEqual([]);
		// Una cartella in scrittura senza comandi non accende «applica».
		const senzaComandi = {
			...PERMESSI_SPENTI,
			cartelle: [{ percorso: "website", permesso: "scrittura", ramo: "website", applica: [] }]
		};
		expect(checkNonApplicati(senzaComandi, ["applica"], GPT)).toStrictEqual([]);
	});

	test("una chiave sconosciuta accesa ha comunque un nome", () => {
		expect(
			checkNonApplicati({ ...PERMESSI_SPENTI, futuro: true }, ["futuro"], GPT)
		).toStrictEqual(["Questo permesso non è disponibile con GPT: futuro"]);
	});
});
