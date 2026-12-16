"use strict";

const {
	RUOLI,
	atLeast,
	checkPassword,
	createLoginLimiter,
	hashPassword,
	hashToken,
	newToken,
	normalizeEmail,
	normalizeName,
	verifyPassword
} = require("../../lib/accesso");

const PASSWORD = "cavallo-batteria-graffetta";

describe("password", () => {
	it("l'hash verifica la password giusta e rifiuta quella sbagliata", async () => {
		const stored = await hashPassword(PASSWORD);
		expect(await verifyPassword(PASSWORD, stored)).toBe(true);
		expect(await verifyPassword("cavallo-batteria-graffettA", stored)).toBe(false);
		expect(await verifyPassword("", stored)).toBe(false);
		expect(await verifyPassword(undefined, stored)).toBe(false);
	});

	it("si salva come scrypt$16384$8$1$<sale>$<hash>, con un sale nuovo ogni volta", async () => {
		const stored = await hashPassword(PASSWORD);
		const parts = stored.split("$");
		expect(parts.slice(0, 4)).toStrictEqual(["scrypt", "16384", "8", "1"]);
		expect(Buffer.from(parts[4], "base64")).toHaveLength(16);
		expect(Buffer.from(parts[5], "base64")).toHaveLength(64);
		expect(parts).toHaveLength(6);
		expect(await hashPassword(PASSWORD)).not.toBe(stored);
	});

	it("un hash salvato illeggibile non verifica nulla", async () => {
		const stored = await hashPassword(PASSWORD);
		const [, , , , salt, hash] = stored.split("$");
		for (const broken of [
			"",
			null,
			"testo",
			`bcrypt$16384$8$1$${salt}$${hash}`,
			`scrypt$16384$8$1$${salt}`,
			`scrypt$16384$8$1$${salt}$${hash.slice(0, 20)}`,
			`scrypt$abc$8$1$${salt}$${hash}`,
			// Parametri fuori misura: non si calcolano.
			`scrypt$1073741824$8$1$${salt}$${hash}`
		])
			expect(await verifyPassword(PASSWORD, broken)).toBe(false);
	});

	it("checkPassword vuole da 12 a 200 caratteri", () => {
		expect(checkPassword("a".repeat(11))).toBe("La password deve avere almeno 12 caratteri");
		expect(checkPassword("a".repeat(12))).toBeNull();
		expect(checkPassword("a".repeat(200))).toBeNull();
		expect(checkPassword("a".repeat(201))).toBe("La password può avere al più 200 caratteri");
		expect(checkPassword(undefined)).toBe("La password deve avere almeno 12 caratteri");
		expect(checkPassword(123456789012)).toBe("La password deve avere almeno 12 caratteri");
	});
});

describe("email e nome", () => {
	it("l'email perde gli spazi ai lati e le maiuscole", () => {
		expect(normalizeEmail("  Marta.Rossi@Example.COM ")).toBe("marta.rossi@example.com");
	});

	it("un'email senza @, con due @, senza punto dopo o troppo lunga non vale", () => {
		for (const bad of [
			"",
			"   ",
			"marta",
			"marta@example",
			"marta@@example.com",
			"ma@rta@example.com",
			"marta @example.com",
			"marta@example.",
			"@example.com",
			`${"a".repeat(243)}@example.com`,
			undefined,
			42
		])
			expect(normalizeEmail(bad)).toBeNull();
		expect(normalizeEmail(`${"a".repeat(242)}@example.com`)).toHaveLength(254);
	});

	it("il nome comprime gli spazi e va da 1 a 60 caratteri", () => {
		expect(normalizeName("  Marta \n  Rossi ")).toBe("Marta Rossi");
		expect(normalizeName("   ")).toBeNull();
		expect(normalizeName("a".repeat(60))).toBe("a".repeat(60));
		expect(normalizeName("a".repeat(61))).toBeNull();
		expect(normalizeName(undefined)).toBeNull();
	});

	it("il nome non ha caratteri invisibili né di controllo", () => {
		// Zero-width, joiner, RLO, soft hyphen, word joiner: «Sofia» con uno
		// zero-width in fondo si leggerebbe come l'agente Sofia.
		for (const bad of [
			"Sofia\u200b",
			"So\u200dfia",
			"\u202eaifoS",
			"So\u00adfia",
			"So\u2060fia",
			"Sofia\u0007"
		])
			expect(normalizeName(bad)).toBeNull();
		expect(normalizeName("Zoë Café-Ñ")).toBe("Zoë Café-Ñ");
	});
});

describe("token", () => {
	it("ogni token è nuovo, 32 byte in base64url, e il suo hash è lo SHA-256 esadecimale", () => {
		const a = newToken();
		const b = newToken();
		expect(a.token).not.toBe(b.token);
		expect(a.hash).not.toBe(b.hash);
		expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(Buffer.from(a.token, "base64url")).toHaveLength(32);
		expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
		expect(hashToken(a.token)).toBe(a.hash);
	});
});

describe("ruoli", () => {
	it("lettore < membro < amministratore", () => {
		expect(RUOLI).toStrictEqual(["lettore", "membro", "amministratore"]);
		expect(atLeast("amministratore", "membro")).toBe(true);
		expect(atLeast("membro", "membro")).toBe(true);
		expect(atLeast("lettore", "membro")).toBe(false);
		expect(atLeast(undefined, "lettore")).toBe(false);
		expect(atLeast("proprietario", "lettore")).toBe(false);
		expect(atLeast("amministratore", "capo")).toBe(false);
	});
});

describe("limitatore dei tentativi", () => {
	const QUARTO_DORA = 15 * 60 * 1000;

	function limiter() {
		const clock = { t: 1_000_000 };
		return { clock, l: createLoginLimiter({ now: () => clock.t }) };
	}

	it("5 errori in 15 minuti bloccano quell'email, non le altre", () => {
		const { l } = limiter();
		for (let i = 0; i < 4; i++) l.failed("marta@example.com");
		expect(l.blocked("marta@example.com")).toBe(false);
		l.failed("marta@example.com");
		expect(l.blocked("marta@example.com")).toBe(true);
		expect(l.blocked("luca@example.com")).toBe(false);
	});

	it("dopo 15 minuti l'email è di nuovo libera", () => {
		const { clock, l } = limiter();
		for (let i = 0; i < 5; i++) l.failed("marta@example.com");
		clock.t += QUARTO_DORA - 1;
		expect(l.blocked("marta@example.com")).toBe(true);
		clock.t += 1;
		expect(l.blocked("marta@example.com")).toBe(false);
	});

	it("gli errori più vecchi di 15 minuti non contano", () => {
		const { clock, l } = limiter();
		for (let i = 0; i < 4; i++) l.failed("marta@example.com");
		clock.t += QUARTO_DORA;
		l.failed("marta@example.com");
		expect(l.blocked("marta@example.com")).toBe(false);
	});

	it("un accesso riuscito azzera gli errori", () => {
		const { l } = limiter();
		for (let i = 0; i < 4; i++) l.failed("marta@example.com");
		l.succeeded("marta@example.com");
		l.failed("marta@example.com");
		expect(l.blocked("marta@example.com")).toBe(false);
	});

	it("attempt prenota il tentativo: al più 5 in corso o sbagliati insieme", () => {
		const { l } = limiter();
		const prese = Array.from({ length: 8 }, () => l.attempt("marta@example.com"));
		expect(prese).toStrictEqual([true, true, true, true, true, false, false, false]);
		// Finiti male tutti e cinque: l'email è bloccata.
		for (let i = 0; i < 5; i++) l.failed("marta@example.com");
		expect(l.blocked("marta@example.com")).toBe(true);
		expect(l.attempt("marta@example.com")).toBe(false);
		expect(l.attempt("luca@example.com")).toBe(true);
	});

	it("un tentativo riuscito libera il suo posto e azzera gli errori", () => {
		const { l } = limiter();
		for (let i = 0; i < 4; i++) {
			expect(l.attempt("marta@example.com")).toBe(true);
			l.failed("marta@example.com");
		}
		// Il quinto, giusto, passa: le quattro password sbagliate non bloccano.
		expect(l.attempt("marta@example.com")).toBe(true);
		expect(l.blocked("marta@example.com")).toBe(false);
		l.succeeded("marta@example.com");
		for (let i = 0; i < 5; i++) expect(l.attempt("marta@example.com")).toBe(true);
		expect(l.attempt("marta@example.com")).toBe(false);
	});

	it("le email ricordate non superano il tetto: si dimenticano le più vecchie", () => {
		const { clock, l } = createLoginLimiterWithClock({ max: 3 });
		for (const email of ["a@x.it", "b@x.it", "c@x.it"]) {
			l.attempt(email);
			l.failed(email);
		}
		expect(l.size()).toBe(3);
		clock.t += 1;
		l.attempt("d@x.it");
		expect(l.size()).toBe(3);
		// Scadute, se ne vanno tutte alla prossima email nuova.
		clock.t += QUARTO_DORA;
		l.attempt("e@x.it");
		expect(l.size()).toBeLessThanOrEqual(2);
	});

	function createLoginLimiterWithClock(options) {
		const clock = { t: 1_000_000 };
		return { clock, l: createLoginLimiter({ now: () => clock.t, ...options }) };
	}
});
