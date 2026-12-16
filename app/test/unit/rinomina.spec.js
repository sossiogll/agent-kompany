"use strict";

const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg, forOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-rinomina-");
const services = dbServices();
const {
	sostituisciParola,
	sostituisciTag,
	rinominaObiettivi,
	rinominaDipendente
} = require("../../lib/rinomina");

const ORG = "qrevely";

let broker;
let org;

const call = (action, params, opts) => broker.call(action, params, opts);

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

describe("sostituzioni di testo", () => {
	test("sostituisciParola: parola intera, uguale esatta", () => {
		expect(sostituisciParola("Leo e Leonardo; LEO, Leo.", "Leo", "Andrea")).toBe(
			"Andrea e Leonardo; LEO, Andrea."
		);
		expect(
			sostituisciParola("Leo's e Leo_2 e 3Leo e Leo-Pietro e Pietro-Leo", "Leo", "Andrea")
		).toBe("Andrea's e Leo_2 e 3Leo e Leo-Pietro e Pietro-Leo");
		expect(sostituisciParola("Sei Leo\nLeo", "Leo", "Andrea")).toBe("Sei Andrea\nAndrea");
	});

	test("sostituisciParola: null e undefined tornano come sono, il resto non cambia", () => {
		expect(sostituisciParola(null, "Leo", "Andrea")).toBeNull();
		expect(sostituisciParola(undefined, "Leo", "Andrea")).toBeUndefined();
		expect(sostituisciParola("", "Leo", "Andrea")).toBe("");
		// Il nome nuovo si scrive com'è, anche con «$&».
		expect(sostituisciParola("Leo", "Leo", "A$&")).toBe("A$&");
		// Le lettere non ASCII contano come lettere.
		expect(sostituisciParola("Élodie e Élodiette", "Élodie", "Chloé")).toBe(
			"Chloé e Élodiette"
		);
	});

	test("sostituisciTag: senza badare alle maiuscole, solo il tag intero", () => {
		expect(sostituisciTag("chiedi a @leo e @Leonardo", "Leo", "Andrea")).toBe(
			"chiedi a @Andrea e @Leonardo"
		);
		expect(sostituisciTag("@LEO, @Leo. @leo_2 @leo\n@leo", "Leo", "Andrea")).toBe(
			"@Andrea, @Andrea. @leo_2 @Andrea\n@Andrea"
		);
		expect(sostituisciTag("Leo senza chiocciola", "Leo", "Andrea")).toBe(
			"Leo senza chiocciola"
		);
		// Il «-» è parte del nome; il tag vale solo a inizio testo o dopo uno spazio.
		expect(sostituisciTag("@Leo-Pietro e @leo- e @leo-", "Leo", "Andrea")).toBe(
			"@Leo-Pietro e @leo- e @leo-"
		);
		expect(sostituisciTag("x@leo.com e foo@Leo e (@leo)", "Leo", "Andrea")).toBe(
			"x@leo.com e foo@Leo e (@leo)"
		);
		expect(sostituisciTag("@Leo a inizio\ne dopo\t@leo", "Leo", "Andrea")).toBe(
			"@Andrea a inizio\ne dopo\t@Andrea"
		);
		expect(sostituisciTag(null, "Leo", "Andrea")).toBeNull();
		expect(sostituisciTag("@élodie e @Élodiette", "Élodie", "Chloé")).toBe(
			"@Chloé e @Élodiette"
		);
	});

	test("rinominaObiettivi: responsabile e destinatari, senza toccare l'originale", () => {
		const prima = [
			{ id: "ob-1", responsabile: "Leo", destinatari: ["Leo", "Marco"] },
			{ id: "ob-2", responsabile: "", destinatari: [] },
			{ id: "ob-3", responsabile: "leo", destinatari: ["Leonardo"] }
		];
		const copia = JSON.parse(JSON.stringify(prima));
		expect(rinominaObiettivi(prima, "Leo", "Andrea")).toStrictEqual([
			{ id: "ob-1", responsabile: "Andrea", destinatari: ["Andrea", "Marco"] },
			{ id: "ob-2", responsabile: "", destinatari: [] },
			{ id: "ob-3", responsabile: "leo", destinatari: ["Leonardo"] }
		]);
		expect(prima).toStrictEqual(copia);
		expect(rinominaObiettivi(undefined, "Leo", "Andrea")).toStrictEqual([]);
	});
});

const AGENTE = { ruolo: "SEO", plugins: [], skill: [] };

// Una riga in ogni tabella con il nome: `n` è il nome che le colonne contengono.
async function semina(nome, altro) {
	org = forOrg(call, ORG);
	await seedOrg(call, {
		id: ORG,
		agents: [
			{
				...AGENTE,
				nome,
				istruzioni: `Sei ${nome}. Non confonderti con ${nome}ardo, ${nome.toUpperCase()} o un_${nome}.`
			},
			{
				...AGENTE,
				nome: altro,
				rispondeA: nome,
				istruzioni: `Rispondi a ${nome}. Poi chiedi a @${nome.toLowerCase()} e a @${nome}ardo.`
			}
		],
		tasks: [
			{
				id: "t-1",
				titolo: "Dal dipendente",
				agente: nome,
				propostoDa: nome,
				approvatoDa: nome,
				creatoDa: nome,
				modificheDa: nome,
				richiesta: `Chiedi a @${nome.toUpperCase()} e a @${nome}ardo, ${nome} non cambia`,
				trovato: `Ha detto ${nome} e @${nome}`,
				note: `Nota di ${nome}`
			},
			{ id: "t-2", titolo: "Di un altro", agente: altro, richiesta: `@${nome} guarda qui` },
			{ id: "t-3", titolo: "Senza nome", agente: altro, richiesta: "Niente" }
		]
	});
	await org("db-activity.create", {
		orgId: ORG,
		taskId: "t-1",
		agente: nome,
		at: 1,
		kind: "text",
		text: `${nome} ha scritto a ${nome}ardo e a ${nome}.`
	});
	await org("db-activity.create", {
		orgId: ORG,
		taskId: "t-3",
		agente: altro,
		at: 2,
		kind: "text",
		text: `${altro} ha sentito ${nome}.`
	});
	await org("db-runs.create", { orgId: ORG, taskId: "t-1", agente: nome });
	await org("db-punti.create", {
		orgId: ORG,
		obiettivoId: "ob-1",
		at: "2026-01-01",
		agente: nome
	});
	await org("db-documenti.create", {
		orgId: ORG,
		titolo: "Del dipendente",
		file: "a.md",
		autore: nome,
		autoreTipo: "dipendente",
		modificatoDa: nome
	});
	await org("db-documenti.create", {
		orgId: ORG,
		titolo: "Di una persona",
		file: "b.md",
		autore: nome,
		autoreTipo: "persona",
		modificatoDa: "Alessandro"
	});
	const nota = {
		orgId: ORG,
		titolo: "Nota",
		argomento: "Blog",
		tipo: "decisione",
		stato: "confermata",
		testo: `Scritta da ${nome}`
	};
	await org("db-note.scrivi", {
		operazioni: [
			{
				op: "crea",
				dati: {
					...nota,
					fonte: { tipo: "dipendente", nome, taskId: "t-1" },
					modificatoDa: nome
				}
			},
			{
				op: "crea",
				dati: {
					...nota,
					titolo: "Di una persona",
					fonte: { tipo: "persona", nome },
					modificatoDa: "Alessandro"
				}
			}
		]
	});
	await org("db-orgs.update", {
		id: ORG,
		obiettivi: [
			{ id: "ob-1", titolo: "Uno", responsabile: nome, destinatari: [nome, altro] },
			{ id: "ob-2", titolo: "Due", responsabile: altro, destinatari: [altro] }
		]
	});
}

const rinomina = (vecchio, nuovo) =>
	call("db-agents.rinomina", { orgId: ORG, vecchio, nuovo }, { meta: { orgId: ORG } });

// Lo stato di ogni colonna con un nome, per confrontare prima e dopo.
async function stato() {
	const tutto = async tabella =>
		(await org(`db-${tabella}.find`, {})).sort((a, b) => a.id - b.id);
	const cosi = {};
	for (const t of ["agents", "tasks", "activity", "runs", "punti", "documenti", "note", "orgs"])
		cosi[t] = await tutto(t);
	return cosi;
}

describe("db-agents.rinomina", () => {
	test("cambia ogni colonna con il nome e nient'altro", async () => {
		await semina("Leo", "Sofia");
		const prima = await stato();
		const { tasks } = await rinomina("Leo", "Andrea");
		const dopo = await stato();

		const [leo, sofia] = dopo.agents;
		expect(leo.nome).toBe("Andrea");
		expect(leo.istruzioni).toBe("Sei Andrea. Non confonderti con Leoardo, LEO o un_Leo.");
		// Nelle istruzioni vale solo la parola intera scritta esattamente così: il
		// tag in minuscolo non cambia (i tag sono delle richieste dei task).
		expect(sofia.nome).toBe("Sofia");
		expect(sofia.rispondeA).toBe("Andrea");
		expect(sofia.istruzioni).toBe("Rispondi a Andrea. Poi chiedi a @leo e a @Leoardo.");

		const t1 = dopo.tasks.find(t => t.id === "t-1");
		expect(t1).toMatchObject({
			agente: "Andrea",
			propostoDa: "Andrea",
			approvatoDa: "Andrea",
			creatoDa: "Andrea",
			modificheDa: "Andrea",
			richiesta: "Chiedi a @Andrea e a @Leoardo, Andrea non cambia"
		});
		// I resoconti restano com'erano.
		expect(t1.trovato).toBe("Ha detto Leo e @Leo");
		expect(t1.note).toBe("Nota di Leo");
		expect(dopo.tasks.find(t => t.id === "t-2").richiesta).toBe("@Andrea guarda qui");
		expect(dopo.tasks.find(t => t.id === "t-3")).toStrictEqual(
			prima.tasks.find(t => t.id === "t-3")
		);

		expect(dopo.activity[0]).toMatchObject({
			agente: "Andrea",
			text: "Andrea ha scritto a Leoardo e a Andrea."
		});
		expect(dopo.activity[1]).toMatchObject({
			agente: "Sofia",
			text: "Sofia ha sentito Andrea."
		});
		expect(dopo.runs[0].agente).toBe("Andrea");
		expect(dopo.punti[0].agente).toBe("Andrea");

		// Il documento della persona che si chiama Leo resta suo.
		expect(dopo.documenti[0]).toMatchObject({ autore: "Andrea", modificatoDa: "Andrea" });
		expect(dopo.documenti[1]).toMatchObject({ autore: "Leo", modificatoDa: "Alessandro" });
		expect(dopo.documenti.map(d => d.file)).toStrictEqual(["a.md", "b.md"]);

		expect(dopo.note[0].fonte).toStrictEqual({
			tipo: "dipendente",
			nome: "Andrea",
			taskId: "t-1"
		});
		expect(dopo.note[0].modificatoDa).toBe("Andrea");
		expect(dopo.note[0].testo).toBe("Scritta da Leo");
		expect(dopo.note[1].fonte).toStrictEqual({ tipo: "persona", nome: "Leo" });

		expect(dopo.orgs[0].obiettivi).toStrictEqual([
			{ id: "ob-1", titolo: "Uno", responsabile: "Andrea", destinatari: ["Andrea", "Sofia"] },
			{ id: "ob-2", titolo: "Due", responsabile: "Sofia", destinatari: ["Sofia"] }
		]);

		// I task toccati: quelli con una colonna o la richiesta cambiata, e quelli
		// con righe di diario, esecuzioni o punti cambiati.
		expect(tasks.sort()).toStrictEqual(["t-1", "t-2", "t-3"]);
	});

	test("le pubblicazioni: autore e aggancio solo se sono del dipendente, chi ha creato la campagna", async () => {
		await semina("Alessia", "Sofia");
		const campagna = await org("db-campagne.create", {
			orgId: ORG,
			nome: "QR volantini",
			creatoDa: "Alessia",
			creato: 1
		});
		const uscita = { orgId: ORG, campagnaId: campagna.id, canale: "linkedin", formato: "post" };
		await org("db-uscite.create", {
			...uscita,
			account: "Pagina",
			autore: "Alessia",
			autoreTipo: "dipendente"
		});
		await org("db-uscite.create", {
			...uscita,
			account: "Profilo",
			autore: "Alessia",
			autoreTipo: "persona"
		});
		const grafica = { orgId: ORG, uscitaId: 1, tipo: "immagine" };
		await org("db-grafiche.create", {
			...grafica,
			posizione: 1,
			agganciataDa: "Alessia",
			agganciataTipo: "dipendente"
		});
		await org("db-grafiche.create", {
			...grafica,
			posizione: 2,
			agganciataDa: "Alessia",
			agganciataTipo: "persona"
		});

		await rinomina("Alessia", "Giulia");

		const tutto = async tabella =>
			(await org(`db-${tabella}.find`, {})).sort((a, b) => a.id - b.id);
		expect((await tutto("campagne"))[0].creatoDa).toBe("Giulia");
		expect((await tutto("uscite")).map(u => u.autore)).toStrictEqual(["Giulia", "Alessia"]);
		expect((await tutto("grafiche")).map(g => g.agganciataDa)).toStrictEqual([
			"Giulia",
			"Alessia"
		]);
	});

	// Un task con titolo, richiesta e attese: le istruzioni che i dipendenti
	// eseguiranno, se il task non è ancora fatto.
	const taskConTesto = (id, fase, nome) => ({
		orgId: ORG,
		id,
		titolo: `Pubblicato da ${nome} e non da ${nome}ardo`,
		agente: "",
		fase,
		lavoro: "",
		sessione: "",
		errore: "",
		avviso: "",
		creato: new Date().toISOString(),
		richiesta: `Pubblica come ${nome}, poi ${nome}-Pietro e ${nome}ardo restano.`,
		trovato: "",
		documenti: [],
		note: "",
		attese: [
			{ id: "a1", tipo: "condizione", testo: `l'articolo di ${nome}`, fatta: 5 },
			{ id: "a2", tipo: "condizione", testo: `l'articolo di ${nome}ardo` },
			{ id: "a3", tipo: "data", data: "2026-12-01" }
		]
	});

	test("nei task ancora da fare cambiano anche titolo, richiesta e condizioni d'attesa", async () => {
		await semina("Leo", "Sofia");
		for (const fase of ["backlog", "da-fare", "in-lavorazione", "da-confermare"])
			await org("db-tasks.create", taskConTesto(`aperto-${fase}`, fase, "Leo"));
		await org("db-tasks.create", taskConTesto("chiuso", "fatto", "Leo"));
		const prima = await stato();
		const { tasks } = await rinomina("Leo", "Andrea");
		const dopo = await stato();

		for (const fase of ["backlog", "da-fare", "in-lavorazione", "da-confermare"]) {
			const t = dopo.tasks.find(x => x.id === `aperto-${fase}`);
			expect(t.titolo).toBe("Pubblicato da Andrea e non da Leoardo");
			expect(t.richiesta).toBe("Pubblica come Andrea, poi Leo-Pietro e Leoardo restano.");
			// Cambia solo `testo`: l'id, il tipo e «È pronto» (fatta) restano.
			expect(t.attese).toStrictEqual([
				{ id: "a1", tipo: "condizione", testo: "l'articolo di Andrea", fatta: 5 },
				{ id: "a2", tipo: "condizione", testo: "l'articolo di Leoardo" },
				{ id: "a3", tipo: "data", data: "2026-12-01" }
			]);
			expect(tasks).toContain(`aperto-${fase}`);
		}
		// Un task fatto resta com'è (i tag @ a parte, qui non ce ne sono).
		expect(dopo.tasks.find(x => x.id === "chiuso")).toStrictEqual(
			prima.tasks.find(x => x.id === "chiuso")
		);
		expect(tasks).not.toContain("chiuso");
	});

	test("nei task da fare il tag @ e la parola intera convivono, un task fatto cambia solo il tag", async () => {
		await semina("Leo", "Sofia");
		await org("db-tasks.create", {
			...taskConTesto("misto", "backlog", "Leo"),
			richiesta: "@Leo, poi Leo e @Leo-Pietro",
			attese: []
		});
		await org("db-tasks.create", {
			...taskConTesto("misto-fatto", "fatto", "Leo"),
			richiesta: "@Leo, poi Leo e @Leo-Pietro"
		});
		await rinomina("Leo", "Andrea");
		const dopo = await stato();
		expect(dopo.tasks.find(x => x.id === "misto").richiesta).toBe(
			"@Andrea, poi Andrea e @Leo-Pietro"
		);
		expect(dopo.tasks.find(x => x.id === "misto-fatto").richiesta).toBe(
			"@Andrea, poi Leo e @Leo-Pietro"
		);
	});

	test("nessuna colonna con il nome vecchio resta", async () => {
		await semina("Leo", "Sofia");
		await rinomina("Leo", "Andrea");
		const dopo = await stato();
		const uguali = (righe, ...colonne) =>
			righe.filter(r => colonne.some(c => r[c] === "Leo")).map(r => r.id);
		expect(uguali(dopo.agents, "nome", "rispondeA")).toStrictEqual([]);
		expect(
			uguali(dopo.tasks, "agente", "propostoDa", "approvatoDa", "creatoDa", "modificheDa")
		).toStrictEqual([]);
		expect(uguali(dopo.activity, "agente")).toStrictEqual([]);
		expect(uguali(dopo.runs, "agente")).toStrictEqual([]);
		expect(uguali(dopo.punti, "agente")).toStrictEqual([]);
		expect(
			uguali(
				dopo.documenti.filter(d => d.autoreTipo === "dipendente"),
				"autore",
				"modificatoDa"
			)
		).toStrictEqual([]);
		expect(JSON.stringify(dopo.orgs[0].obiettivi)).not.toContain('"Leo"');
	});

	test("solo maiuscole e minuscole: Leo diventa leo", async () => {
		await semina("Leo", "Sofia");
		await rinomina("Leo", "leo");
		const dopo = await stato();
		expect(dopo.agents[0].nome).toBe("leo");
		expect(dopo.agents[1].rispondeA).toBe("leo");
		expect(dopo.tasks.find(t => t.id === "t-1").agente).toBe("leo");
	});

	test("lo scambio in due passi: Alessia -> Pietro e poi Marco -> Alessia", async () => {
		await semina("Alessia", "Marco");
		await rinomina("Alessia", "Pietro");
		await rinomina("Marco", "Alessia");
		const dopo = await stato();

		// Ogni riga vecchia di Alessia è di Pietro, ogni riga di Marco è di Alessia.
		expect(dopo.agents.map(a => a.nome)).toStrictEqual(["Pietro", "Alessia"]);
		expect(dopo.agents[1].rispondeA).toBe("Pietro");
		expect(dopo.agents[1].istruzioni).toBe(
			"Rispondi a Pietro. Poi chiedi a @alessia e a @Alessiaardo."
		);
		const t = id => dopo.tasks.find(x => x.id === id);
		expect(t("t-1")).toMatchObject({ agente: "Pietro", creatoDa: "Pietro" });
		expect(t("t-2")).toMatchObject({ agente: "Alessia", richiesta: "@Pietro guarda qui" });
		expect(t("t-3").agente).toBe("Alessia");
		expect(dopo.activity.map(a => a.agente)).toStrictEqual(["Pietro", "Alessia"]);
		expect(dopo.activity[1].text).toBe("Alessia ha sentito Pietro.");
		expect(dopo.orgs[0].obiettivi).toStrictEqual([
			{
				id: "ob-1",
				titolo: "Uno",
				responsabile: "Pietro",
				destinatari: ["Pietro", "Alessia"]
			},
			{ id: "ob-2", titolo: "Due", responsabile: "Alessia", destinatari: ["Alessia"] }
		]);
		expect(dopo.note[0].fonte.nome).toBe("Pietro");
	});

	test("tutto o niente: un errore a metà non cambia nulla", async () => {
		await semina("Leo", "Sofia");
		// Obiettivi illeggibili: la rinomina li legge dopo aver cambiato il resto.
		const adapter = await broker
			.getLocalService("db-orgs")
			.getAdapter({ meta: { orgId: ORG } });
		await adapter.client.raw("UPDATE orgs SET obiettivi = '{non json'");

		const copia = async () => {
			const out = {};
			for (const t of [
				"agents",
				"tasks",
				"activity",
				"runs",
				"punti",
				"documenti",
				"note",
				"orgs"
			])
				out[t] = await adapter.client.raw(`SELECT * FROM ${t} ORDER BY 1`);
			return out;
		};
		const intatto = await copia();
		await expect(rinomina("Leo", "Andrea")).rejects.toThrow(/obiettivi/i);
		expect(await copia()).toStrictEqual(intatto);
	});

	test("un'organizzazione diversa da quella della richiesta è rifiutata", async () => {
		await semina("Leo", "Sofia");
		await expect(
			call(
				"db-agents.rinomina",
				{ orgId: "altra", vecchio: "Leo", nuovo: "Andrea" },
				{ meta: { orgId: ORG } }
			)
		).rejects.toThrow();
		expect((await stato()).agents[0].nome).toBe("Leo");
	});

	test("senza righe da cambiare non tocca niente e non nomina task", async () => {
		await semina("Leo", "Sofia");
		const prima = await stato();
		const { tasks } = await rinomina("Nessuno", "Andrea");
		expect(tasks).toStrictEqual([]);
		expect(await stato()).toStrictEqual(prima);
	});

	test("vecchio e nuovo uguali o vuoti: errore, nessuna scrittura", async () => {
		await semina("Leo", "Sofia");
		const prima = await stato();
		await expect(rinomina("Leo", "Leo")).rejects.toThrow();
		await expect(rinomina("", "Andrea")).rejects.toThrow();
		await expect(rinomina("Leo", "")).rejects.toThrow();
		expect(await stato()).toStrictEqual(prima);
	});

	// Il nome con lettere non ASCII e quello con «_» (un carattere jolly di LIKE)
	// passano da rami diversi del filtro sul testo.
	test.each(["Niccolò", "Leo_x"])("nome con caratteri particolari: %s", async nome => {
		await semina(nome, "Sofia");
		await rinomina(nome, "Andrea");
		const dopo = await stato();
		expect(dopo.tasks.find(t => t.id === "t-1").richiesta).toBe(
			`Chiedi a @Andrea e a @${nome}ardo, Andrea non cambia`
		);
		expect(dopo.tasks.find(t => t.id === "t-2").richiesta).toBe("@Andrea guarda qui");
		expect(dopo.agents[0].istruzioni).toBe(
			`Sei Andrea. Non confonderti con ${nome}ardo, ${nome.toUpperCase()} o un_${nome}.`
		);
		expect(dopo.activity[0].text).toBe(`Andrea ha scritto a ${nome}ardo e a Andrea.`);
		expect(dopo.agents[1].rispondeA).toBe("Andrea");
	});

	test("un'altra connessione scrive nel frattempo: la rinomina aspetta e riesce", async () => {
		await semina("Leo", "Sofia");
		const knex = require("knex");
		const { orgDbPath } = require("../../lib/paths");
		const connetti = () =>
			knex({
				client: "sqlite3",
				connection: { filename: orgDbPath(ORG) },
				useNullAsDefault: true,
				pool: {
					min: 1,
					max: 1,
					afterCreate: (connection, done) =>
						connection.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;", done)
				}
			});
		const A = connetti();
		const B = connetti();
		try {
			let scritto;
			const haScritto = new Promise(resolve => (scritto = resolve));
			// B tiene il blocco in scrittura per un po' e poi conferma. Senza il
			// blocco preso per primo, la rinomina leggerebbe, B confermerebbe e la sua
			// prima scrittura fallirebbe subito con SQLITE_BUSY.
			const scrittoreB = B.transaction(async trx => {
				await trx("tasks").where({ id: "t-3" }).update({ titolo: "Cambiato da B" });
				scritto();
				await new Promise(resolve => setTimeout(resolve, 400));
			});
			await haScritto;
			const rinominaA = A.transaction(trx => rinominaDipendente(trx, "Leo", "Andrea"));
			await Promise.all([scrittoreB, rinominaA]);
			const dopo = await stato();
			expect(dopo.agents[0].nome).toBe("Andrea");
			expect(dopo.tasks.find(t => t.id === "t-1").agente).toBe("Andrea");
			expect(dopo.tasks.find(t => t.id === "t-3").titolo).toBe("Cambiato da B");
		} finally {
			await A.destroy();
			await B.destroy();
		}
	});
});
