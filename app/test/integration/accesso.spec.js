"use strict";

const { execFile } = require("node:child_process");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg, seedUser } = require("../helpers/seed");

// Prima di caricare i servizi: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-accesso-");
const services = dbServices();
const { hashToken } = require("../../lib/accesso");
const { WorkflowError } = require("../../lib/workflow");

const GIORNO = 24 * 60 * 60 * 1000;
const PERMESSI = "Non hai i permessi per questa azione";
const LOGIN_ERRATO = "Email o password non corretti";
const LINK_SCADUTO = "Questo link non vale più";
const NOME_DI_AGENTE = "C'è già un agente con questo nome: scegline un altro";
const GIA_ISCRITTO = "È già nell'organizzazione: cambia il ruolo da Persone";
const ALTRO_ACCOUNT = "Questo invito è per un altro account";
const SCRIPT = path.join(__dirname, "..", "..", "scripts", "reimposta-password.js");
const OWNER = {
	nome: "Alessandro Magri",
	email: " Alessandro@Example.com ",
	password: "una-password-lunga"
};

let broker;
// Gli eventi ai.accesso.changed emessi dal servizio.
let changed;

const call = (action, params, opts) => broker.call(action, params, opts);

const listener = {
	name: "ascolto",
	events: {
		"ai.accesso.changed"(ctx) {
			changed.push(ctx.params);
		}
	}
};

async function startBroker() {
	broker = new ServiceBroker({ logger: false });
	for (const service of [...services, listener]) broker.createService(service);
	await broker.start();
}

async function setup(params = OWNER) {
	const codice = await call("accesso.codiceAvvio");
	return call("accesso.creaProprietario", { codice, ...params });
}

// Il rifiuto di una chiamata, con il suo stato e il suo messaggio.
async function refusal(promise) {
	const err = await promise.then(
		() => null,
		e => e
	);
	expect(err).toBeInstanceOf(WorkflowError);
	return { status: err.status, message: err.message };
}

const sessionRow = async token => {
	const [row] = await call("db-sessioni.find", { query: { id: hashToken(token) } });
	return row ?? null;
};

beforeEach(async () => {
	changed = [];
	await startBroker();
});

afterEach(async () => {
	await broker.stop();
	broker = null;
	data.reset();
	delete process.env.AI_COMPANY_CODICE_AVVIO;
});

afterAll(() => data.restore());

describe("proprietario", () => {
	it("senza utenti c'è un codice di 32 esadecimali e nessun proprietario", async () => {
		expect(await call("accesso.stato")).toStrictEqual({ proprietario: false });
		expect(await call("accesso.codiceAvvio")).toMatch(/^[0-9a-f]{32}$/);
	});

	it("con il codice giusto crea il proprietario e la sua sessione", async () => {
		const { token, utente } = await setup();
		expect(Object.keys(utente).sort()).toStrictEqual(["email", "id", "nome", "proprietario"]);
		expect(utente).toMatchObject({
			nome: "Alessandro Magri",
			email: "alessandro@example.com",
			proprietario: true
		});

		await seedOrg(call, { id: "qrevely", name: "QRevely", agents: [] });
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		expect(await call("accesso.sessione", { token })).toStrictEqual({
			utente,
			ruoli: { altra: "amministratore", qrevely: "amministratore" }
		});
		expect(await call("accesso.stato")).toStrictEqual({ proprietario: true });

		// Nel database la password è un hash scrypt e la sessione è lo SHA-256 del token.
		const [row] = await call("db-utenti.find", {
			query: { id: utente.id },
			fields: ["password"]
		});
		expect(row.password).toMatch(/^scrypt\$16384\$8\$1\$/);
		expect(await sessionRow(token)).toMatchObject({ utenteId: utente.id });
		// Le letture normali della tabella non danno la password.
		const [plain] = await call("db-utenti.find", { query: { id: utente.id } });
		expect(plain.password).toBeUndefined();
	});

	it("con un utente il codice non vale più, ripresentato o no", async () => {
		const codice = await call("accesso.codiceAvvio");
		await call("accesso.creaProprietario", { codice, ...OWNER });
		expect(await call("accesso.codiceAvvio")).toBeNull();
		expect(
			await refusal(
				call("accesso.creaProprietario", { codice, ...OWNER, email: "altro@example.com" })
			)
		).toStrictEqual({ status: 403, message: PERMESSI });
		expect(await call("db-utenti.count", {})).toBe(1);
	});

	it("un codice sbagliato, vuoto o mancante non crea nulla", async () => {
		const codice = await call("accesso.codiceAvvio");
		const altro = codice.replace(/^./, c => (c === "0" ? "1" : "0"));
		for (const bad of [altro, codice.slice(0, 31), "", undefined, 42, [codice]])
			expect(
				await refusal(call("accesso.creaProprietario", { ...OWNER, codice: bad }))
			).toStrictEqual({ status: 403, message: PERMESSI });
		expect(await call("db-utenti.count", {})).toBe(0);
		// Un tentativo sbagliato non brucia il codice.
		expect(await call("accesso.codiceAvvio")).toBe(codice);
	});

	it("con un utente già nel database il codice non vale, anche dopo un riavvio", async () => {
		await seedUser(call, { proprietario: false });
		await broker.stop();
		await startBroker();
		expect(await call("accesso.codiceAvvio")).toBeNull();
		expect(await call("accesso.stato")).toStrictEqual({ proprietario: true });
	});

	it("i dati sbagliati del proprietario danno 400 e non bruciano il codice", async () => {
		const codice = await call("accesso.codiceAvvio");
		expect(
			await refusal(call("accesso.creaProprietario", { codice, ...OWNER, password: "corta" }))
		).toStrictEqual({ status: 400, message: "La password deve avere almeno 12 caratteri" });
		expect(
			(await refusal(call("accesso.creaProprietario", { codice, ...OWNER, email: "x" })))
				.status
		).toBe(400);
		expect(
			(await refusal(call("accesso.creaProprietario", { codice, ...OWNER, nome: " " })))
				.status
		).toBe(400);
		expect(await call("db-utenti.count", {})).toBe(0);
		expect(await call("accesso.codiceAvvio")).toBe(codice);
	});

	it("due richieste insieme creano un solo proprietario", async () => {
		const codice = await call("accesso.codiceAvvio");
		const results = await Promise.allSettled([
			call("accesso.creaProprietario", { codice, ...OWNER }),
			call("accesso.creaProprietario", { codice, ...OWNER, email: "secondo@example.com" })
		]);
		expect(results.map(r => r.status).sort()).toStrictEqual(["fulfilled", "rejected"]);
		expect(results.find(r => r.status === "rejected").reason.status).toBe(403);
		expect(await call("db-utenti.count", {})).toBe(1);
	});

	it("il codice può venire da AI_COMPANY_CODICE_AVVIO", async () => {
		await broker.stop();
		process.env.AI_COMPANY_CODICE_AVVIO = "c0dice-di-electron-c0dice-di-electron";
		await startBroker();
		expect(await call("accesso.codiceAvvio")).toBe("c0dice-di-electron-c0dice-di-electron");
		await setup();
		expect(await call("db-utenti.count", {})).toBe(1);
	});

	it("un AI_COMPANY_CODICE_AVVIO più corto di 32 caratteri ferma l'avvio", async () => {
		await broker.stop();
		process.env.AI_COMPANY_CODICE_AVVIO = "1234";
		const other = new ServiceBroker({ logger: false });
		expect(() => {
			for (const service of services) other.createService(service);
		}).toThrow("AI_COMPANY_CODICE_AVVIO");
		// Il broker di afterEach.
		broker = { stop: () => other.stop() };
	});
});

describe("entrare e uscire", () => {
	it("con email e password giuste dà una sessione nuova", async () => {
		const { utente } = await setup();
		const { token, utente: entrato } = await call("accesso.entra", {
			email: "ALESSANDRO@example.com ",
			password: OWNER.password
		});
		expect(entrato).toStrictEqual(utente);
		expect((await call("accesso.sessione", { token })).utente).toStrictEqual(utente);
	});

	it("l'hash esca è pronto all'avvio: il primo accesso con un'email che non c'è non dura di più", async () => {
		const accesso = broker.getLocalService("accesso");
		expect(accesso.decoyHash).toBeDefined();
		expect(await accesso.decoyHash).toMatch(/^scrypt\$16384\$8\$1\$/);
	});

	it("password sbagliata, email inesistente o illeggibile: lo stesso messaggio", async () => {
		await setup();
		for (const params of [
			{ email: OWNER.email, password: "un'altra-password" },
			{ email: "nessuno@example.com", password: OWNER.password },
			{ email: "non un'email", password: OWNER.password },
			{ email: OWNER.email },
			{}
		])
			expect(await refusal(call("accesso.entra", params))).toStrictEqual({
				status: 401,
				message: LOGIN_ERRATO
			});
	});

	it("dopo cinque password sbagliate l'email è bloccata anche con quella giusta", async () => {
		await setup();
		for (let i = 0; i < 6; i++)
			expect(
				(
					await refusal(
						call("accesso.entra", {
							email: OWNER.email,
							password: `sbagliata-${i}-xxxx`
						})
					)
				).message
			).toBe(LOGIN_ERRATO);
		expect(
			await refusal(call("accesso.entra", { email: OWNER.email, password: OWNER.password }))
		).toStrictEqual({ status: 401, message: LOGIN_ERRATO });
	});

	it("quattro password sbagliate e poi quella giusta: si entra", async () => {
		await setup();
		for (let i = 0; i < 4; i++)
			await refusal(
				call("accesso.entra", { email: OWNER.email, password: `sbagliata-${i}-xxxx` })
			);
		const { token } = await call("accesso.entra", {
			email: OWNER.email,
			password: OWNER.password
		});
		expect(await call("accesso.sessione", { token })).not.toBeNull();
	});

	it("trenta password sbagliate insieme e poi quella giusta: cinque verifiche, nessuna sessione", async () => {
		await setup();
		const service = broker.getLocalService("accesso");
		const verify = service.verifyLogin;
		let verifiche = 0;
		service.verifyLogin = (...args) => {
			verifiche++;
			return verify(...args);
		};
		const sessioni = await call("db-sessioni.count", {});
		// Le richieste partono nell'ordine dell'elenco: le prime cinque prendono i
		// cinque posti e si verificano; dalla sesta, giusta compresa, il rifiuto
		// arriva senza guardare la password.
		const results = await Promise.allSettled([
			...Array.from({ length: 30 }, (_, i) =>
				call("accesso.entra", { email: OWNER.email, password: `sbagliata-${i}-xxxx` })
			),
			call("accesso.entra", { email: OWNER.email, password: OWNER.password })
		]);
		expect(results.every(r => r.status === "rejected")).toBe(true);
		expect(new Set(results.map(r => r.reason.message))).toStrictEqual(new Set([LOGIN_ERRATO]));
		expect(results.every(r => r.reason.status === 401)).toBe(true);
		expect(verifiche).toBe(5);
		expect(await call("db-sessioni.count", {})).toBe(sessioni);
		// Le cinque sbagliate hanno bloccato l'email.
		await refusal(call("accesso.entra", { email: OWNER.email, password: OWNER.password }));
		expect(verifiche).toBe(5);
	});

	it("un'email illeggibile o enorme non arriva al limitatore e non si verifica", async () => {
		await setup();
		const service = broker.getLocalService("accesso");
		const verify = service.verifyLogin;
		let verifiche = 0;
		service.verifyLogin = (...args) => {
			verifiche++;
			return verify(...args);
		};
		const prima = service.limiter.size();
		for (const email of [
			"a".repeat(1024 * 1024),
			`${"a".repeat(1024 * 1024)}@example.com`,
			"x",
			42
		])
			expect(
				await refusal(call("accesso.entra", { email, password: OWNER.password }))
			).toStrictEqual({ status: 401, message: LOGIN_ERRATO });
		// Nemmeno una password più lunga di quelle ammesse si verifica.
		expect(
			await refusal(
				call("accesso.entra", { email: OWNER.email, password: "a".repeat(1024 * 1024) })
			)
		).toStrictEqual({ status: 401, message: LOGIN_ERRATO });
		expect(service.limiter.size()).toBe(prima);
		expect(verifiche).toBe(0);
	});

	it("un utente disattivato non entra e la sua sessione non vale", async () => {
		const { token, utente } = await setup();
		await call("db-utenti.update", { id: utente.id, attivo: false });
		expect(await call("accesso.sessione", { token })).toBeNull();
		expect(
			(await refusal(call("accesso.entra", { email: OWNER.email, password: OWNER.password })))
				.message
		).toBe(LOGIN_ERRATO);
	});

	it("esci chiude la sessione: il suo token non vale più", async () => {
		const { token, utente } = await setup();
		await call("accesso.esci", { token });
		expect(await call("accesso.sessione", { token })).toBeNull();
		expect(await sessionRow(token)).toBeNull();
		expect(changed).toStrictEqual([{ utenteId: utente.id }]);
		// Un token sconosciuto o mancante non fa nulla.
		await call("accesso.esci", { token: "sconosciuto" });
		await call("accesso.esci", {});
		expect(changed).toHaveLength(1);
	});

	it("esciOvunque chiude tutte le sessioni dell'utente, non quelle degli altri", async () => {
		const { token, utente } = await setup();
		const other = await call("accesso.entra", { email: OWNER.email, password: OWNER.password });
		const marta = await seedUser(call, {
			email: "marta@example.com",
			password: "password-di-marta"
		});
		const martaSession = await call("accesso.entra", {
			email: "marta@example.com",
			password: "password-di-marta"
		});
		await call("accesso.esciOvunque", { utenteId: utente.id });
		expect(await call("accesso.sessione", { token })).toBeNull();
		expect(await call("accesso.sessione", { token: other.token })).toBeNull();
		expect(
			(await call("accesso.sessione", { token: martaSession.token })).utente
		).toStrictEqual(marta);
		expect(changed).toStrictEqual([{ utenteId: utente.id }]);
	});

	it("un token mancante, sconosciuto o non di testo non è una sessione", async () => {
		await setup();
		for (const token of [undefined, "", "abc", 42, ["x"]])
			expect(await call("accesso.sessione", { token })).toBeNull();
	});
});

describe("sessione", () => {
	it("dopo 30 giorni senza uso non vale più", async () => {
		const { token } = await setup();
		await call("db-sessioni.update", {
			id: hashToken(token),
			usataAt: Date.now() - 31 * GIORNO
		});
		expect(await call("accesso.sessione", { token })).toBeNull();
		expect(await sessionRow(token)).toBeNull();
	});

	it("usataAt si aggiorna al più una volta al minuto", async () => {
		const { token } = await setup();
		const recent = Date.now() - 10_000;
		await call("db-sessioni.update", { id: hashToken(token), usataAt: recent });
		await call("accesso.sessione", { token });
		expect((await sessionRow(token)).usataAt).toBe(recent);

		const old = Date.now() - 29 * GIORNO;
		await call("db-sessioni.update", { id: hashToken(token), usataAt: old });
		const before = Date.now();
		expect(await call("accesso.sessione", { token })).not.toBeNull();
		expect((await sessionRow(token)).usataAt).toBeGreaterThanOrEqual(before);
	});

	it("chi non è proprietario ha i ruoli delle sue iscrizioni, di organizzazioni che esistono", async () => {
		await setup();
		await seedOrg(call, { id: "qrevely", name: "QRevely", agents: [] });
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		const marta = await seedUser(call, {
			email: "marta@example.com",
			password: "password-di-marta"
		});
		for (const [orgId, ruolo] of [
			["qrevely", "membro"],
			["tolta", "amministratore"]
		])
			await call("db-iscrizioni.create", {
				orgId,
				utenteId: marta.id,
				ruolo,
				createdAt: Date.now()
			});
		const { token } = await call("accesso.entra", {
			email: "marta@example.com",
			password: "password-di-marta"
		});
		expect(await call("accesso.sessione", { token })).toStrictEqual({
			utente: { ...marta, proprietario: false },
			ruoli: { qrevely: "membro" }
		});
	});
});

describe("account", () => {
	it("cambiaPassword chiude le altre sessioni e lascia quella corrente", async () => {
		const { token: first, utente } = await setup();
		const current = await call("accesso.entra", {
			email: OWNER.email,
			password: OWNER.password
		});
		const nuova = "un'altra-password-lunga";
		await call("accesso.cambiaPassword", {
			utenteId: utente.id,
			attuale: OWNER.password,
			nuova,
			tokenCorrente: current.token
		});
		expect(await call("accesso.sessione", { token: first })).toBeNull();
		expect((await call("accesso.sessione", { token: current.token })).utente).toStrictEqual(
			utente
		);
		expect(changed).toStrictEqual([{ utenteId: utente.id }]);

		expect(
			(await refusal(call("accesso.entra", { email: OWNER.email, password: OWNER.password })))
				.message
		).toBe(LOGIN_ERRATO);
		expect(
			(await call("accesso.entra", { email: OWNER.email, password: nuova })).utente
		).toStrictEqual(utente);
	});

	it("cambiaPassword vuole la password attuale giusta e una nuova valida", async () => {
		const { token, utente } = await setup();
		expect(
			await refusal(
				call("accesso.cambiaPassword", {
					utenteId: utente.id,
					attuale: "non-è-questa-password",
					nuova: "un'altra-password-lunga",
					tokenCorrente: token
				})
			)
		).toStrictEqual({ status: 400, message: "La password attuale non è corretta" });
		expect(
			await refusal(
				call("accesso.cambiaPassword", {
					utenteId: utente.id,
					attuale: OWNER.password,
					nuova: "corta",
					tokenCorrente: token
				})
			)
		).toStrictEqual({ status: 400, message: "La password deve avere almeno 12 caratteri" });
		expect(await call("accesso.sessione", { token })).not.toBeNull();
		expect(changed).toStrictEqual([]);
	});

	it("cambiaNome comprime gli spazi e rifiuta un nome vuoto o troppo lungo", async () => {
		const { token, utente } = await setup();
		expect(
			await call("accesso.cambiaNome", { utenteId: utente.id, nome: "  Ale   Magri " })
		).toStrictEqual({ ...utente, nome: "Ale Magri" });
		expect((await call("accesso.sessione", { token })).utente.nome).toBe("Ale Magri");
		for (const nome of ["  ", "a".repeat(61), undefined])
			expect(
				(await refusal(call("accesso.cambiaNome", { utenteId: utente.id, nome }))).status
			).toBe(400);
	});
});

describe("nomi e agenti", () => {
	it("il proprietario non prende il nome di un agente di nessuna organizzazione", async () => {
		await seedOrg(call, { id: "qrevely", name: "QRevely" });
		expect(await refusal(setup({ ...OWNER, nome: "  SOFIA " }))).toStrictEqual({
			status: 409,
			message: NOME_DI_AGENTE
		});
		expect(await call("db-utenti.count", {})).toBe(0);
		await setup();
	});

	it("cambiaNome rifiuta il nome di un agente delle organizzazioni dell'utente", async () => {
		const { utente } = await setup();
		await seedOrg(call, { id: "qrevely", name: "QRevely" });
		await seedOrg(call, { id: "altra", name: "Altra", agents: [{ nome: "Bruno" }] });
		// Il proprietario è in tutte.
		for (const nome of ["sofia", "BRUNO"])
			expect(
				await refusal(call("accesso.cambiaNome", { utenteId: utente.id, nome }))
			).toStrictEqual({ status: 409, message: NOME_DI_AGENTE });

		const marta = await seedUser(call);
		await call("db-iscrizioni.create", {
			orgId: "qrevely",
			utenteId: marta.id,
			ruolo: "membro",
			createdAt: Date.now()
		});
		expect(
			await refusal(call("accesso.cambiaNome", { utenteId: marta.id, nome: "Sofia" }))
		).toStrictEqual({ status: 409, message: NOME_DI_AGENTE });
		// Bruno è un agente di un'organizzazione dove Marta non è.
		expect(
			await call("accesso.cambiaNome", { utenteId: marta.id, nome: "Bruno" })
		).toMatchObject({ nome: "Bruno" });
	});
});

// Il proprietario e qrevely con l'agente Sofia.
async function withOrg() {
	const owner = await setup();
	await seedOrg(call, { id: "qrevely", name: "QRevely" });
	return owner;
}

const tokenOf = link => link.replace(/^\/invito\//, "");

async function invite(owner, params = {}) {
	const { link, scade } = await call("accesso.invita", {
		orgId: "qrevely",
		email: "marta@example.com",
		ruolo: "membro",
		daUtenteId: owner.utente.id,
		...params
	});
	return { token: tokenOf(link), link, scade };
}

const MARTA = { nome: "Marta", password: "password-di-marta" };

describe("inviti", () => {
	it("invita dà un link di sette giorni; nel database c'è solo l'hash del token", async () => {
		const owner = await withOrg();
		const before = Date.now();
		const { link, token, scade } = await invite(owner, { email: " Marta@Example.com " });
		expect(link).toMatch(/^\/invito\/[A-Za-z0-9_-]{43}$/);
		expect(scade).toBeGreaterThanOrEqual(before + 7 * GIORNO);
		expect(scade).toBeLessThanOrEqual(Date.now() + 7 * GIORNO);
		const rows = await call("db-inviti.find", {});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: hashToken(token),
			tipo: "invito",
			orgId: "qrevely",
			email: "marta@example.com",
			ruolo: "membro",
			creatoDa: owner.utente.id,
			scade,
			usato: false
		});
		expect(JSON.stringify(rows)).not.toContain(token);
		expect(await call("accesso.invito", { token })).toStrictEqual({
			tipo: "invito",
			orgNome: "QRevely",
			email: "marta@example.com",
			ruolo: "membro",
			account: false
		});
	});

	it("invita rifiuta ruolo, email e organizzazione sbagliati", async () => {
		const owner = await withOrg();
		expect((await refusal(invite(owner, { ruolo: "capo" }))).status).toBe(400);
		expect((await refusal(invite(owner, { email: "x" }))).status).toBe(400);
		expect((await refusal(invite(owner, { orgId: "nessuna" }))).status).toBe(404);
		expect((await refusal(invite(owner, { orgId: undefined }))).status).toBe(404);
		expect(await call("db-inviti.count", {})).toBe(0);
	});

	it("un nuovo utente accetta con nome e password ed entra con il ruolo dell'invito", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		const accepted = await call("accesso.accetta", {
			token,
			nome: "  Marta   R ",
			...{ password: MARTA.password }
		});
		expect(accepted.utente).toMatchObject({
			nome: "Marta R",
			email: "marta@example.com",
			proprietario: false
		});
		expect(await call("accesso.sessione", { token: accepted.token })).toStrictEqual({
			utente: accepted.utente,
			ruoli: { qrevely: "membro" }
		});
		expect(changed).toContainEqual({ utenteId: accepted.utente.id, orgId: "qrevely" });
		// La sua password vale per entrare; il link non vale più.
		await call("accesso.entra", { email: "marta@example.com", password: MARTA.password });
		expect(await refusal(call("accesso.invito", { token }))).toStrictEqual({
			status: 410,
			message: LINK_SCADUTO
		});
		expect(
			await refusal(
				call("accesso.accetta", { token, nome: "Altra", password: MARTA.password })
			)
		).toStrictEqual({ status: 410, message: LINK_SCADUTO });
	});

	it("senza account servono nome e password; un rifiuto non brucia il link", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		for (const params of [
			{ password: MARTA.password },
			{ nome: "Marta" },
			{ nome: "Marta", password: "corta" }
		])
			expect((await refusal(call("accesso.accetta", { token, ...params }))).status).toBe(400);
		expect(await call("db-utenti.count", {})).toBe(1);
		expect(await call("db-iscrizioni.count", {})).toBe(0);
		await call("accesso.accetta", { token, ...MARTA });
	});

	it("il nome di un agente dell'organizzazione non si prende", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		expect(
			await refusal(
				call("accesso.accetta", { token, nome: " sofia ", password: MARTA.password })
			)
		).toStrictEqual({ status: 409, message: NOME_DI_AGENTE });
		expect(await call("db-utenti.count", {})).toBe(1);
		expect((await call("accesso.accetta", { token, ...MARTA })).utente.nome).toBe("Marta");
	});

	// Marta ha già l'account ed è amministratrice di «altra»; l'invito è per qrevely.
	async function withAccount(ruolo = "lettore") {
		const owner = await withOrg();
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		const marta = await seedUser(call);
		await call("db-iscrizioni.create", {
			orgId: "altra",
			utenteId: marta.id,
			ruolo: "amministratore",
			createdAt: Date.now()
		});
		const { token } = await invite(owner, { ruolo });
		return { owner, marta, token };
	}

	// Il link è ancora buono e Marta non è entrata in qrevely né ha sessioni.
	async function untouched(marta, token) {
		expect((await call("accesso.invito", { token })).account).toBe(true);
		expect(await call("db-iscrizioni.count", { query: { orgId: "qrevely" } })).toBe(0);
		expect(await call("db-sessioni.count", { query: { utenteId: marta.id } })).toBe(0);
	}

	it("chi ha già l'account non entra con il solo token né con una password sbagliata", async () => {
		const { marta, token } = await withAccount();
		for (const params of [
			{},
			{ password: "una-password-diversa" },
			{ password: 42 },
			{ password: "a".repeat(1024 * 1024) }
		])
			expect(await refusal(call("accesso.accetta", { token, ...params }))).toStrictEqual({
				status: 401,
				message: LOGIN_ERRATO
			});
		await untouched(marta, token);
		expect(changed).toStrictEqual([]);
	});

	it("chi ha già l'account accetta con la sua password; password e nome non cambiano", async () => {
		const { marta, token } = await withAccount();
		const accepted = await call("accesso.accetta", {
			token,
			password: MARTA.password,
			nome: "Un altro nome"
		});
		expect(accepted.utente).toStrictEqual(marta);
		expect(await call("accesso.sessione", { token: accepted.token })).toStrictEqual({
			utente: marta,
			ruoli: { altra: "amministratore", qrevely: "lettore" }
		});
		await call("accesso.entra", { email: marta.email, password: MARTA.password });
		expect(changed).toContainEqual({ utenteId: marta.id, orgId: "qrevely" });
		expect((await refusal(call("accesso.invito", { token }))).status).toBe(410);
	});

	it("con la sessione aperta dello stesso utente basta il token; quella di un altro no", async () => {
		const { marta, token } = await withAccount();
		// Un amministratore di qrevely che ha invitato l'email di Marta.
		const luca = await seedUser(call, { nome: "Luca", email: "luca@example.com" });
		expect(
			await refusal(call("accesso.accetta", { token, sessioneUtenteId: luca.id }))
		).toStrictEqual({ status: 403, message: ALTRO_ACCOUNT });
		await untouched(marta, token);

		const accepted = await call("accesso.accetta", { token, sessioneUtenteId: marta.id });
		// La sessione resta quella che c'è: nessuna nuova.
		expect(accepted).toStrictEqual({ token: null, utente: marta });
		expect(await call("db-sessioni.count", { query: { utenteId: marta.id } })).toBe(0);
		expect(
			await call("db-iscrizioni.find", { query: { orgId: "qrevely", utenteId: marta.id } })
		).toMatchObject([{ ruolo: "lettore" }]);
	});

	it("le password sbagliate in accetta contano per il blocco dell'email", async () => {
		const { marta, token } = await withAccount();
		for (let i = 0; i < 5; i++)
			await refusal(call("accesso.accetta", { token, password: `sbagliata-${i}-xxxx` }));
		// Bloccata: anche la password giusta si rifiuta, in accetta e in entra.
		expect(
			await refusal(call("accesso.accetta", { token, password: MARTA.password }))
		).toStrictEqual({ status: 401, message: LOGIN_ERRATO });
		expect(
			(await refusal(call("accesso.entra", { email: marta.email, password: MARTA.password })))
				.status
		).toBe(401);
		await untouched(marta, token);
	});

	it("chi ha già l'account con il nome di un agente lo cambia da Account, poi accetta", async () => {
		const owner = await withOrg();
		const sofia = await seedUser(call, { nome: "Sofia", email: "sofia@example.com" });
		const { token } = await invite(owner, { email: sofia.email });
		const password = "password-di-marta";
		// La pagina dell'invito non ha il campo del nome: il messaggio dice dove
		// cambiarlo, e di quale organizzazione è l'agente.
		expect(
			await refusal(call("accesso.accetta", { token, password, nome: "Sofia Rossi" }))
		).toStrictEqual({
			status: 409,
			message:
				"Il tuo nome è quello di un agente di QRevely: cambialo da Account e riapri il link"
		});
		expect(await call("db-iscrizioni.count", {})).toBe(0);
		await call("accesso.cambiaNome", { utenteId: sofia.id, nome: "Sofia Rossi" });
		const accepted = await call("accesso.accetta", { token, password });
		expect(accepted.utente).toStrictEqual({ ...sofia, nome: "Sofia Rossi" });
	});

	it("un invito scaduto, usato o sconosciuto dà 410", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		await call("db-inviti.update", { id: hashToken(token), scade: Date.now() - 1 });
		for (const action of ["accesso.invito", "accesso.accetta"])
			expect(await refusal(call(action, { token, ...MARTA }))).toStrictEqual({
				status: 410,
				message: LINK_SCADUTO
			});
		const used = await invite(owner, { email: "luca@example.com" });
		await call("db-inviti.update", { id: hashToken(used.token), usato: true });
		expect((await refusal(call("accesso.invito", { token: used.token }))).status).toBe(410);
		for (const bad of [undefined, "", "abc", 42, [used.token]])
			expect(await refusal(call("accesso.invito", { token: bad }))).toStrictEqual({
				status: 410,
				message: LINK_SCADUTO
			});
		expect(await call("db-utenti.count", {})).toBe(1);
	});

	it("l'invito di un'organizzazione tolta non vale più", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		await call("db-organizzazioni.remove", { id: "qrevely" });
		expect((await refusal(call("accesso.invito", { token }))).status).toBe(410);
		expect((await refusal(call("accesso.accetta", { token, ...MARTA }))).status).toBe(410);
	});

	it("due accetta insieme da un nuovo utente: un utente e una iscrizione", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		const results = await Promise.allSettled([
			call("accesso.accetta", { token, ...MARTA }),
			call("accesso.accetta", { token, nome: "Marta Bis", password: MARTA.password })
		]);
		expect(results.map(r => r.status).sort()).toStrictEqual(["fulfilled", "rejected"]);
		expect(results.find(r => r.status === "rejected").reason.status).toBe(410);
		expect(await call("db-utenti.count", {})).toBe(2);
		expect(await call("db-iscrizioni.count", {})).toBe(1);
	});

	it("due accetta insieme da chi ha l'account: una iscrizione e una sessione", async () => {
		const owner = await withOrg();
		const marta = await seedUser(call);
		const { token } = await invite(owner);
		const results = await Promise.allSettled([
			call("accesso.accetta", { token, password: MARTA.password }),
			call("accesso.accetta", { token, password: MARTA.password }),
			call("accesso.accetta", { token, password: MARTA.password })
		]);
		expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
		expect(
			results.filter(r => r.status === "rejected").map(r => r.reason.status)
		).toStrictEqual([410, 410]);
		expect(await call("db-iscrizioni.find", { query: { utenteId: marta.id } })).toHaveLength(1);
		expect(await call("db-sessioni.count", { query: { utenteId: marta.id } })).toBe(1);
	});

	it("l'email di un account disattivato dà 409 e nessun invito", async () => {
		const owner = await withOrg();
		const marta = await seedUser(call);
		await call("db-utenti.update", { id: marta.id, attivo: false });
		expect(await refusal(invite(owner))).toStrictEqual({
			status: 409,
			message: "Questo account è disattivato"
		});
		expect(await call("db-inviti.count", {})).toBe(0);
	});

	it("un'email già iscritta, o del proprietario, dà 409", async () => {
		const owner = await withOrg();
		const { token } = await invite(owner);
		await call("accesso.accetta", { token, ...MARTA });
		for (const email of ["MARTA@example.com", OWNER.email])
			expect(await refusal(invite(owner, { email, ruolo: "amministratore" }))).toStrictEqual({
				status: 409,
				message: GIA_ISCRITTO
			});
		expect(await call("db-iscrizioni.count", {})).toBe(1);
	});

	it("un nuovo invito alla stessa email per la stessa organizzazione annulla quello vecchio", async () => {
		const owner = await withOrg();
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		const first = await invite(owner);
		const other = await invite(owner, { orgId: "altra" });
		const second = await invite(owner, { email: "MARTA@example.com", ruolo: "lettore" });
		expect((await refusal(call("accesso.invito", { token: first.token }))).status).toBe(410);
		expect((await call("accesso.invito", { token: second.token })).ruolo).toBe("lettore");
		// Quello di un'altra organizzazione resta.
		expect((await call("accesso.invito", { token: other.token })).orgNome).toBe("Altra");
	});
});

describe("persone", () => {
	// Marta iscritta a qrevely con il ruolo dato, e la sua sessione.
	async function withMarta(owner, ruolo = "membro") {
		const { token } = await invite(owner, { ruolo });
		return call("accesso.accetta", { token, ...MARTA });
	}

	it("iscritti e inviti aperti dell'organizzazione, il proprietario come amministratore", async () => {
		const owner = await withOrg();
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		const marta = await withMarta(owner);
		const luca = await invite(owner, { email: "luca@example.com", ruolo: "lettore" });
		// Scaduto, usato o di un'altra organizzazione: non compare.
		const old = await invite(owner, { email: "vecchio@example.com" });
		await call("db-inviti.update", { id: hashToken(old.token), scade: Date.now() - 1 });
		await invite(owner, { orgId: "altra", email: "anna@example.com" });

		expect(await call("accesso.persone", { orgId: "qrevely" })).toStrictEqual({
			iscritti: [
				{
					utenteId: owner.utente.id,
					nome: "Alessandro Magri",
					email: "alessandro@example.com",
					ruolo: "amministratore",
					proprietario: true
				},
				{
					utenteId: marta.utente.id,
					nome: "Marta",
					email: "marta@example.com",
					ruolo: "membro",
					proprietario: false
				}
			],
			inviti: [
				{
					id: hashToken(luca.token),
					email: "luca@example.com",
					ruolo: "lettore",
					scade: luca.scade
				}
			]
		});
		expect((await refusal(call("accesso.persone", { orgId: "nessuna" }))).status).toBe(404);
	});

	it("cambiaRuolo cambia il ruolo e lo annuncia", async () => {
		const owner = await withOrg();
		const marta = await withMarta(owner);
		changed = [];
		await call("accesso.cambiaRuolo", {
			orgId: "qrevely",
			utenteId: marta.utente.id,
			ruolo: "amministratore"
		});
		expect((await call("accesso.sessione", { token: marta.token })).ruoli).toStrictEqual({
			qrevely: "amministratore"
		});
		expect(changed).toStrictEqual([{ utenteId: marta.utente.id, orgId: "qrevely" }]);
		expect(
			(
				await refusal(
					call("accesso.cambiaRuolo", {
						orgId: "qrevely",
						utenteId: marta.utente.id,
						ruolo: "capo"
					})
				)
			).status
		).toBe(400);
		const luca = await seedUser(call, { nome: "Luca", email: "luca@example.com" });
		expect(
			(
				await refusal(
					call("accesso.cambiaRuolo", {
						orgId: "qrevely",
						utenteId: luca.id,
						ruolo: "membro"
					})
				)
			).status
		).toBe(404);
	});

	it("il proprietario non si declassa e non si toglie", async () => {
		const owner = await withOrg();
		for (const [action, params] of [
			["accesso.cambiaRuolo", { ruolo: "lettore" }],
			["accesso.togli", {}]
		])
			expect(
				await refusal(
					call(action, { orgId: "qrevely", utenteId: owner.utente.id, ...params })
				)
			).toStrictEqual({ status: 403, message: PERMESSI });
		expect((await call("accesso.sessione", { token: owner.token })).ruoli).toStrictEqual({
			qrevely: "amministratore"
		});
		expect(changed).toStrictEqual([]);
	});

	it("togli toglie anche l'ultimo amministratore iscritto; la sessione resta senza l'organizzazione", async () => {
		const owner = await withOrg();
		const marta = await withMarta(owner, "amministratore");
		changed = [];
		await call("accesso.togli", { orgId: "qrevely", utenteId: marta.utente.id });
		expect(await call("accesso.sessione", { token: marta.token })).toStrictEqual({
			utente: marta.utente,
			ruoli: {}
		});
		expect(changed).toStrictEqual([{ utenteId: marta.utente.id, orgId: "qrevely" }]);
		expect((await call("accesso.persone", { orgId: "qrevely" })).iscritti).toHaveLength(1);
		expect(
			(await refusal(call("accesso.togli", { orgId: "qrevely", utenteId: marta.utente.id })))
				.status
		).toBe(404);
	});

	it("annullaInvito toglie solo un invito della sua organizzazione", async () => {
		const owner = await withOrg();
		await seedOrg(call, { id: "altra", name: "Altra", agents: [] });
		const { token } = await invite(owner);
		const id = hashToken(token);
		expect((await refusal(call("accesso.annullaInvito", { orgId: "altra", id }))).status).toBe(
			404
		);
		expect((await call("accesso.invito", { token })).email).toBe("marta@example.com");
		await call("accesso.annullaInvito", { orgId: "qrevely", id });
		expect((await refusal(call("accesso.invito", { token }))).status).toBe(410);
		expect((await call("accesso.persone", { orgId: "qrevely" })).inviti).toStrictEqual([]);
	});
});

describe("password dimenticata", () => {
	const NUOVA = "la-nuova-password-di-marta";

	async function withMarta() {
		const owner = await withOrg();
		const marta = await seedUser(call);
		const sessions = [
			await call("accesso.entra", { email: marta.email, password: MARTA.password }),
			await call("accesso.entra", { email: marta.email, password: MARTA.password })
		];
		return { owner, marta, sessions };
	}

	it("il link della password imposta quella nuova e chiude tutte le sessioni", async () => {
		const { marta, sessions } = await withMarta();
		const { link } = await call("accesso.linkPassword", { utenteId: marta.id });
		const token = tokenOf(link);
		expect(await call("accesso.invito", { token })).toStrictEqual({
			tipo: "password",
			orgNome: null,
			email: marta.email,
			ruolo: null,
			account: true
		});
		expect((await refusal(call("accesso.accetta", { token, password: "corta" }))).status).toBe(
			400
		);
		changed = [];
		const accepted = await call("accesso.accetta", { token, password: NUOVA });
		expect(accepted.utente).toStrictEqual(marta);
		for (const { token: old } of sessions)
			expect(await call("accesso.sessione", { token: old })).toBeNull();
		expect(await call("accesso.sessione", { token: accepted.token })).not.toBeNull();
		expect(changed).toContainEqual({ utenteId: marta.id });
		expect(
			(await refusal(call("accesso.entra", { email: marta.email, password: MARTA.password })))
				.status
		).toBe(401);
		await call("accesso.entra", { email: marta.email, password: NUOVA });
		expect((await refusal(call("accesso.accetta", { token, password: NUOVA }))).status).toBe(
			410
		);
	});

	it("un link nuovo annulla quello vecchio; il proprietario e gli sconosciuti no", async () => {
		const { owner, marta } = await withMarta();
		const first = tokenOf((await call("accesso.linkPassword", { utenteId: marta.id })).link);
		const second = tokenOf((await call("accesso.linkPassword", { utenteId: marta.id })).link);
		expect((await refusal(call("accesso.invito", { token: first }))).status).toBe(410);
		expect((await call("accesso.invito", { token: second })).tipo).toBe("password");
		expect(
			await refusal(call("accesso.linkPassword", { utenteId: owner.utente.id }))
		).toStrictEqual({ status: 403, message: PERMESSI });
		expect((await refusal(call("accesso.linkPassword", { utenteId: "nessuno" }))).status).toBe(
			404
		);
	});

	it("cambiare la password annulla i link aperti", async () => {
		const { marta, sessions } = await withMarta();
		const token = tokenOf((await call("accesso.linkPassword", { utenteId: marta.id })).link);
		await call("accesso.cambiaPassword", {
			utenteId: marta.id,
			attuale: MARTA.password,
			nuova: NUOVA,
			tokenCorrente: sessions[0].token
		});
		expect((await refusal(call("accesso.invito", { token }))).status).toBe(410);
	});

	it("due accetta insieme dello stesso link: una sola password nuova", async () => {
		const { marta } = await withMarta();
		const token = tokenOf((await call("accesso.linkPassword", { utenteId: marta.id })).link);
		const results = await Promise.allSettled([
			call("accesso.accetta", { token, password: NUOVA }),
			call("accesso.accetta", { token, password: "un'altra-password-ancora" })
		]);
		expect(results.map(r => r.status).sort()).toStrictEqual(["fulfilled", "rejected"]);
		expect(await call("db-sessioni.count", { query: { utenteId: marta.id } })).toBe(1);
	});

	describe("lo script", () => {
		const run = args =>
			new Promise(resolve => {
				execFile(
					process.execPath,
					[SCRIPT, ...args],
					{ env: { ...process.env, AI_COMPANY_DATA: data.dir } },
					(error, stdout, stderr) =>
						resolve({ code: error ? error.code : 0, stdout, stderr })
				);
			});

		it("con un'email che non esiste esce con 1", async () => {
			await withMarta();
			const result = await run(["nessuno@example.com"]);
			expect(result.code).toBe(1);
			expect(result.stderr).toContain("Nessun utente con questa email");
			expect(result.stdout).toBe("");
			expect(await call("db-inviti.count", {})).toBe(0);
			expect((await run([])).code).toBe(1);
		});

		it("scrive un link della password e ne stampa il percorso", async () => {
			const { owner } = await withMarta();
			const result = await run([" Alessandro@example.com "]);
			expect(result.code).toBe(0);
			expect(result.stdout).toMatch(/^\/invito\/[A-Za-z0-9_-]{43}\n$/);
			const token = tokenOf(result.stdout.trim());
			expect(await call("accesso.invito", { token })).toStrictEqual({
				tipo: "password",
				orgNome: null,
				email: "alessandro@example.com",
				ruolo: null,
				account: true
			});
			const accepted = await call("accesso.accetta", { token, password: NUOVA });
			expect(accepted.utente).toStrictEqual(owner.utente);
			expect(await call("accesso.sessione", { token: owner.token })).toBeNull();
		});
	});
});
