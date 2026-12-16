"use strict";

const { randomBytes, randomUUID } = require("node:crypto");

const {
	EMAIL_NON_VALIDA,
	INVITO_DURATA,
	LINK_SCADUTO,
	LOGIN_ERRATO,
	NOME_NON_VALIDO,
	PASSWORD_MAX,
	PERMESSI,
	RUOLI,
	SESSIONE_MAX_INATTIVA,
	SESSIONE_USO_OGNI,
	checkPassword,
	createLoginLimiter,
	hashPassword,
	hashToken,
	invitoPath,
	newToken,
	normalizeEmail,
	normalizeName,
	publicUser,
	sameSecret,
	verifyPassword
} = require("../lib/accesso");
const { isOrgNotFound, orgMeta } = require("../lib/db");
const { WorkflowError } = require("../lib/workflow");

// Le colonne dell'utente che servono qui, password compresa: db-utenti non la
// dà a chi non la chiede.
const UTENTE = ["id", "nome", "email", "password", "proprietario", "attivo", "passwordAt"];

// Un codice di avvio da Electron non può essere più debole di quello generato.
const CODICE_MIN = 32;

const GIA_ISCRITTO = "È già nell'organizzazione: cambia il ruolo da Persone";
const NOME_DI_AGENTE = "C'è già un agente con questo nome: scegline un altro";
// Chi ha già l'account accetta l'invito da una pagina senza il campo del nome.
const nomeDiAgenteAccount = org =>
	`Il tuo nome è quello di un agente di ${org}: cambialo da Account e riapri il link`;
const ALTRO_ACCOUNT = "Questo invito è per un altro account";
const ACCOUNT_DISATTIVATO = "Questo account è disattivato";

const loginError = () => new WorkflowError(401, LOGIN_ERRATO);
// Ogni link che non vale più (usato, scaduto, sconosciuto, di un account o di
// un'organizzazione che non c'è più) dà la stessa risposta.
const linkError = () => new WorkflowError(410, LINK_SCADUTO);

function requireId(value) {
	if (typeof value !== "string" || !value) throw new WorkflowError(400, "Utente mancante");
	return value;
}

function requireRuolo(ruolo) {
	if (!RUOLI.includes(ruolo)) throw new WorkflowError(400, "Scegli un ruolo valido");
	return ruolo;
}

// Le righe di un link ancora da usare. Il filtro su `usato` sta qui e non
// nella query: il booleano in SQLite è 0/1.
const open = rows => rows.filter(row => !row.usato);

// Un rifiuto di una riga che nel frattempo non c'è più.
const notFound = err => err?.code === 404;

/**
 * Utenti, sessioni e proprietario: le regole di lib/accesso sulle tabelle
 * db-utenti, db-sessioni e db-iscrizioni. Lo chiama solo il gateway; un errore
 * di input è un WorkflowError con il suo stato. Ogni chiusura di sessioni si
 * annuncia con `ai.accesso.changed`, così il gateway chiude gli stream degli
 * eventi che non valgono più.
 *
 * Senza utenti, il primo che arriva con il codice di avvio crea il proprietario;
 * appena c'è un utente, il codice non vale più.
 *
 * Inviti e link della password (db-inviti) valgono sette giorni e una volta
 * sola: si usano dentro `inTurn`, così due richieste insieme con lo stesso link
 * non creano due iscrizioni né due password. Anche ogni cambio di iscrizione e
 * la password reimpostata dal link si annunciano con `ai.accesso.changed`.
 *
 * Il nome di un utente non può essere quello di un agente di un'organizzazione
 * dove sta (il proprietario sta in tutte).
 */
module.exports = {
	name: "accesso",

	dependencies: [
		"db-organizzazioni",
		"db-utenti",
		"db-sessioni",
		"db-iscrizioni",
		"db-inviti",
		"db-agents"
	],

	actions: {
		/** C'è già un utente? Senza, la bacheca mostra «Crea il proprietario». */
		async stato() {
			return { proprietario: await this.hasUsers() };
		},

		/** Il codice del link per creare il proprietario, o null se c'è un utente. */
		async codiceAvvio() {
			if (await this.hasUsers()) {
				this.codice = null;
				return null;
			}
			return this.codice;
		},

		creaProprietario(ctx) {
			return this.inTurn(async () => {
				const { codice, nome, email, password } = ctx.params;
				// Il codice prima di tutto: senza, i dati non si guardano nemmeno.
				if (!sameSecret(codice, this.codice) || (await this.hasUsers()))
					throw new WorkflowError(403, PERMESSI);
				// Il proprietario è in tutte le organizzazioni: nessun agente ha il suo nome.
				const fields = await this.newUser(
					{ nome, email, password, proprietario: true },
					await this.orgIdsOf({ proprietario: true })
				);
				const row = await this.broker.call("db-utenti.create", fields);
				this.codice = null;
				const token = await this.openSession(row.id);
				ctx.meta.$statusCode = 201;
				return { token, utente: publicUser(row) };
			});
		},

		/**
		 * Email e password → una sessione nuova. Ogni rifiuto è lo stesso 401. Il
		 * tentativo si prenota nel limitatore prima di ogni attesa: con molte
		 * richieste insieme per la stessa email si verificano al più cinque
		 * password, le altre si rifiutano senza guardarle, giusta compresa.
		 */
		async entra(ctx) {
			const { email: given, password } = ctx.params;
			// Email illeggibile o password oltre quelle ammesse: nessuna può
			// combaciare. Si rifiutano subito, fuori dal limitatore, così un testo
			// enorme non diventa una chiave in memoria né un hash da calcolare.
			// 200 caratteri sono al più 400 unità UTF-16.
			const email = normalizeEmail(given);
			if (!email || typeof password !== "string" || password.length > PASSWORD_MAX * 2)
				throw loginError();
			if (!this.limiter.attempt(email)) throw loginError();

			let result = null;
			try {
				result = await this.login(email, password);
			} catch (err) {
				this.limiter.failed(email);
				throw err;
			}
			if (!result) {
				this.limiter.failed(email);
				throw loginError();
			}
			return result;
		},

		async esci(ctx) {
			const session = await this.findSession(ctx.params.token);
			if (!session) return;
			await this.removeSession(session.id);
			this.changed(session.utenteId);
		},

		esciOvunque(ctx) {
			return this.inTurn(async () => {
				const utenteId = requireId(ctx.params.utenteId);
				await this.closeSessions(utenteId, null);
				this.changed(utenteId);
			});
		},

		/**
		 * L'utente del token, con il ruolo per ogni organizzazione, o null: token
		 * sconosciuto, sessione chiusa o inattiva da 30 giorni, utente disattivato.
		 */
		async sessione(ctx) {
			const session = await this.findSession(ctx.params.token);
			if (!session) return null;
			const now = Date.now();
			if (now - session.usataAt >= SESSIONE_MAX_INATTIVA) {
				await this.removeSession(session.id);
				return null;
			}
			const user = await this.getUser(session.utenteId);
			if (!user?.attivo) return null;
			// `rinnovata`: usataAt è appena andato avanti, e il gateway allunga
			// anche la vita del cookie (al più una volta al minuto, come qui).
			let rinnovata = false;
			if (now - session.usataAt >= SESSIONE_USO_OGNI) {
				try {
					await ctx.call("db-sessioni.update", { id: session.id, usataAt: now });
					rinnovata = true;
				} catch (err) {
					// Chiusa nel frattempo.
					if (notFound(err)) return null;
					throw err;
				}
			}
			return {
				utente: publicUser(user),
				ruoli: await this.ruoliOf(user),
				...(rinnovata ? { rinnovata } : {})
			};
		},

		/** La password nuova chiude le altre sessioni; quella di `tokenCorrente` resta. */
		cambiaPassword(ctx) {
			return this.inTurn(async () => {
				const { attuale, nuova, tokenCorrente } = ctx.params;
				const user = await this.requireUser(ctx.params.utenteId);
				const problem = checkPassword(nuova);
				if (problem) throw new WorkflowError(400, problem);
				// Chi ha la sessione di un altro non prova all'infinito la password
				// attuale: gli errori contano come quelli dell'accesso.
				const wrong = () => new WorkflowError(400, "La password attuale non è corretta");
				if (this.limiter.blocked(user.email)) throw wrong();
				if (!(await verifyPassword(attuale, user.password))) {
					this.limiter.failed(user.email);
					throw wrong();
				}
				await ctx.call("db-utenti.update", {
					id: user.id,
					password: await hashPassword(nuova),
					passwordAt: Date.now()
				});
				const keep = typeof tokenCorrente === "string" ? hashToken(tokenCorrente) : null;
				await this.closeSessions(user.id, keep);
				// Un link della password aperto non riscrive quella appena scelta.
				await this.removeInvites({ tipo: "password", utenteId: user.id });
				this.changed(user.id);
			});
		},

		cambiaNome(ctx) {
			return this.inTurn(async () => {
				const user = await this.requireUser(ctx.params.utenteId);
				const nome = normalizeName(ctx.params.nome);
				if (!nome) throw new WorkflowError(400, NOME_NON_VALIDO);
				await this.checkAgentName(nome, await this.orgIdsOf(user));
				await ctx.call("db-utenti.update", { id: user.id, nome });
				return publicUser({ ...user, nome });
			});
		},

		/**
		 * Un invito in un'organizzazione: il link da copiare, valido sette giorni.
		 * Chi è già iscritto (o è il proprietario) non si invita: il ruolo si cambia
		 * da Persone. Un invito ancora aperto alla stessa email per la stessa
		 * organizzazione si annulla.
		 */
		invita(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				await this.requireOrg(orgId);
				const email = normalizeEmail(ctx.params.email);
				if (!email) throw new WorkflowError(400, EMAIL_NON_VALIDA);
				const ruolo = requireRuolo(ctx.params.ruolo);
				const from = await this.requireUser(ctx.params.daUtenteId);
				const user = await this.findUser({ email });
				// Un invito per un account disattivato risponderebbe solo 410.
				if (user && !user.attivo) throw new WorkflowError(409, ACCOUNT_DISATTIVATO);
				if (user && (user.proprietario || (await this.findIscrizione(orgId, user.id))))
					throw new WorkflowError(409, GIA_ISCRITTO);
				await this.removeInvites({ tipo: "invito", orgId, email });
				const scade = Date.now() + INVITO_DURATA;
				const link = await this.createInvite(
					{ tipo: "invito", orgId, email, ruolo, creatoDa: from.id },
					scade
				);
				ctx.meta.$statusCode = 201;
				return { link, scade };
			});
		},

		/** Che cosa apre il link: la pagina «Accetta l'invito» o «Nuova password». */
		async invito(ctx) {
			const { invite, user, org } = await this.validInvite(ctx.params.token);
			const password = invite.tipo === "password";
			return {
				tipo: invite.tipo,
				orgNome: org?.name ?? null,
				email: password ? user.email : invite.email,
				ruolo: password ? null : invite.ruolo,
				account: Boolean(user)
			};
		},

		/**
		 * Usa il link e apre una sessione. Un invito: chi ha già l'account entra
		 * nell'organizzazione con la sua password o con una sua sessione aperta
		 * (`sessioneUtenteId`; allora `token` è null e resta quella), e nome e
		 * password non cambiano; chi non ce l'ha sceglie nome e password. Un link
		 * della password: la password nuova chiude tutte le sessioni dell'utente.
		 * In fila: un link si usa una volta sola anche con due richieste insieme.
		 * Un dato sbagliato, o una password sbagliata, non brucia il link.
		 */
		accetta(ctx) {
			return this.inTurn(async () => {
				const { invite, user } = await this.validInvite(ctx.params.token);
				if (invite.tipo === "password")
					return this.acceptPassword(invite, user, ctx.params.password);
				return this.acceptInvite(invite, user, ctx.params);
			});
		},

		/** Gli iscritti dell'organizzazione, il proprietario per primo, e gli inviti aperti. */
		async persone(ctx) {
			const { orgId } = ctx.params;
			await this.requireOrg(orgId);
			const [users, iscrizioni, inviti] = await Promise.all([
				this.broker.call("db-utenti.find", {
					fields: ["id", "nome", "email", "proprietario", "attivo"]
				}),
				this.broker.call("db-iscrizioni.find", { query: { orgId } }),
				this.broker.call("db-inviti.find", { query: { tipo: "invito", orgId } })
			]);
			const byId = new Map(users.filter(u => u.attivo).map(u => [u.id, u]));
			const person = (user, ruolo) => ({
				utenteId: user.id,
				nome: user.nome,
				email: user.email,
				ruolo,
				proprietario: Boolean(user.proprietario)
			});
			const owners = [...byId.values()].filter(u => u.proprietario);
			const members = iscrizioni
				.map(row => ({ row, user: byId.get(row.utenteId) }))
				.filter(({ row, user }) => user && !user.proprietario && RUOLI.includes(row.ruolo))
				.map(({ row, user }) => person(user, row.ruolo))
				.sort((a, b) => a.nome.localeCompare(b.nome, "it"));
			const now = Date.now();
			return {
				iscritti: [...owners.map(u => person(u, "amministratore")), ...members],
				inviti: open(inviti)
					.filter(row => row.scade > now)
					.sort((a, b) => a.scade - b.scade)
					.map(({ id, email, ruolo, scade }) => ({ id, email, ruolo, scade }))
			};
		},

		/** Il ruolo di un iscritto. Il proprietario non si declassa: 403. */
		cambiaRuolo(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				const row = await this.requireIscrizione(orgId, ctx.params.utenteId);
				const ruolo = requireRuolo(ctx.params.ruolo);
				await this.broker.call("db-iscrizioni.update", { id: row.id, ruolo });
				this.changed(row.utenteId, orgId);
				return { utenteId: row.utenteId, ruolo };
			});
		},

		/**
		 * Toglie l'iscrizione, anche dell'ultimo amministratore iscritto (resta il
		 * proprietario); il proprietario non si toglie: 403. Le sessioni restano:
		 * l'organizzazione sparisce dai ruoli alla richiesta dopo.
		 */
		togli(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				const row = await this.requireIscrizione(orgId, ctx.params.utenteId);
				await this.broker.call("db-iscrizioni.remove", { id: row.id });
				this.changed(row.utenteId, orgId);
				return { utenteId: row.utenteId };
			});
		},

		/**
		 * Un'organizzazione che va nel cestino: tutte le sue iscrizioni e i suoi
		 * inviti se ne vanno, e gli stream lo sanno. Non ha una rotta: la chiama
		 * solo il servizio orgs.
		 */
		togliOrg(ctx) {
			return this.inTurn(async () => {
				const { orgId } = ctx.params;
				if (typeof orgId !== "string" || !orgId)
					throw new WorkflowError(400, "Organizzazione mancante");
				const [iscrizioni, inviti] = await Promise.all([
					this.broker.call("db-iscrizioni.find", { query: { orgId } }),
					this.broker.call("db-inviti.find", { query: { orgId } })
				]);
				for (const row of iscrizioni)
					await this.broker.call("db-iscrizioni.remove", { id: row.id });
				for (const row of inviti)
					await this.broker.call("db-inviti.remove", { id: row.id });
				this.broker.emit("ai.accesso.changed", { orgId });
				return { iscrizioni: iscrizioni.length, inviti: inviti.length };
			});
		},

		/** Un invito aperto di questa organizzazione: il suo link non vale più. */
		annullaInvito(ctx) {
			return this.inTurn(async () => {
				const { orgId, id } = ctx.params;
				await this.requireOrg(orgId);
				const [row] =
					typeof id === "string" && id
						? await this.broker.call("db-inviti.find", {
								query: { id, orgId, tipo: "invito" },
								limit: 1
							})
						: [];
				if (!row) throw new WorkflowError(404, "Invito non trovato");
				await this.removeInvite(row.id);
				return { id: row.id };
			});
		},

		/**
		 * Un link per reimpostare la password di un utente, e annulla quelli aperti
		 * prima. Lo chiede il proprietario per gli altri; per sé usa il comando nel
		 * terminale (scripts/reimposta-password.js): 403.
		 */
		linkPassword(ctx) {
			return this.inTurn(async () => {
				const user = await this.requireUser(ctx.params.utenteId);
				if (user.proprietario) throw new WorkflowError(403, PERMESSI);
				await this.removeInvites({ tipo: "password", utenteId: user.id });
				const { daUtenteId } = ctx.params;
				const scade = Date.now() + INVITO_DURATA;
				const link = await this.createInvite(
					{
						tipo: "password",
						email: user.email,
						utenteId: user.id,
						creatoDa: typeof daUtenteId === "string" ? daUtenteId : null
					},
					scade
				);
				ctx.meta.$statusCode = 201;
				return { link, scade };
			});
		}
	},

	methods: {
		// Il tentativo prenotato da entra: la sessione, o null se non si entra.
		async login(email, password) {
			const user = await this.findUser({ email });
			// Per un'email che non c'è si calcola lo stesso un hash: il tempo della
			// risposta non dice se l'account esiste.
			const ok = await this.verifyLogin(password, user?.password ?? (await this.decoy()));
			if (!user?.attivo || !ok) return null;

			return this.inTurn(async () => {
				// Ridondante con la prenotazione (finché questo tentativo ha il suo
				// posto gli errori sono al più quattro), ma un blocco non apre mai una sessione.
				if (this.limiter.blocked(email)) return null;
				// Fra la verifica e qui la password può essere cambiata: la sessione
				// nasce solo se l'hash verificato è ancora quello salvato.
				const current = await this.getUser(user.id);
				if (!current?.attivo || current.password !== user.password) return null;
				const token = await this.openSession(user.id);
				this.limiter.succeeded(email);
				return { token, utente: publicUser(current) };
			});
		},

		// La verifica della password all'accesso; le prove contano le chiamate.
		verifyLogin(password, stored) {
			return verifyPassword(password, stored);
		},

		async hasUsers() {
			return (await this.broker.call("db-utenti.count", {})) > 0;
		},

		async findUser(query) {
			const [row] = await this.broker.call("db-utenti.find", {
				query,
				fields: UTENTE,
				limit: 1
			});
			return row ?? null;
		},

		getUser(id) {
			return this.findUser({ id });
		},

		async requireUser(id) {
			const user = await this.getUser(requireId(id));
			if (!user?.attivo) throw new WorkflowError(404, "Utente non trovato");
			return user;
		},

		/**
		 * La riga di un utente nuovo, controllata e con la password in hash, da
		 * scrivere in db-utenti: 400 per un dato non valido, 409 per un'email già
		 * usata o per il nome di un agente delle organizzazioni `orgIds`.
		 */
		async newUser({ nome, email, password, proprietario }, orgIds) {
			const name = normalizeName(nome);
			if (!name) throw new WorkflowError(400, NOME_NON_VALIDO);
			const address = normalizeEmail(email);
			if (!address) throw new WorkflowError(400, EMAIL_NON_VALIDA);
			const problem = checkPassword(password);
			if (problem) throw new WorkflowError(400, problem);
			if (await this.findUser({ email: address }))
				throw new WorkflowError(409, "Esiste già un account con questa email");
			await this.checkAgentName(name, orgIds);
			const now = Date.now();
			return {
				id: randomUUID(),
				nome: name,
				email: address,
				password: await hashPassword(password),
				proprietario,
				attivo: true,
				createdAt: now,
				passwordAt: now
			};
		},

		// Le organizzazioni dove l'utente sta: tutte per il proprietario.
		async orgIdsOf(user) {
			return Object.keys(await this.ruoliOf(user));
		},

		// 409 se un agente di una delle organizzazioni ha già questo nome, senza
		// distinzione di maiuscole.
		async checkAgentName(nome, orgIds) {
			if (await this.agentNameOrg(nome, orgIds)) throw new WorkflowError(409, NOME_DI_AGENTE);
		},

		// La prima organizzazione dove un agente ha già questo nome, o null.
		async agentNameOrg(nome, orgIds) {
			const wanted = nome.toLowerCase();
			for (const orgId of orgIds) {
				let agents;
				try {
					agents = await this.broker.call(
						"db-agents.find",
						{ query: {}, fields: ["nome"] },
						orgMeta(orgId)
					);
				} catch (err) {
					// Un'organizzazione registrata senza la sua cartella non ha agenti.
					if (isOrgNotFound(err)) continue;
					throw err;
				}
				if (agents.some(a => String(a.nome).toLowerCase() === wanted)) return orgId;
			}
			return null;
		},

		async findOrg(id) {
			if (typeof id !== "string" || !id) return null;
			const [row] = await this.broker.call("db-organizzazioni.find", {
				query: { id },
				limit: 1
			});
			return row ?? null;
		},

		async requireOrg(id) {
			const org = await this.findOrg(id);
			if (!org) throw new WorkflowError(404, "Organizzazione non trovata");
			return org;
		},

		async findIscrizione(orgId, utenteId) {
			const [row] = await this.broker.call("db-iscrizioni.find", {
				query: { orgId, utenteId },
				limit: 1
			});
			return row ?? null;
		},

		// L'iscrizione da cambiare o togliere. Il proprietario non si tocca: 403,
		// prima di ogni altro controllo.
		async requireIscrizione(orgId, utenteId) {
			await this.requireOrg(orgId);
			const user = await this.getUser(requireId(utenteId));
			if (user?.proprietario) throw new WorkflowError(403, PERMESSI);
			const row = await this.findIscrizione(orgId, utenteId);
			if (!row) throw new WorkflowError(404, "Non è nell'organizzazione");
			return row;
		},

		/**
		 * Il link del token, se vale ancora: non usato, non scaduto, con
		 * l'organizzazione che esiste (un invito) o l'utente attivo (un link della
		 * password). Altrimenti 410, sempre con lo stesso messaggio.
		 */
		async validInvite(token) {
			if (typeof token !== "string" || !token) throw linkError();
			const [invite] = await this.broker.call("db-inviti.find", {
				query: { id: hashToken(token) },
				limit: 1
			});
			if (!invite || invite.usato || !(invite.scade > Date.now())) throw linkError();
			if (invite.tipo === "password") {
				if (typeof invite.utenteId !== "string") throw linkError();
				const user = await this.getUser(invite.utenteId);
				if (!user?.attivo) throw linkError();
				return { invite, user, org: null };
			}
			if (invite.tipo !== "invito") throw linkError();
			const org = await this.findOrg(invite.orgId);
			if (!org || !RUOLI.includes(invite.ruolo)) throw linkError();
			const user =
				typeof invite.email === "string"
					? await this.findUser({ email: invite.email })
					: null;
			if (user && !user.attivo) throw linkError();
			return { invite, user, org };
		},

		// Un link nuovo: nel database solo l'hash del token, il token va nel percorso.
		async createInvite(fields, scade) {
			const { token, hash } = newToken();
			await this.broker.call("db-inviti.create", {
				id: hash,
				...fields,
				createdAt: Date.now(),
				scade,
				usato: false
			});
			return invitoPath(token);
		},

		async removeInvite(id) {
			try {
				await this.broker.call("db-inviti.remove", { id });
			} catch (err) {
				if (!notFound(err)) throw err;
			}
		},

		// Annulla i link ancora da usare che corrispondono alla query.
		async removeInvites(query) {
			const rows = await this.broker.call("db-inviti.find", { query });
			for (const row of open(rows)) await this.removeInvite(row.id);
		},

		// Il link segnato come usato: prima di scrivere il resto, così un errore a
		// metà non lascia un link da riusare.
		markUsed(invite) {
			return this.broker.call("db-inviti.update", { id: invite.id, usato: true });
		},

		// Il link della password: la password nuova, tutte le sessioni chiuse e
		// gli altri link della password annullati; poi una sessione nuova.
		async acceptPassword(invite, user, password) {
			const problem = checkPassword(password);
			if (problem) throw new WorkflowError(400, problem);
			const hash = await hashPassword(password);
			await this.markUsed(invite);
			await this.broker.call("db-utenti.update", {
				id: user.id,
				password: hash,
				passwordAt: Date.now()
			});
			await this.removeInvites({ tipo: "password", utenteId: user.id });
			await this.closeSessions(user.id, null);
			this.changed(user.id);
			const token = await this.openSession(user.id);
			return { token, utente: publicUser(user) };
		},

		// L'invito in un'organizzazione: l'iscrizione con il ruolo dell'invito,
		// una volta sola; chi è già iscritto tiene il ruolo che ha.
		async acceptInvite(invite, existing, params) {
			const { orgId, ruolo } = invite;
			let user = existing;
			// Chi entra con la sessione che ha già non ne riceve una nuova.
			let keepSession = false;
			if (user) {
				// Il link passa di mano in mano e l'account può stare in altre
				// organizzazioni: il token da solo non basta. Il nome non cambia qui:
				// se è quello di un agente, si cambia da Account.
				keepSession = await this.proveAccount(user, params);
				const orgIds = new Set([orgId, ...(await this.orgIdsOf(user))]);
				const clash = await this.agentNameOrg(user.nome, [...orgIds]);
				if (clash) {
					const org = await this.findOrg(clash);
					throw new WorkflowError(409, nomeDiAgenteAccount(org?.name ?? clash));
				}
				await this.markUsed(invite);
			} else {
				const fields = await this.newUser(
					{
						nome: params.nome,
						email: invite.email,
						password: params.password,
						proprietario: false
					},
					[orgId]
				);
				await this.markUsed(invite);
				user = await this.broker.call("db-utenti.create", fields);
			}
			if (!user.proprietario && !(await this.findIscrizione(orgId, user.id)))
				await this.broker.call("db-iscrizioni.create", {
					orgId,
					utenteId: user.id,
					ruolo,
					createdAt: Date.now()
				});
			this.changed(user.id, orgId);
			const token = keepSession ? null : await this.openSession(user.id);
			return { token, utente: publicUser(user) };
		},

		/**
		 * Chi accetta l'invito per un account che c'è già dimostra di esserne il
		 * padrone, prima che il link si segni come usato:
		 * - con una sessione aperta di quell'utente (`sessioneUtenteId`, che il
		 *   gateway prende dal cookie): true, si tiene quella sessione;
		 * - con la sua password, che conta nel limitatore come un accesso: false,
		 *   si apre una sessione nuova.
		 * La sessione di un altro utente dà 403 anche con una password: prima si
		 * esce. Senza password, o con quella sbagliata, 401 come all'accesso.
		 */
		async proveAccount(user, { password, sessioneUtenteId }) {
			if (sessioneUtenteId !== undefined && sessioneUtenteId !== null) {
				if (sessioneUtenteId === user.id) return true;
				throw new WorkflowError(403, ALTRO_ACCOUNT);
			}
			if (typeof password !== "string" || password.length > PASSWORD_MAX * 2)
				throw loginError();
			const { email } = user;
			if (!this.limiter.attempt(email)) throw loginError();
			let ok;
			try {
				ok = await this.verifyLogin(password, user.password);
			} catch (err) {
				this.limiter.failed(email);
				throw err;
			}
			if (!ok) {
				this.limiter.failed(email);
				throw loginError();
			}
			this.limiter.succeeded(email);
			return false;
		},

		// Una sessione nuova: il token va al cookie, nel database solo il suo hash.
		async openSession(utenteId) {
			const { token, hash } = newToken();
			const now = Date.now();
			await this.broker.call("db-sessioni.create", {
				id: hash,
				utenteId,
				createdAt: now,
				usataAt: now
			});
			return token;
		},

		async findSession(token) {
			if (typeof token !== "string" || !token) return null;
			const [row] = await this.broker.call("db-sessioni.find", {
				query: { id: hashToken(token) },
				limit: 1
			});
			return row ?? null;
		},

		async removeSession(id) {
			try {
				await this.broker.call("db-sessioni.remove", { id });
			} catch (err) {
				if (!notFound(err)) throw err;
			}
		},

		// Tutte le sessioni dell'utente, salvo quella con l'hash `keep`.
		async closeSessions(utenteId, keep) {
			const rows = await this.broker.call("db-sessioni.find", {
				query: { utenteId },
				fields: ["id"]
			});
			for (const { id } of rows) if (id !== keep) await this.removeSession(id);
		},

		// Il ruolo per ogni organizzazione che esiste: il proprietario è
		// amministratore di tutte, gli altri hanno quello delle loro iscrizioni.
		async ruoliOf(user) {
			const orgs = await this.broker.call("db-organizzazioni.find", { fields: ["id"] });
			const ids = new Set(orgs.map(org => org.id));
			const ruoli = {};
			if (user.proprietario) {
				for (const id of ids) ruoli[id] = "amministratore";
				return ruoli;
			}
			const rows = await this.broker.call("db-iscrizioni.find", {
				query: { utenteId: user.id }
			});
			for (const { orgId, ruolo } of rows)
				if (ids.has(orgId) && RUOLI.includes(ruolo)) ruoli[orgId] = ruolo;
			return ruoli;
		},

		// L'hash su cui si verifica la password di un'email che non c'è.
		decoy() {
			this.decoyHash ??= hashPassword(randomBytes(16).toString("hex"));
			return this.decoyHash;
		},

		// Sessioni chiuse o iscrizioni cambiate: `orgId` c'è quando cambia
		// un'iscrizione a quell'organizzazione.
		changed(utenteId, orgId) {
			this.broker.emit("ai.accesso.changed", orgId ? { utenteId, orgId } : { utenteId });
		},

		// Una scrittura alla volta: due richieste di setup insieme non creano due
		// proprietari, e un accesso non apre una sessione con la password appena cambiata.
		inTurn(fn) {
			const result = this.turn.then(fn);
			this.turn = result.catch(() => {});
			return result;
		}
	},

	created() {
		this.turn = Promise.resolve();
		this.limiter = createLoginLimiter();
		// Il codice di avvio: quello di Electron, o 32 esadecimali nuovi a ogni avvio.
		const given = process.env.AI_COMPANY_CODICE_AVVIO;
		if (given) {
			if (given.length < CODICE_MIN)
				throw new Error(
					`AI_COMPANY_CODICE_AVVIO deve avere almeno ${CODICE_MIN} caratteri`
				);
			this.codice = given;
		} else this.codice = randomBytes(16).toString("hex");
	},

	// L'hash esca si calcola all'avvio: calcolato al primo accesso con un'email
	// che non c'è, renderebbe quel rifiuto più lento degli altri.
	async started() {
		await this.decoy();
	}
};
