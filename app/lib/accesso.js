"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);

// Le regole dell'accesso: password, email e nomi, token delle sessioni e degli
// inviti, ruoli e tentativi sbagliati. Il servizio accesso le applica.

// scrypt con N=16384, r=8, p=1 e una chiave di 64 byte: 16 MiB di memoria e
// qualche decina di millisecondi per ogni password.
const SCRYPT = { N: 16384, r: 8, p: 1 };
const SALT_BYTES = 16;
const KEY_BYTES = 64;
// Un hash salvato con parametri diversi si verifica con i suoi, ma non oltre
// questo costo (N·r·p) né oltre questa memoria: un valore scritto a mano nel
// database non blocca il server.
const MAX_COST = 2 ** 20;
const MAX_MEM = 64 * 1024 * 1024;

const PASSWORD_MIN = 12;
const PASSWORD_MAX = 200;
const EMAIL_MAX = 254;
const NAME_MAX = 60;

// Una sessione scade dopo 30 giorni senza uso; l'uso si scrive al più una
// volta al minuto.
const SESSIONE_MAX_INATTIVA = 30 * 24 * 60 * 60 * 1000;
const SESSIONE_USO_OGNI = 60 * 1000;

// Un invito o un link della password vale 7 giorni, e una volta sola.
const INVITO_DURATA = 7 * 24 * 60 * 60 * 1000;

// Cinque password sbagliate per la stessa email in 15 minuti la bloccano per 15 minuti.
const TENTATIVI_MAX = 5;
const TENTATIVI_FINESTRA = 15 * 60 * 1000;
const BLOCCO = 15 * 60 * 1000;
// Le email ricordate dal limitatore, al più: ognuna occupa meno di 1 KB.
const TENTATIVI_EMAIL_MAX = 10_000;

const RUOLI = ["lettore", "membro", "amministratore"];

// I messaggi fissi.
const ACCEDI = "Accedi per continuare";
const PERMESSI = "Non hai i permessi per questa azione";
const LOGIN_ERRATO = "Email o password non corretti";
const LINK_SCADUTO = "Questo link non vale più";
const EMAIL_NON_VALIDA = "Scrivi un'email valida";
const NOME_NON_VALIDO = "Scrivi un nome da 1 a 60 caratteri";

// Spazi e caratteri di controllo non stanno in un'email.
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;
// Nei nomi niente caratteri di controllo né invisibili (zero-width, RLO, BOM…):
// «Sofia» con uno zero-width in fondo si leggerebbe come l'agente Sofia.
const CONTROLLO = /[\p{Cc}\p{Cf}]/u;

const length = text => Array.from(text).length;

// La stessa password scritta con tastiere diverse (è composta o e + accento)
// dà lo stesso hash.
const passwordBytes = pw => Buffer.from(pw.normalize("NFC"), "utf8");

/** L'hash da salvare: `scrypt$N$r$p$<sale base64>$<hash base64>`. */
async function hashPassword(pw) {
	if (typeof pw !== "string") throw new TypeError("La password deve essere un testo");
	const salt = crypto.randomBytes(SALT_BYTES);
	const key = await scrypt(passwordBytes(pw), salt, KEY_BYTES, { ...SCRYPT, maxmem: MAX_MEM });
	const { N, r, p } = SCRYPT;
	return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

// I parametri di un hash salvato, o null se non è leggibile o costa troppo.
function parseHash(stored) {
	if (typeof stored !== "string") return null;
	const parts = stored.split("$");
	if (parts.length !== 6 || parts[0] !== "scrypt") return null;
	if (!parts.slice(1, 4).every(n => /^[1-9][0-9]{0,9}$/.test(n))) return null;
	const [N, r, p] = parts.slice(1, 4).map(Number);
	// N è una potenza di 2 maggiore di 1.
	if (N < 2 || (N & (N - 1)) !== 0 || N * r * p > MAX_COST) return null;
	const salt = Buffer.from(parts[4], "base64");
	const key = Buffer.from(parts[5], "base64");
	if (salt.length < SALT_BYTES || key.length !== KEY_BYTES) return null;
	return { N, r, p, salt, key };
}

/** La password combacia con l'hash salvato? Il confronto è a tempo costante. */
async function verifyPassword(pw, stored) {
	if (typeof pw !== "string") return false;
	const parsed = parseHash(stored);
	if (!parsed) return false;
	const { N, r, p, salt, key } = parsed;
	let given;
	try {
		given = await scrypt(passwordBytes(pw), salt, key.length, { N, r, p, maxmem: MAX_MEM });
	} catch {
		return false;
	}
	return crypto.timingSafeEqual(given, key);
}

/** Il messaggio d'errore di una password nuova, o null se va bene. */
function checkPassword(pw) {
	if (typeof pw !== "string" || length(pw) < PASSWORD_MIN)
		return `La password deve avere almeno ${PASSWORD_MIN} caratteri`;
	if (length(pw) > PASSWORD_MAX) return `La password può avere al più ${PASSWORD_MAX} caratteri`;
	return null;
}

/** L'email in minuscolo e senza spazi ai lati, o null se non è un'email. */
function normalizeEmail(text) {
	if (typeof text !== "string") return null;
	// La lunghezza prima di tutto: un testo enorme non si copia in minuscolo.
	const trimmed = text.trim();
	if (trimmed.length > EMAIL_MAX) return null;
	const email = trimmed.toLowerCase();
	return EMAIL.test(email) ? email : null;
}

/** Il nome con gli spazi compressi, da 1 a 60 caratteri, o null. */
function normalizeName(text) {
	if (typeof text !== "string") return null;
	const name = text.replace(/\s+/g, " ").trim();
	if (!name || length(name) > NAME_MAX || CONTROLLO.test(name)) return null;
	return name;
}

/** Lo SHA-256 esadecimale di un token: nel database c'è solo questo. */
function hashToken(token) {
	return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/** Un token nuovo: 32 byte casuali in base64url, e il suo hash. */
function newToken() {
	const token = crypto.randomBytes(32).toString("base64url");
	return { token, hash: hashToken(token) };
}

/**
 * Due segreti uguali? Si confrontano i loro SHA-256, sempre lunghi uguali: la
 * risposta non dice né quanti caratteri erano giusti né quanto è lungo il segreto.
 */
function sameSecret(given, secret) {
	if (typeof given !== "string" || typeof secret !== "string" || !secret) return false;
	const digest = text => crypto.createHash("sha256").update(text).digest();
	return crypto.timingSafeEqual(digest(given), digest(secret));
}

/** Il ruolo arriva almeno al minimo? Un ruolo sconosciuto non arriva a nulla. */
function atLeast(ruolo, minimo) {
	const have = RUOLI.indexOf(ruolo);
	const need = RUOLI.indexOf(minimo);
	return have >= 0 && need >= 0 && have >= need;
}

/**
 * I tentativi per email, in memoria: con TENTATIVI_MAX errori in
 * TENTATIVI_FINESTRA l'email resta bloccata per BLOCCO. Gli errori durante il
 * blocco non lo allungano.
 *
 * `attempt` prenota il tentativo prima di verificare la password, e lo nega
 * quando l'email è bloccata o quando i tentativi in corso più gli errori recenti
 * arrivano già a TENTATIVI_MAX: anche con cento richieste insieme si verificano
 * al più cinque password per email. Ogni tentativo prenotato finisce con
 * `failed` (diventa un errore) o con `succeeded` (azzera gli errori).
 *
 * Al più `max` email ricordate: alla prima nuova oltre il tetto si tolgono
 * quelle scadute e, se non basta, le più vecchie. `now` e `max` si passano
 * nelle prove.
 */
function createLoginLimiter({ now = Date.now, max = TENTATIVI_EMAIL_MAX } = {}) {
	// email → { errori: [istanti], inCorso: tentativi prenotati, fino: fine del blocco }
	const emails = new Map();

	const expired = (entry, t) =>
		entry.inCorso === 0 &&
		entry.fino <= t &&
		entry.errori.every(e => t - e >= TENTATIVI_FINESTRA);

	// La voce dell'email, creata se manca facendo posto sotto il tetto.
	function entryOf(email, t) {
		let entry = emails.get(email);
		if (entry) return entry;
		if (emails.size >= max) {
			for (const [key, old] of emails) if (expired(old, t)) emails.delete(key);
			// Le chiavi di una Map stanno nell'ordine di inserimento.
			for (const key of emails.keys()) {
				if (emails.size < max) break;
				emails.delete(key);
			}
		}
		entry = { errori: [], inCorso: 0, fino: 0 };
		emails.set(email, entry);
		return entry;
	}

	return {
		blocked(email) {
			const entry = emails.get(email);
			return Boolean(entry && entry.fino > now());
		},

		attempt(email) {
			const t = now();
			const current = emails.get(email);
			if (current && current.fino > t) return false;
			const entry = current ?? entryOf(email, t);
			entry.errori = entry.errori.filter(e => t - e < TENTATIVI_FINESTRA);
			if (entry.errori.length + entry.inCorso >= TENTATIVI_MAX) return false;
			entry.inCorso++;
			return true;
		},

		failed(email) {
			const t = now();
			const entry = entryOf(email, t);
			if (entry.inCorso > 0) entry.inCorso--;
			if (entry.fino > t) return;
			entry.errori = entry.errori.filter(e => t - e < TENTATIVI_FINESTRA);
			entry.errori.push(t);
			if (entry.errori.length >= TENTATIVI_MAX) {
				entry.fino = t + BLOCCO;
				entry.errori = [];
			}
		},

		succeeded(email) {
			const entry = emails.get(email);
			if (!entry) return;
			if (entry.inCorso > 0) entry.inCorso--;
			entry.errori = [];
			entry.fino = 0;
			if (entry.inCorso === 0) emails.delete(email);
		},

		/** Quante email ricorda. */
		size() {
			return emails.size;
		}
	};
}

/** Il percorso del link di un invito o della password: il token sta solo qui. */
function invitoPath(token) {
	return `/invito/${token}`;
}

/** Quello che dell'utente esce dal servizio: mai la password. */
function publicUser(row) {
	return {
		id: row.id,
		nome: row.nome,
		email: row.email,
		proprietario: Boolean(row.proprietario)
	};
}

module.exports = {
	hashPassword,
	verifyPassword,
	checkPassword,
	normalizeEmail,
	normalizeName,
	newToken,
	hashToken,
	sameSecret,
	RUOLI,
	atLeast,
	createLoginLimiter,
	publicUser,
	invitoPath,
	INVITO_DURATA,
	SESSIONE_MAX_INATTIVA,
	SESSIONE_USO_OGNI,
	ACCEDI,
	PERMESSI,
	LOGIN_ERRATO,
	LINK_SCADUTO,
	EMAIL_NON_VALIDA,
	NOME_NON_VALIDO,
	EMAIL_MAX,
	PASSWORD_MAX
};
