"use strict";

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const { gitRoot, listSkills, pluginsFileOf, resolvePluginDir } = require("./policy");
const { checkComandi, comandiOf } = require("./applica");

// Questi controlli decidono che cosa legge un agente: le cartelle e le
// credenziali finiscono in sandbox.filesystem.allowRead, i domini in
// network.allowedDomains. Ogni percorso si giudica dopo aver risolto link,
// `..` e maiuscole (realpath del sistema: su macOS il disco non le distingue).

const DOMAIN = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/;

// Senza un repository (l'app del Mac quando non se n'è scelto uno, REPO_ROOT
// null): nessuna cartella da leggere, nessuna consegna dello sviluppatore.
const NESSUN_REPOSITORY = "Nessun repository impostato: sceglilo nelle impostazioni dell'app";

// Nomi pubblici che risolvono a 127.0.0.1 (o all'indirizzo scritto nel nome):
// aperti alla rete del sandbox, farebbero arrivare l'agente all'API della
// bacheca, che può allargargli i permessi. Valgono anche i sottodomini.
const LOOPBACK_DOMAINS = [
	"localhost",
	"nip.io",
	"sslip.io",
	"xip.io",
	"localtest.me",
	"lvh.me",
	"vcap.me",
	"traefik.me"
];

// Suffissi pubblici di due parti: `*.co.uk` aprirebbe mezzo paese.
const PUBLIC_SUFFIXES = [
	"co.uk",
	"org.uk",
	"ac.uk",
	"gov.uk",
	"com.au",
	"net.au",
	"org.au",
	"co.nz",
	"co.jp",
	"com.br",
	"com.cn",
	"co.in",
	"co.za",
	"com.mx",
	"com.tr",
	"com.ar"
];

const show = value => (typeof value === "string" ? value.trim() : String(value));

function listOf(value) {
	if (value === undefined || value === null) return [];
	return Array.isArray(value) ? value : [value];
}

function realOrNull(file) {
	try {
		return fs.realpathSync.native(file);
	} catch {
		return null;
	}
}

/** `child` è `parent` o sta dentro: percorsi già risolti. */
function within(child, parent) {
	const relative = path.relative(parent, child);
	return (
		relative === "" ||
		(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
	);
}

function checkFolder(input, { repo, ai, data }) {
	const text = show(input);
	if (typeof input !== "string" || !text) return [null, `Cartella non trovata: ${text}`];
	if (path.isAbsolute(text)) return [null, `Cartella fuori dal repo: ${text}`];
	const target = realOrNull(path.resolve(repo, text));
	if (!target) return [null, `Cartella non trovata: ${text}`];
	if (!within(target, repo)) return [null, `Cartella fuori dal repo: ${text}`];
	if (!fs.statSync(target).isDirectory()) return [null, `Cartella non trovata: ${text}`];
	// Né la radice, né ai-company (il database e i task di prima), né la cartella
	// dati (database e task di ogni organizzazione), né una cartella che le
	// contiene o che ci sta dentro.
	const near = dir => dir && (within(dir, target) || within(target, dir));
	if (target === repo || near(ai) || near(data)) return [null, `Cartella non ammessa: ${text}`];
	let top = null;
	try {
		top = realOrNull(gitRoot(target));
	} catch {
		// fuori da git
	}
	if (!top || !within(top, repo)) return [null, `Cartella fuori da git: ${text}`];
	return [path.relative(repo, target)];
}

function expandHome(text, home) {
	if (text === "~") return home;
	if (text.startsWith("~/")) return path.join(home, text.slice(2));
	return text;
}

// Mai un .env*, con qualunque maiuscola: su macOS .ENV è lo stesso file.
const isEnvFile = file => path.basename(file).toLowerCase().startsWith(".env");

function checkCredential(input, { home, realHome, config }) {
	const text = show(input);
	const refuse = [null, `Credenziale non ammessa: ${text}`];
	if (typeof input !== "string" || !text) return refuse;
	const file = expandHome(text, home);
	if (!path.isAbsolute(file) || isEnvFile(file)) return refuse;
	const target = realOrNull(file);
	if (!target) return [null, `Credenziale non trovata: ${text}`];
	if (!config || target === config || !within(target, config)) return refuse;
	// La chiave dell'API della bacheca: con quella l'agente si allargherebbe i
	// permessi. Il confronto ignora le maiuscole, come il disco di macOS.
	if (within(target.toLowerCase(), path.join(config, "ai-company").toLowerCase())) return refuse;
	const stat = fs.statSync(target);
	// Un link fisico è lo stesso file di un altro percorso, magari ~/.ssh.
	if (!stat.isFile() || stat.nlink > 1 || isEnvFile(target)) return refuse;
	return [within(target, realHome) ? `~/${path.relative(realHome, target)}` : target];
}

const isUnder = (domain, base) => domain === base || domain.endsWith(`.${base}`);

function checkDomain(input) {
	// Un indirizzo incollato («https://esempio.it/») vale come il suo dominio.
	const domain =
		typeof input === "string"
			? input
					.toLowerCase()
					.trim()
					.replace(/^https?:\/\//, "")
					.replace(/\/$/, "")
			: "";
	const wildcard = domain.startsWith("*.");
	const base = wildcard ? domain.slice(2) : domain;
	const refused =
		!DOMAIN.test(domain) ||
		net.isIP(base) !== 0 ||
		LOOPBACK_DOMAINS.some(name => isUnder(base, name)) ||
		(wildcard && (base.split(".").length < 2 || PUBLIC_SUFFIXES.includes(base)));
	if (refused) return [null, `Dominio non valido: ${show(input)}`];
	return [domain];
}

// La cartella di un plugin installato; null se non c'è o se
// installed_plugins.json non si legge.
function pluginDirOf(name, { home, pluginsFile }) {
	try {
		return resolvePluginDir(name, home, pluginsFile ?? pluginsFileOf(home));
	} catch {
		return null;
	}
}

/**
 * Controlla i plugin di un agente e le sue skill, che finiscono in
 * `--plugin-dir` e nel prompt di sistema. Serve almeno un plugin, ognuno
 * installato; ogni skill è `plugin:skill`, con il plugin fra quelli scelti e la
 * skill fra quelle del plugin. `value` è senza doppioni.
 */
function checkAgentPlugins(input, { home, pluginsFile }) {
	const errors = [];
	const plugins = [];
	for (const item of listOf(input?.plugins)) {
		const name = typeof item === "string" ? item.trim() : "";
		if (name && !plugins.includes(name)) plugins.push(name);
	}
	// Senza plugin nessuna skill è disponibile: basta un errore.
	if (plugins.length === 0) {
		return { errors: ["Scegli almeno un plugin"], value: { plugins, skill: [] } };
	}

	const skillsOf = new Map();
	for (const name of plugins) {
		const dir = pluginDirOf(name, { home, pluginsFile });
		if (dir) skillsOf.set(name, listSkills(dir));
		else errors.push(`Plugin non installato: ${name}`);
	}

	const skill = [];
	for (const item of listOf(input?.skill)) {
		const text = typeof item === "string" ? item.trim() : "";
		const at = text.indexOf(":");
		const plugin = at < 0 ? "" : text.slice(0, at);
		// Le skill di un plugin non installato: l'errore c'è già.
		if (plugins.includes(plugin) && !skillsOf.has(plugin)) continue;
		if (!skillsOf.get(plugin)?.includes(text.slice(at + 1))) {
			errors.push(`Skill non disponibile: ${show(item)}`);
		} else if (!skill.includes(text)) skill.push(text);
	}
	return { errors, value: { plugins, skill } };
}

/**
 * Dove si controllano le cartelle (checkFolder): il repo e le cartelle vietate,
 * risolti. `repo` è null senza repository.
 */
function folderContext({ repoRoot, aiRoot, dataDir }) {
	return {
		repo: repoRoot === null || repoRoot === undefined ? null : realOrNull(repoRoot),
		ai: realOrNull(aiRoot) ?? path.resolve(aiRoot),
		data: dataDir ? (realOrNull(dataDir) ?? path.resolve(dataDir)) : null
	};
}

/**
 * Controlla i permessi di un'organizzazione: i domini che tutti i suoi agenti
 * raggiungono dalla shell, in minuscolo e senza doppioni. Cartelle e
 * credenziali non sono più dell'organizzazione: si danno a ogni agente
 * (checkAgentPermissions); `read` e `credentials` restano vuoti. `aiRoot` e
 * `dataDir` servono solo a controllare il repository.
 */
function checkPermissions(input, { repoRoot, aiRoot, dataDir }) {
	const errors = [];
	const { repo } = folderContext({ repoRoot, aiRoot, dataDir });
	// Un repository impostato che non c'è è un errore del server.
	if (!repo && repoRoot !== null) throw new Error(`Repository non trovato: ${repoRoot}`);
	if (listOf(input?.read).length)
		errors.push("Le cartelle ora si danno a ogni agente, negli accessi del suo modulo");
	if (listOf(input?.credentials).length)
		errors.push("Le credenziali ora si danno a ogni agente, negli accessi del suo modulo");
	const domains = [];
	for (const item of listOf(input?.domains)) {
		const [value, error] = checkDomain(item);
		if (error) errors.push(error);
		else if (!domains.includes(value)) domains.push(value);
	}
	return { errors, value: { read: [], domains, credentials: [] } };
}

// I permessi di un agente. Quelli di prima della colonna (null) valgono come
// allora: ricerca e lettura web sì, il resto no. Un agente nuovo parte da
// tutto spento. `pubblicazioni`: in consegna crea le uscite social
// (pubblicazioni.json, lib/pubblicazioni-import), spento per tutti di base.
function freezeAll(permessi) {
	Object.values(permessi).forEach(
		value => value && typeof value === "object" && freezeAll(value)
	);
	return Object.freeze(permessi);
}
const PERMESSI_DI_PRIMA = freezeAll({
	ricerca: true,
	letturaWeb: true,
	domini: [],
	browser: { attivo: false, siti: [] },
	cartelle: [],
	sitiLocali: [],
	credenziali: [],
	pubblicazioni: false
});
const PERMESSI_SPENTI = freezeAll({
	ricerca: false,
	letturaWeb: false,
	domini: [],
	browser: { attivo: false, siti: [] },
	cartelle: [],
	sitiLocali: [],
	credenziali: [],
	pubblicazioni: false
});

const LETTURA = "lettura";
const SCRITTURA = "scrittura";

const isRecord = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const strings = value => (Array.isArray(value) ? value.filter(v => typeof v === "string") : []);

/**
 * I permessi salvati di un agente nella forma completa, sempre in una copia
 * nuova. Un valore che non è un oggetto (la colonna vuota degli agenti di
 * prima) dà PERMESSI_DI_PRIMA; dentro un oggetto, quello che manca è spento.
 * La «cartella di lavoro» di prima (una sola, in scrittura, con la porta)
 * diventa una cartella in scrittura e il sito locale.
 */
function permessiOf(value) {
	if (!isRecord(value)) return permessiOf(PERMESSI_DI_PRIMA);
	const vecchia = Array.isArray(value.cartelle) ? null : cartellaDiPrima(value.cartella);
	return {
		ricerca: value.ricerca === true,
		letturaWeb: value.letturaWeb === true,
		domini: strings(value.domini),
		browser: {
			attivo: value.browser?.attivo === true,
			siti: strings(value.browser?.siti)
		},
		cartelle: vecchia ? [vecchia.cartella] : cartelleOf(value.cartelle),
		sitiLocali: vecchia ? portaList(vecchia.porta) : sitiLocaliOf(value),
		credenziali: strings(value.credenziali),
		pubblicazioni: value.pubblicazioni === true
	};
}

const portaOf = value => (Number.isInteger(value) && value > 0 && value < 65536 ? value : null);
const portaList = porta => (porta === null ? [] : [porta]);

// I siti locali salvati: un elenco di porte, senza doppioni. Quelli di prima
// avevano un solo `sitoLocale`.
function sitiLocaliOf(value) {
	if (!Array.isArray(value.sitiLocali)) return portaList(portaOf(value.sitoLocale));
	const out = [];
	for (const item of value.sitiLocali) {
		const porta = portaOf(item);
		if (porta !== null && !out.includes(porta)) out.push(porta);
	}
	return out;
}

// Le cartelle salvate: una senza percorso, o in scrittura senza ramo, non vale.
function cartelleOf(value) {
	if (!Array.isArray(value)) return [];
	const out = [];
	for (const item of value) {
		if (!isRecord(item) || typeof item.percorso !== "string" || !item.percorso) continue;
		if (item.permesso === SCRITTURA) {
			if (typeof item.ramo !== "string" || !item.ramo) continue;
			out.push({
				percorso: item.percorso,
				permesso: SCRITTURA,
				ramo: item.ramo,
				applica: comandiOf(item.applica)
			});
		} else out.push({ percorso: item.percorso, permesso: LETTURA, ramo: "" });
	}
	return out;
}

// { percorso, ramo, porta } della cartella di lavoro di prima, o null.
function cartellaDiPrima(value) {
	if (!isRecord(value) || typeof value.percorso !== "string" || !value.percorso) return null;
	if (typeof value.ramo !== "string" || !value.ramo) return null;
	return {
		cartella: { percorso: value.percorso, permesso: SCRITTURA, ramo: value.ramo, applica: [] },
		porta: portaOf(value.porta)
	};
}

/**
 * Le cartelle e le credenziali che erano dell'organizzazione, aggiunte in
 * lettura ai permessi di un agente (permessiOf) senza doppioni. `changed` dice
 * se è cambiato qualcosa.
 */
function withOrgAccess(permessi, { read = [], credentials = [] }) {
	const value = permessiOf(permessi);
	let changed = false;
	for (const percorso of read) {
		if (value.cartelle.some(c => c.percorso === percorso)) continue;
		value.cartelle.push({ percorso, permesso: LETTURA, ramo: "" });
		changed = true;
	}
	for (const file of credentials) {
		if (value.credenziali.includes(file)) continue;
		value.credenziali.push(file);
		changed = true;
	}
	return { value, changed };
}

// Un nome di ramo che git accetta, senza i casi strani: niente «..», niente
// spazi o caratteri speciali, non comincia con «-» e non finisce con «/» o «.lock».
const RAMO = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,100}$/;

/**
 * Le cartelle di un agente: cartelle del repository (relative, controllate
 * come quelle che si leggevano per organizzazione), ognuna con il permesso.
 * «lettura» la legge sempre; «scrittura» la legge e, nella consegna, la
 * modifica: serve il ramo su cui deve stare, perché a fine consegna il
 * programma ci fa un commit, e può avere i comandi per applicare (lib/applica).
 * Due cartelle in scrittura non stanno una dentro l'altra (un file finirebbe
 * in due commit).
 */
function checkCartelle(input, { cartelle }) {
	if (!Array.isArray(input)) return [[], ["Cartelle non valide"]];
	const errors = [];
	const value = [];
	if (input.length && !cartelle?.repo) return [[], [NESSUN_REPOSITORY]];
	for (const item of input) {
		if (!isRecord(item)) {
			errors.push("Cartella non valida");
			continue;
		}
		if (typeof item.percorso === "string" && !item.percorso.trim()) {
			errors.push("Manca il percorso di una cartella");
			continue;
		}
		const [percorso, error] = checkFolder(item.percorso, cartelle);
		if (error) {
			errors.push(error);
			continue;
		}
		const permesso = item.permesso;
		if (permesso !== LETTURA && permesso !== SCRITTURA) {
			errors.push(`Permesso non valido per ${percorso}: lettura o scrittura`);
			continue;
		}
		if (value.some(c => c.percorso === percorso)) {
			errors.push(`Cartella ripetuta: ${percorso}`);
			continue;
		}
		const [applica, comandiErrati] = checkComandi(item.applica, percorso);
		if (permesso === LETTURA) {
			if (applica.length || comandiErrati.length)
				errors.push(
					`I comandi per applicare valgono solo per le cartelle in scrittura: ${percorso}`
				);
			value.push({ percorso, permesso, ramo: "" });
			continue;
		}
		if (comandiErrati.length) {
			errors.push(...comandiErrati);
			continue;
		}
		const ramo = typeof item.ramo === "string" ? item.ramo.trim() : "";
		if (!RAMO.test(ramo)) {
			errors.push(ramo ? `Ramo non valido: ${show(ramo)}` : `Manca il ramo di ${percorso}`);
			continue;
		}
		value.push({ percorso, permesso, ramo, applica });
	}
	const scritte = value.filter(c => c.permesso === SCRITTURA);
	for (const a of scritte)
		for (const b of scritte)
			if (
				a !== b &&
				within(path.join(cartelle.repo, b.percorso), path.join(cartelle.repo, a.percorso))
			)
				errors.push(
					`Cartelle in scrittura una dentro l'altra: ${a.percorso} e ${b.percorso}`
				);
	return [value, errors];
}

// Quanti siti locali al più: lo strumento `pagina` li elenca tutti.
const SITI_LOCALI_MAX = 10;

// Un sito locale che l'agente legge con lo strumento `pagina` (per esempio
// quello che serve una sua cartella): la porta, oppure l'indirizzo con la
// porta («localhost:8090», «http://127.0.0.1:8090/»). Sempre su questo Mac,
// mai sulla porta della bacheca.
function checkSitoLocale(input, { portaBacheca }) {
	const raw = typeof input === "number" ? String(input) : typeof input === "string" ? input.trim() : "";
	const match = /^(?:https?:\/\/)?(?:(?:localhost|127\.0\.0\.1):)?(\d{1,5})\/?$/i.exec(raw);
	const n = match ? Number(match[1]) : NaN;
	if (!Number.isInteger(n) || n < 1 || n > 65535)
		return [null, `Sito locale non valido: ${show(String(input))} (serve la porta, per esempio 8090 o localhost:8090)`];
	if (n === portaBacheca)
		return [null, `Sito locale non ammesso: ${n} è la porta della bacheca`];
	return [n];
}

// I siti locali: un elenco; un valore solo (il modulo di una bacheca aperta
// prima) vale come un elenco di uno, vuoto se non c'è.
function checkSitiLocali(input, { portaBacheca }) {
	const items = Array.isArray(input) ? input : input === null || input === "" ? [] : [input];
	const value = [];
	const errors = [];
	for (const item of items) {
		if (item === null || (typeof item === "string" && !item.trim())) continue;
		const [porta, error] = checkSitoLocale(item, { portaBacheca });
		if (error) errors.push(error);
		else if (!value.includes(porta)) value.push(porta);
	}
	if (value.length > SITI_LOCALI_MAX) errors.push(`Al più ${SITI_LOCALI_MAX} siti locali`);
	return [value, errors];
}

/** Dove si controllano le credenziali (checkCredential): la home e ~/.config, risolte. */
function credentialContext(home) {
	return {
		home,
		realHome: realOrNull(home) ?? path.resolve(home),
		config: realOrNull(path.join(home, ".config"))
	};
}

// I siti del browser: un dominio, con i sottodomini già compresi. Un jolly
// non serve e non si accetta.
function checkSite(input) {
	const [domain, error] = checkDomain(input);
	if (error) return [null, `Sito non valido: ${show(input)}`];
	if (domain.startsWith("*."))
		return [null, `Sito non valido: ${show(input)} (i sottodomini sono già compresi)`];
	return [domain];
}

/**
 * Controlla i permessi di un agente. `input` può essere parziale: le voci che
 * mancano restano quelle di `current`. Domini e siti seguono le regole dei
 * domini dell'organizzazione. Una `delega` in ingresso (il modulo di una
 * bacheca aperta prima dell'organigramma) si ignora: a chi un agente può
 * proporre task lo dice l'organigramma (lib/organigramma).
 * Le cartelle si controllano in `cartelle` (folderContext), le credenziali
 * in `credenziali` (credentialContext); i siti locali non sono sulla porta
 * della bacheca (`portaBacheca`).
 * `value` è completo e senza doppioni; `errors` li ha tutti.
 */
function checkAgentPermissions(
	input,
	{ current = PERMESSI_SPENTI, cartelle = null, portaBacheca = null, credenziali = null }
) {
	if (!isRecord(input)) return { errors: ["Permessi non validi"], value: permessiOf(current) };
	const base = permessiOf(current);
	const errors = [];

	const flag = (key, label) => {
		if (input[key] === undefined) return base[key];
		if (typeof input[key] !== "boolean") errors.push(`${label} non valido`);
		return input[key] === true;
	};
	const collect = (items, check) => {
		const accepted = [];
		for (const item of listOf(items)) {
			const [value, error] = check(item);
			if (error) errors.push(error);
			else if (!accepted.includes(value)) accepted.push(value);
		}
		return accepted;
	};

	const ricerca = flag("ricerca", "Permesso di ricerca sul web");
	const letturaWeb = flag("letturaWeb", "Permesso di lettura delle pagine web");
	const pubblicazioni = flag("pubblicazioni", "Pubblicazioni");
	const domini = input.domini === undefined ? base.domini : collect(input.domini, checkDomain);

	let browser = base.browser;
	if (input.browser !== undefined) {
		if (!isRecord(input.browser)) errors.push("Browser non valido");
		else {
			const { attivo, siti } = input.browser;
			if (attivo !== undefined && typeof attivo !== "boolean")
				errors.push("Browser non valido");
			browser = {
				attivo: attivo === undefined ? base.browser.attivo : attivo === true,
				siti: siti === undefined ? base.browser.siti : collect(siti, checkSite)
			};
		}
	}

	let cartelleValue = base.cartelle;
	if (input.cartelle !== undefined) {
		const [value, problems] = checkCartelle(input.cartelle, { cartelle });
		errors.push(...problems);
		cartelleValue = value;
	}

	let sitiLocali = base.sitiLocali;
	const sitiInput = input.sitiLocali !== undefined ? input.sitiLocali : input.sitoLocale;
	if (sitiInput !== undefined) {
		const [value, problems] = checkSitiLocali(sitiInput, { portaBacheca });
		errors.push(...problems);
		sitiLocali = value;
	}

	let credenzialiValue = base.credenziali;
	if (input.credenziali !== undefined) {
		if (!credenziali) errors.push("Credenziali non controllabili");
		else
			credenzialiValue = collect(input.credenziali, item =>
				checkCredential(item, credenziali)
			);
	}

	return {
		errors,
		value: {
			ricerca,
			letturaWeb,
			domini,
			browser,
			cartelle: cartelleValue,
			sitiLocali,
			credenziali: credenzialiValue,
			pubblicazioni
		}
	};
}

// I nomi dei permessi come li mostra il modulo del dipendente.
const NOMI_PERMESSI = Object.freeze({
	ricerca: "Ricerca sul web",
	letturaWeb: "Lettura di pagine web",
	domini: "Siti web",
	browser: "Browser",
	cartelle: "Cartelle",
	sitiLocali: "Siti locali",
	credenziali: "Credenziali",
	applica: "Comandi per applicare",
	pubblicazioni: "Pubblicazioni"
});

// Il permesso `chiave` è acceso? «applica»: una cartella con dei comandi.
function acceso(permessi, chiave) {
	if (chiave === "browser") return permessi.browser?.attivo === true;
	if (chiave === "applica")
		return (permessi.cartelle ?? []).some(c => (c.applica ?? []).length > 0);
	const valore = permessi[chiave];
	if (Array.isArray(valore)) return valore.length > 0;
	return valore === true;
}

/**
 * I permessi che il recinto del fornitore `nomeFornitore` non applica (le
 * `chiavi`, dall'esito della sua verifica) non possono essere accesi: un
 * errore per ognuno acceso in `permessi` (forma di permessiOf).
 */
function checkNonApplicati(permessi, chiavi, nomeFornitore) {
	return chiavi
		.filter(chiave => acceso(permessi, chiave))
		.map(
			chiave =>
				`Questo permesso non è disponibile con ${nomeFornitore}: ${NOMI_PERMESSI[chiave] ?? chiave}`
		);
}

/**
 * Che cosa cambia fra due insiemi di permessi: le voci aggiunte e quelle tolte.
 * L'interruttore Pubblicazioni c'è solo se cambia: `pubblicazioni: true` fra
 * gli aggiunti quando si accende, fra i tolti quando si spegne. I permessi
 * dell'organizzazione non lo hanno: per loro il riepilogo resta quello di prima.
 */
function diffPermissions(before, after) {
	const minus = (a, b) => listOf(a).filter(item => !listOf(b).includes(item));
	const side = (from, to) => ({
		read: minus(to?.read, from?.read),
		domains: minus(to?.domains, from?.domains),
		credentials: minus(to?.credentials, from?.credentials),
		...(to?.pubblicazioni === true && from?.pubblicazioni !== true && { pubblicazioni: true })
	});
	return { aggiunti: side(before, after), tolti: side(after, before) };
}

module.exports = {
	NESSUN_REPOSITORY,
	LETTURA,
	NOMI_PERMESSI,
	PERMESSI_DI_PRIMA,
	PERMESSI_SPENTI,
	SCRITTURA,
	checkAgentPermissions,
	checkAgentPlugins,
	checkNonApplicati,
	checkPermissions,
	credentialContext,
	diffPermissions,
	folderContext,
	permessiOf,
	withOrgAccess
};
