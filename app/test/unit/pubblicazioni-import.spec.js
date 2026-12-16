"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-pubblicazioni-import-");
const services = dbServices();
const { createArchivio, STAGING_DIR } = require("../../lib/archivio");
const { orgMeta } = require("../../lib/db");
const { createPubblicazioni } = require("../../lib/pubblicazioni");
const {
	PUBBLICAZIONI_FILE,
	GRAFICHE_FILE,
	createImportPubblicazioni,
	idCollegati,
	usciteCollegate
} = require("../../lib/pubblicazioni-import");
const { createRepo } = require("../../lib/repo");
const { taskDir } = require("../../lib/store");

const ORG = "qrevely";
const ALESSANDRO = { nome: "Alessandro", tipo: "persona" };
const ALESSIA = "2026-11-24-social-qr-volantini";
const MARIA = "2026-11-24-grafiche-qr-volantini";

let root;
let broker;
let archivio;
let pubblicazioni;
let importa;

const call = (action, params, opts) => broker.call(action, params, opts);
const rows = (table, query = {}) =>
	call(`db-${table}.find`, { query: { orgId: ORG, ...query } }, orgMeta(ORG));
const byId = (a, b) => a.id - b.id;

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	root = path.join(data.dir, "orgs");
	fs.mkdirSync(root, { recursive: true });
	await seedOrg(call, { id: ORG });
	archivio = createArchivio({ aiRoot: root, call, emit: () => {}, warn: () => {} });
	pubblicazioni = createPubblicazioni({ call, archivio });
	importa = createImportPubblicazioni({ aiRoot: root, call, archivio, pubblicazioni });
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

// Il task come lo legge il flusso (lib/repo).
async function task(id, fields = {}) {
	await call(
		"db-tasks.create",
		{
			id,
			orgId: ORG,
			titolo: id,
			agente: "Alessia",
			fase: "fatto",
			creato: "2026-11-24T09:00:00.000Z",
			richiesta: "",
			...fields
		},
		orgMeta(ORG)
	);
	return createRepo({ aiRoot: root, call }).getTask(ORG, id);
}

// Il task di Maria aspetta quello di Alessia.
const aspetta = (id, fields = {}) =>
	task(MARIA, {
		agente: "Maria",
		attese: [{ id: "a1", tipo: "task", taskId: id, fatta: null }],
		...fields
	});

function scrivi(id, rel, content) {
	const file = path.join(taskDir(root, ORG, id), "deliverables", rel);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

// I documenti della consegna nell'archivio, come fa il flusso: il loro perFile.
async function consegna(t, agente) {
	const { perFile } = await archivio.importDelivery(ORG, t, { agente });
	return perFile;
}

const importate = async id => (await rows("tasks", { id }))[0].pubblicazioniImportate;

// Il file di esempio della spec: due post LinkedIn, il secondo usa l'immagine del primo.
const ESEMPIO = [
	{
		campagna: {
			nome: "QR volantini",
			link: "https://qrevely.com/qr-code-volantini-direct-mail-brochure/"
		},
		canale: "linkedin",
		account: "Pagina QRevely",
		formato: "post",
		data: "2026-11-25",
		ora: "10:30",
		avvertenze: [
			"Non prima delle 9:00 del 25/11, quando l'articolo va online.",
			"Il link solo nel primo commento."
		],
		testo: "Hai messo lo stesso QR code su volantino, cartolina e brochure? …",
		variante: "",
		primoCommento: "L'articolo completo: … https://qrevely.com/?utm_source=linkedin",
		link: "https://qrevely.com/?utm_source=linkedin&utm_medium=social",
		grafiche: [
			{
				tipo: "immagine",
				descrizione: "I tre stampati con tre etichette… 1080×1350",
				alt: "Un volantino, una cartolina e una brochure…"
			}
		]
	},
	{
		campagna: { nome: "QR volantini" },
		canale: "linkedin",
		account: "Profilo Bullet Group",
		formato: "post",
		data: "2026-11-25",
		ora: "12:30",
		testo: "…",
		grafiche: [{ stessaDi: { uscita: 1, posizione: 1 } }]
	}
];

// Un carosello Instagram di tre slide, da riempire.
const CAROSELLO = {
	campagna: { nome: "QR volantini" },
	canale: "instagram",
	account: "QRevely",
	formato: "carosello",
	data: "2026-11-26",
	ora: "18:00",
	testo: "Tre stampati, un QR code solo.",
	grafiche: [{ descrizione: "Slide 1" }, { descrizione: "Slide 2" }, { descrizione: "Slide 3" }]
};

const uscite = (t, opts = {}) =>
	importa.importUscite(ORG, t, { agente: "Alessia", perFile: new Map(), ...opts });

describe("importUscite", () => {
	test("il file di esempio: una campagna con la sua cartella, due uscite, la seconda grafica con stessaDi", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, ESEMPIO);
		expect(await uscite(t)).toStrictEqual({ create: 2, aggiornate: 0, avvisi: [] });

		const [campagna, ...altre] = await rows("campagne");
		expect(altre).toStrictEqual([]);
		expect(campagna).toMatchObject({
			nome: "QR volantini",
			link: "https://qrevely.com/qr-code-volantini-direct-mail-brochure/",
			creatoDa: "Alessia",
			cartellaId: await archivio.folderByPath(ORG, "Social/QR volantini")
		});
		const [pagina, profilo] = (await rows("uscite")).sort(byId);
		expect(pagina).toMatchObject({
			campagnaId: campagna.id,
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			data: "2026-11-25",
			ora: "10:30",
			avvertenze: ESEMPIO[0].avvertenze,
			taskId: ALESSIA,
			autore: "Alessia",
			autoreTipo: "dipendente",
			modificatoDaPersona: false
		});
		expect(profilo).toMatchObject({ account: "Profilo Bullet Group", ora: "12:30" });
		const [immagine] = await rows("grafiche", { uscitaId: pagina.id });
		const [riuso] = await rows("grafiche", { uscitaId: profilo.id });
		expect(immagine).toMatchObject({
			posizione: 1,
			tipo: "immagine",
			descrizione: "I tre stampati con tre etichette… 1080×1350",
			documentoId: null,
			stessaDi: null
		});
		expect(riuso).toMatchObject({ posizione: 1, documentoId: null, stessaDi: immagine.id });
		expect(await importate(ALESSIA)).toMatchObject([
			{ voce: 1, uscitaId: pagina.id },
			{ voce: 2, uscitaId: profilo.id }
		]);
	});

	test("una campagna che c'è già si riusa (senza maiuscole), e prende il link se non ne ha", async () => {
		const prima = await pubblicazioni.campagnaPerNome(
			ORG,
			{ nome: "qr Volantini" },
			ALESSANDRO
		);
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, ESEMPIO);
		expect(await uscite(t)).toMatchObject({ create: 2, avvisi: [] });
		const campagne = await rows("campagne");
		expect(campagne).toHaveLength(1);
		expect(campagne[0]).toMatchObject({
			id: prima.id,
			nome: "qr Volantini",
			link: ESEMPIO[0].campagna.link
		});
		expect((await rows("uscite")).map(u => u.campagnaId)).toStrictEqual([prima.id, prima.id]);
	});

	test("aggiornare per id non tocca la gemella", async () => {
		const t = await task(ALESSIA);
		const post = { ...ESEMPIO[0], grafiche: undefined };
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [
			{ ...post, data: "2026-11-25", grafiche: [{ descrizione: "Immagine del 25" }] },
			{ ...post, data: "2026-11-27", grafiche: [{ descrizione: "Immagine del 27" }] }
		]);
		await uscite(t);
		const [del25, del27] = (await rows("uscite")).sort(byId);

		const correzione = await task("2026-11-26-correggi-post", { agente: "Alessia" });
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [{ id: del27.id, testo: "nuovo" }]);
		expect(await uscite(correzione)).toStrictEqual({ create: 0, aggiornate: 1, avvisi: [] });

		const dopo27 = await pubblicazioni.get(ORG, del27.id);
		expect(dopo27).toMatchObject({
			testo: "nuovo",
			data: "2026-11-27",
			account: "Pagina QRevely",
			avvertenze: ESEMPIO[0].avvertenze,
			taskId: ALESSIA,
			modificatoDaPersona: false
		});
		// Le grafiche restano, la voce non le nomina.
		expect(dopo27.grafiche.map(g => g.descrizione)).toStrictEqual(["Immagine del 27"]);
		const dopo25 = await pubblicazioni.get(ORG, del25.id);
		expect(dopo25).toMatchObject({ testo: ESEMPIO[0].testo, data: "2026-11-25" });
		expect(dopo25.modificato).toBe(del25.modificato);
		expect(await rows("uscite")).toHaveLength(2);
	});

	test("aggiornare per id: le grafiche alla stessa posizione tengono il documento", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [CAROSELLO]);
		await uscite(t);
		const [u] = await rows("uscite");
		const doc = await archivio.create(ORG, {
			nomeFile: "slide-1.png",
			contenuto: Buffer.from("png"),
			autore: "Maria",
			autoreTipo: "dipendente"
		});
		const [s1, s2, s3] = (await pubblicazioni.get(ORG, u.id)).grafiche;
		await pubblicazioni.setGrafiche(ORG, u.id, [{ ...s1, documentoId: doc.id }, s2, s3], {
			nome: "Maria",
			tipo: "dipendente"
		});

		const correzione = await task("2026-11-26-correggi-carosello");
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [
			{ id: u.id, grafiche: [{ alt: "Tre stampati" }, { descrizione: "Slide 2, nuova" }] }
		]);
		expect(await uscite(correzione)).toMatchObject({ aggiornate: 1, avvisi: [] });
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo.grafiche).toMatchObject([
			{
				id: s1.id,
				posizione: 1,
				descrizione: "Slide 1",
				alt: "Tre stampati",
				documentoId: doc.id,
				agganciataDa: "Maria"
			},
			{ id: s2.id, posizione: 2, descrizione: "Slide 2, nuova", documentoId: null }
		]);
		expect(dopo.grafiche).toHaveLength(2);
	});

	// La regola del prompt: con "id", {} lascia la posizione com'è.
	test("aggiornare per id: {} lascia la posizione com'è, cambia solo la slide 3", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [CAROSELLO]);
		await uscite(t);
		const [u] = await rows("uscite");
		const doc = await archivio.create(ORG, {
			nomeFile: "slide-2.png",
			contenuto: Buffer.from("png"),
			autore: "Maria",
			autoreTipo: "dipendente"
		});
		const [s1, s2, s3] = (await pubblicazioni.get(ORG, u.id)).grafiche;
		await pubblicazioni.setGrafiche(ORG, u.id, [s1, { ...s2, documentoId: doc.id }, s3], {
			nome: "Maria",
			tipo: "dipendente"
		});

		const correzione = await task("2026-11-26-correggi-slide-3");
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [
			{ id: u.id, grafiche: [{}, {}, { descrizione: "Slide 3, nuova" }] }
		]);
		expect(await uscite(correzione)).toMatchObject({ aggiornate: 1, avvisi: [] });
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo.grafiche).toMatchObject([
			{ id: s1.id, posizione: 1, descrizione: "Slide 1", documentoId: null },
			{ id: s2.id, posizione: 2, descrizione: "Slide 2", documentoId: doc.id },
			{ id: s3.id, posizione: 3, descrizione: "Slide 3, nuova", documentoId: null }
		]);
		expect(dopo.grafiche[1].documento).toMatchObject({ id: doc.id });
		expect(dopo.grafiche).toHaveLength(3);
	});

	test("riprova non duplica: lo stesso file due volte, le stesse uscite", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, ESEMPIO);
		await uscite(t);
		const prima = (await rows("uscite")).sort(byId);
		expect(await uscite(t)).toStrictEqual({ create: 0, aggiornate: 0, avvisi: [] });
		expect((await rows("uscite")).sort(byId)).toStrictEqual(prima);
		expect(await rows("grafiche")).toHaveLength(2);
		expect(await rows("campagne")).toHaveLength(1);

		// Un'uscita eliminata da una persona non torna.
		await pubblicazioni.removeUscita(ORG, prima[1].id);
		expect(await uscite(t)).toStrictEqual({ create: 0, aggiornate: 0, avvisi: [] });
		expect((await rows("uscite")).map(u => u.id)).toStrictEqual([prima[0].id]);

		// Un file cambiato nel giro dopo aggiorna le uscite che aveva creato.
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [{ ...ESEMPIO[0], testo: "Rifatto" }]);
		expect(await uscite(t)).toStrictEqual({ create: 0, aggiornate: 1, avvisi: [] });
		expect(await rows("uscite")).toMatchObject([{ id: prima[0].id, testo: "Rifatto" }]);
	});

	test("una voce con la data sbagliata si scarta, le altre entrano; un file rotto è un avviso", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [
			ESEMPIO[0],
			// Scartata: il file che manca non dà un avviso in più.
			{
				...ESEMPIO[0],
				account: "Profilo",
				data: "2026-13-40",
				grafiche: [{ file: "x.png" }]
			},
			"non è un'uscita",
			{ ...ESEMPIO[0], campagna: undefined },
			{ ...ESEMPIO[0], account: "Pagina Bullet Group", data: "2026-11-28" }
		]);
		const esito = await uscite(t);
		expect(esito).toMatchObject({ create: 2, aggiornate: 0 });
		expect(esito.avvisi).toStrictEqual([
			"voce 2 scartata: Data non valida: AAAA-MM-GG",
			"voce 3 scartata: non è un'uscita",
			"voce 4 scartata: manca la campagna"
		]);
		expect((await rows("uscite")).map(u => u.account).sort()).toStrictEqual([
			"Pagina Bullet Group",
			"Pagina QRevely"
		]);

		const rotto = await task("2026-11-24-rotto");
		scrivi(rotto.id, PUBBLICAZIONI_FILE, "[{ non è JSON");
		const esitoRotto = await uscite(rotto);
		expect(esitoRotto).toMatchObject({ create: 0, aggiornate: 0 });
		expect(esitoRotto.avvisi).toHaveLength(1);
		expect(esitoRotto.avvisi[0]).toMatch(/^pubblicazioni\.json non valido/);

		// Un oggetto al posto dell'elenco, e un file che manca.
		scrivi(rotto.id, PUBBLICAZIONI_FILE, { campagna: "QR volantini" });
		expect((await uscite(rotto)).avvisi).toHaveLength(1);
		const senza = await task("2026-11-24-senza");
		expect(await uscite(senza)).toStrictEqual({ create: 0, aggiornate: 0, avvisi: [] });
	});

	test("un'uscita pubblicata con id non cambia: avviso", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [ESEMPIO[0]]);
		await uscite(t);
		const [u] = await rows("uscite");
		await pubblicazioni.segnaPubblicato(ORG, u.id, {}, ALESSANDRO);

		const correzione = await task("2026-11-26-correggi-post");
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [
			{ id: u.id, testo: "nuovo" },
			{ id: 9999, testo: "x" }
		]);
		const esito = await uscite(correzione);
		expect(esito).toMatchObject({ create: 0, aggiornate: 0 });
		expect(esito.avvisi).toStrictEqual([
			`uscita ${u.id} già pubblicata: non aggiornata`,
			"voce 2 scartata: l'uscita 9999 non c'è"
		]);
		expect((await rows("uscite"))[0].testo).toBe(ESEMPIO[0].testo);
	});

	test("un'uscita modificata da una persona si aggiorna solo se il task la nomina, e il diario lo dice", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [ESEMPIO[0]]);
		await uscite(t);
		const [u] = await rows("uscite");
		await pubblicazioni.updateUscita(ORG, u.id, { ora: "11:00" }, ALESSANDRO);
		const aggiornata = `uscita ${u.id} modificata da una persona: aggiornata perché il task la nomina`;

		// La descrizione la collega con il link della scheda.
		const conLink = await task("2026-11-26-correggi-post", {
			richiesta: `Correggi il testo: /o/${ORG}/pubblicazioni/${u.id}`
		});
		scrivi(conLink.id, PUBBLICAZIONI_FILE, [{ id: u.id, testo: "nuovo" }]);
		expect(await uscite(conLink)).toStrictEqual({
			create: 0,
			aggiornate: 1,
			avvisi: [aggiornata]
		});
		expect(await rows("uscite")).toMatchObject([{ testo: "nuovo", ora: "11:00" }]);

		// Il titolo nomina la sua campagna, senza maiuscole.
		const perNome = await task("2026-11-27-post-qr-volantini", {
			titolo: "Rivedi i post di qr volantini"
		});
		scrivi(perNome.id, PUBBLICAZIONI_FILE, [{ id: u.id, testo: "per nome" }]);
		expect(await uscite(perNome)).toStrictEqual({
			create: 0,
			aggiornate: 1,
			avvisi: [aggiornata]
		});
		expect(await rows("uscite")).toMatchObject([{ testo: "per nome", ora: "11:00" }]);
	});

	test("un'uscita modificata da una persona che il task non nomina non si aggiorna", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [ESEMPIO[0], { ...ESEMPIO[0], data: "2026-11-27" }]);
		await uscite(t);
		const [u, gemella] = (await rows("uscite")).sort(byId);
		await pubblicazioni.updateUscita(ORG, u.id, { ora: "11:00" }, ALESSANDRO);

		// Un task su un'altra campagna che conosce l'id dal prompt dell'analisi.
		const altro = await task("2026-11-26-post-citta", {
			titolo: "I post della campagna Città",
			richiesta: "Due post per Città"
		});
		scrivi(altro.id, PUBBLICAZIONI_FILE, [
			{ id: u.id, testo: "di un'altra campagna" },
			// Toccata solo da agenti: si aggiorna per id.
			{ id: gemella.id, testo: "la gemella" }
		]);
		expect(await uscite(altro)).toStrictEqual({
			create: 0,
			aggiornate: 1,
			avvisi: [
				`voce 1: uscita ${u.id} modificata da una persona e non nominata dal task: non aggiornata`
			]
		});
		const dopo = (await rows("uscite")).sort(byId);
		expect(dopo[0]).toMatchObject({ testo: ESEMPIO[0].testo, ora: "11:00" });
		expect(dopo[1]).toMatchObject({ testo: "la gemella" });
		// La voce saltata non si segna: un giro dopo, con il task che la nomina, si riprova.
		expect((await importate(altro.id)).map(e => e.voce)).toStrictEqual([2]);
	});

	test("un'uscita segnata pubblicata mentre la consegna la legge non si aggiorna", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [ESEMPIO[0]]);
		await uscite(t);
		const [u] = await rows("uscite");
		// Alessandro la segna pubblicata subito dopo che l'import l'ha letta.
		let segnata = false;
		const svelta = {
			...pubblicazioni,
			async get(orgId, id) {
				const letta = await pubblicazioni.get(orgId, id);
				if (!segnata) {
					segnata = true;
					await pubblicazioni.segnaPubblicato(orgId, id, {}, ALESSANDRO);
				}
				return letta;
			}
		};
		const imp = createImportPubblicazioni({ aiRoot: root, call, archivio, pubblicazioni: svelta });
		const correzione = await task("2026-11-26-correggi-post");
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [{ id: u.id, testo: "nuovo" }]);
		expect(
			await imp.importUscite(ORG, correzione, { agente: "Alessia", perFile: new Map() })
		).toStrictEqual({
			create: 0,
			aggiornate: 0,
			avvisi: [`uscita ${u.id} già pubblicata: non aggiornata`]
		});
		expect((await rows("uscite"))[0].testo).toBe(ESEMPIO[0].testo);
	});

	test("ogni voce entrata si segna subito: un giro che si ferma a metà non la rifà", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, ESEMPIO);
		// Quello che è segnato sul task quando la seconda voce si crea.
		let segnatoPrima;
		let create = 0;
		const spia = {
			...pubblicazioni,
			async createUscita(...args) {
				if (++create === 2) segnatoPrima = await importate(ALESSIA);
				return pubblicazioni.createUscita(...args);
			}
		};
		const imp = createImportPubblicazioni({ aiRoot: root, call, archivio, pubblicazioni: spia });
		expect(await imp.importUscite(ORG, t, { agente: "Alessia" })).toMatchObject({ create: 2 });
		const [prima] = (await rows("uscite")).sort(byId);
		expect(segnatoPrima).toMatchObject([{ voce: 1, uscitaId: prima.id }]);
		expect(await importate(ALESSIA)).toHaveLength(2);
	});

	test("grafiche[].file: il documento della consegna; un nome che non c'è lascia il posto vuoto", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, `${STAGING_DIR}/mia.png`, "png di Alessia");
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [
			{
				...ESEMPIO[0],
				formato: "carosello",
				grafiche: [
					{ file: "mia.png" },
					{ file: "manca.png" },
					{ stessaDi: { uscita: 2, posizione: 1 } }
				]
			}
		]);
		const perFile = await consegna(t, "Alessia");
		const esito = await uscite(t, { perFile });
		expect(esito).toMatchObject({ create: 1 });
		expect(esito.avvisi).toStrictEqual([
			"voce 1, grafica 2: manca.png non è fra i documenti della consegna, il posto resta vuoto",
			"voce 1, grafica 3: stessaDi vale solo verso una grafica di un'uscita precedente del file, il posto resta vuoto"
		]);
		const [u] = await rows("uscite");
		const { grafiche } = await pubblicazioni.get(ORG, u.id);
		expect(grafiche).toMatchObject([
			{
				posizione: 1,
				documentoId: perFile.get("mia.png"),
				agganciataDa: "Alessia",
				agganciataTipo: "dipendente"
			},
			{ posizione: 2, documentoId: null },
			{ posizione: 3, documentoId: null, stessaDi: null }
		]);
	});

	test("grafiche[].file: il documento di Alessia prende titolo, cartella della campagna e tag", async () => {
		const t = await task(ALESSIA);
		scrivi(ALESSIA, `${STAGING_DIR}/mia.png`, "png di Alessia");
		scrivi(ALESSIA, `${STAGING_DIR}/seconda.png`, "seconda slide");
		// documenti.json la metterebbe altrove: conta la campagna, come per Maria.
		await archivio.createFolder(ORG, { nome: "Bozze" });
		scrivi(ALESSIA, "documenti.json", [
			{ file: "mia.png", titolo: "Bozza", cartella: "Bozze" }
		]);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [
			{
				...ESEMPIO[0],
				formato: "carosello",
				grafiche: [{ file: "mia.png" }, { file: "seconda.png" }]
			}
		]);
		const perFile = await consegna(t, "Alessia");
		expect(await uscite(t, { perFile })).toStrictEqual({
			create: 1,
			aggiornate: 0,
			avvisi: []
		});
		const cartella = await archivio.folderByPath(ORG, "Social/QR volantini");
		const doc = async nome => (await rows("documenti", { id: perFile.get(nome) }))[0];
		expect(await doc("mia.png")).toMatchObject({
			titolo: "QR volantini · LinkedIn Pagina QRevely · slide 1",
			cartellaId: cartella,
			tag: ["qr-volantini", "linkedin"],
			modificatoDa: "Alessia"
		});
		expect(await doc("seconda.png")).toMatchObject({
			titolo: "QR volantini · LinkedIn Pagina QRevely · slide 2",
			cartellaId: cartella,
			tag: ["qr-volantini", "linkedin"]
		});

		// Con id: un post di un'immagine sola, dal file di un'altra consegna.
		const [u] = await rows("uscite");
		const correzione = await task("2026-11-26-nuova-immagine");
		scrivi(correzione.id, `${STAGING_DIR}/nuova.png`, "immagine nuova");
		scrivi(correzione.id, PUBBLICAZIONI_FILE, [
			{ id: u.id, formato: "post", grafiche: [{ file: "nuova.png" }] }
		]);
		const nuovi = await consegna(correzione, "Alessia");
		expect(await uscite(correzione, { perFile: nuovi })).toMatchObject({
			aggiornate: 1,
			avvisi: []
		});
		const [nuova] = await rows("documenti", { id: nuovi.get("nuova.png") });
		expect(nuova).toMatchObject({
			titolo: "QR volantini · LinkedIn Pagina QRevely · immagine",
			cartellaId: cartella,
			tag: ["qr-volantini", "linkedin"]
		});
	});
});

describe("usciteDelTask", () => {
	test("le uscite del task che aspetta, e quelle che la descrizione collega", async () => {
		const alessia = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [CAROSELLO]);
		await uscite(alessia);
		const [delTask] = await rows("uscite");
		// Un'uscita creata dalla bacheca, e una pubblicata.
		const campagna = await pubblicazioni.campagnaPerNome(
			ORG,
			{ nome: "QR volantini" },
			ALESSANDRO
		);
		const bacheca = await pubblicazioni.createUscita(
			ORG,
			{ campagnaId: campagna.id, canale: "youtube", account: "QRevely", formato: "video" },
			ALESSANDRO
		);
		const pubblicata = await pubblicazioni.createUscita(
			ORG,
			{ campagnaId: campagna.id, canale: "tiktok", account: "QRevely", formato: "video" },
			ALESSANDRO
		);
		await pubblicazioni.segnaPubblicato(ORG, pubblicata.id, {}, ALESSANDRO);

		const senzaLink = await task("2026-11-27-video", {
			agente: "Maria",
			richiesta: "Fai il video"
		});
		expect(await importa.usciteDelTask(ORG, senzaLink)).toStrictEqual([]);

		const maria = await aspetta(ALESSIA, {
			richiesta:
				`Il video: http://localhost:4700/o/${ORG}/pubblicazioni/${bacheca.id}\n` +
				`Non questa: /o/altra/pubblicazioni/${delTask.id + 100}, ` +
				`né questa: /o/${ORG}/pubblicazioni/${pubblicata.id}`
		});
		const trovate = await importa.usciteDelTask(ORG, maria);
		expect(trovate.map(u => u.id)).toStrictEqual([delTask.id, bacheca.id]);
		// Come get: piatte, con grafiche, stato e campagna.
		expect(trovate[0]).toMatchObject({
			canale: "instagram",
			stato: "manca-grafica",
			campagna: { nome: "QR volantini" }
		});
		expect(trovate[0].grafiche).toHaveLength(3);
	});
});

describe("importGrafiche", () => {
	const grafiche = (t, perFile) => importa.importGrafiche(ORG, t, { agente: "Maria", perFile });

	async function carosello() {
		const alessia = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [CAROSELLO]);
		await uscite(alessia);
		const [u] = await rows("uscite");
		return u;
	}

	test("Maria aspetta il task di Alessia: aggancia la slide 3 e mette in cartella le immagini non usate", async () => {
		const u = await carosello();
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-3.png`, "la slide 3");
		scrivi(MARIA, `${STAGING_DIR}/scarto.png`, "una prova scartata");
		scrivi(MARIA, `${STAGING_DIR}/note.txt`, "appunti");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 3, file: "slide-3.png" }]);
		const perFile = await consegna(maria, "Maria");

		expect(await grafiche(maria, perFile)).toStrictEqual({ agganciate: 1, avvisi: [] });
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo.grafiche[2]).toMatchObject({
			posizione: 3,
			documentoId: perFile.get("slide-3.png"),
			agganciataDa: "Maria",
			agganciataTipo: "dipendente"
		});
		expect(dopo.modificatoDaPersona).toBe(false);

		const cartella = await archivio.folderByPath(ORG, "Social/QR volantini");
		const doc = async nome => (await rows("documenti", { id: perFile.get(nome) }))[0];
		expect(await doc("slide-3.png")).toMatchObject({
			titolo: "QR volantini · Instagram QRevely · slide 3",
			cartellaId: cartella,
			tag: ["qr-volantini", "instagram"]
		});
		expect(await doc("scarto.png")).toMatchObject({
			titolo: "QR volantini · non usata · 1",
			cartellaId: cartella,
			tag: ["non-usata"]
		});
		// Gli altri file seguono le regole di sempre.
		expect(await doc("note.txt")).toMatchObject({ titolo: "note.txt", cartellaId: null });
	});

	test("un'uscita sola: il titolo dice immagine o video", async () => {
		const alessia = await task(ALESSIA);
		scrivi(ALESSIA, PUBBLICAZIONI_FILE, [ESEMPIO[0]]);
		await uscite(alessia);
		const [u] = await rows("uscite");
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/post.png`, "il post");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 1, file: "post.png" }]);
		const perFile = await consegna(maria, "Maria");
		expect(await grafiche(maria, perFile)).toMatchObject({ agganciate: 1 });
		const [doc] = await rows("documenti", { id: perFile.get("post.png") });
		expect(doc.titolo).toBe("QR volantini · LinkedIn Pagina QRevely · immagine");
	});

	test("riprova non duplica: lo stesso aggancio non si ripete", async () => {
		const u = await carosello();
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-1.png`, "la slide 1");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 1, file: "slide-1.png" }]);
		const perFile = await consegna(maria, "Maria");
		expect(await grafiche(maria, perFile)).toMatchObject({ agganciate: 1 });
		expect(await importate(MARIA)).toMatchObject([{ uscita: u.id, posizione: 1 }]);

		// Una persona mette un'altra immagine; la stessa consegna rifatta non la toglie.
		const sua = await archivio.create(ORG, {
			nomeFile: "di-alessandro.png",
			contenuto: Buffer.from("png"),
			autore: "Alessandro",
			autoreTipo: "persona"
		});
		const [s1, s2, s3] = (await pubblicazioni.get(ORG, u.id)).grafiche;
		await pubblicazioni.setGrafiche(
			ORG,
			u.id,
			[{ ...s1, documentoId: sua.id }, s2, s3],
			ALESSANDRO
		);
		const ancora = await consegna(maria, "Maria");
		expect(await grafiche(maria, ancora)).toStrictEqual({ agganciate: 0, avvisi: [] });
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo.grafiche[0]).toMatchObject({ documentoId: sua.id, agganciataTipo: "persona" });
		expect(await importate(MARIA)).toHaveLength(1);
	});

	test("un'uscita di un altro task: avviso, niente aggancio", async () => {
		await carosello();
		const campagna = await pubblicazioni.campagnaPerNome(ORG, { nome: "Altra" }, ALESSANDRO);
		const altra = await pubblicazioni.createUscita(
			ORG,
			{
				campagnaId: campagna.id,
				taskId: "2026-11-01-altro",
				canale: "facebook",
				account: "QRevely",
				formato: "post",
				grafiche: [{ descrizione: "immagine" }]
			},
			{ nome: "Alessia", tipo: "dipendente" }
		);
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/fb.png`, "per facebook");
		scrivi(MARIA, GRAFICHE_FILE, [
			{ uscita: altra.id, posizione: 1, file: "fb.png" },
			{ uscita: "x", file: "fb.png" }
		]);
		const perFile = await consegna(maria, "Maria");
		expect(await grafiche(maria, perFile)).toStrictEqual({
			agganciate: 0,
			avvisi: [
				`grafica 1 di grafiche.json: l'uscita ${altra.id} non è fra quelle del task, non agganciata`,
				"grafica 2 di grafiche.json scartata: servono uscita, posizione e file"
			]
		});
		expect((await pubblicazioni.get(ORG, altra.id)).grafiche[0].documentoId).toBeNull();
	});

	test("un posto riempito da una persona: senza link nella descrizione avviso, con il link si aggancia", async () => {
		const u = await carosello();
		const sua = await archivio.create(ORG, {
			nomeFile: "di-alessandro.png",
			contenuto: Buffer.from("png"),
			autore: "Alessandro",
			autoreTipo: "persona"
		});
		const [s1, s2, s3] = (await pubblicazioni.get(ORG, u.id)).grafiche;
		await pubblicazioni.setGrafiche(
			ORG,
			u.id,
			[s1, { ...s2, documentoId: sua.id }, s3],
			ALESSANDRO
		);

		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-2.png`, "la slide 2");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 2, file: "slide-2.png" }]);
		const perFile = await consegna(maria, "Maria");
		expect(await grafiche(maria, perFile)).toStrictEqual({
			agganciate: 0,
			avvisi: [
				`uscita ${u.id}, grafica 2: l'ha messa una persona e il task non collega l'uscita, non sostituita`
			]
		});
		expect((await pubblicazioni.get(ORG, u.id)).grafiche[1].documentoId).toBe(sua.id);

		const conLink = await task("2026-11-25-rifai-slide-2", {
			agente: "Maria",
			richiesta: `Rifai la slide 2: /o/${ORG}/pubblicazioni/${u.id}`
		});
		scrivi(conLink.id, `${STAGING_DIR}/slide-2.png`, "la slide 2, rifatta");
		scrivi(conLink.id, GRAFICHE_FILE, [{ uscita: u.id, posizione: 2, file: "slide-2.png" }]);
		const ancora = await consegna(conLink, "Maria");
		expect(await grafiche(conLink, ancora)).toStrictEqual({ agganciate: 1, avvisi: [] });
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo.grafiche[1]).toMatchObject({
			documentoId: ancora.get("slide-2.png"),
			agganciataTipo: "dipendente"
		});
		// Il documento tolto resta nell'archivio.
		expect(await rows("documenti", { id: sua.id })).toHaveLength(1);
	});

	test("un file di grafiche.json che non si aggancia va nella campagna come «non usata»", async () => {
		const u = await carosello();
		const sua = await archivio.create(ORG, {
			nomeFile: "di-alessandro.png",
			contenuto: Buffer.from("png"),
			autore: "Alessandro",
			autoreTipo: "persona"
		});
		const [s1, s2, s3] = (await pubblicazioni.get(ORG, u.id)).grafiche;
		await pubblicazioni.setGrafiche(
			ORG,
			u.id,
			[s1, { ...s2, documentoId: sua.id }, s3],
			ALESSANDRO
		);
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-1.png`, "la slide 1");
		scrivi(MARIA, `${STAGING_DIR}/posto-sbagliato.png`, "per la slide 9");
		scrivi(MARIA, `${STAGING_DIR}/di-persona.png`, "al posto di quella di Alessandro");
		scrivi(MARIA, GRAFICHE_FILE, [
			{ uscita: u.id, posizione: 1, file: "slide-1.png" },
			{ uscita: u.id, posizione: 9, file: "posto-sbagliato.png" },
			{ uscita: u.id, posizione: 2, file: "di-persona.png" }
		]);
		const perFile = await consegna(maria, "Maria");
		expect(await grafiche(maria, perFile)).toStrictEqual({
			agganciate: 1,
			avvisi: [
				`grafica 2 di grafiche.json: l'uscita ${u.id} non ha la grafica 9`,
				`uscita ${u.id}, grafica 2: l'ha messa una persona e il task non collega l'uscita, non sostituita`
			]
		});
		const cartella = await archivio.folderByPath(ORG, "Social/QR volantini");
		const doc = async nome => (await rows("documenti", { id: perFile.get(nome) }))[0];
		expect(await doc("slide-1.png")).toMatchObject({
			titolo: "QR volantini · Instagram QRevely · slide 1",
			cartellaId: cartella
		});
		const scarti = [await doc("posto-sbagliato.png"), await doc("di-persona.png")];
		for (const scarto of scarti)
			expect(scarto).toMatchObject({ cartellaId: cartella, tag: ["non-usata"] });
		expect(scarti.map(d => d.titolo).sort()).toStrictEqual([
			"QR volantini · non usata · 1",
			"QR volantini · non usata · 2"
		]);
	});

	test("un'uscita fuori dal task, senza uscite del task: il file va nella campagna di quell'uscita", async () => {
		const campagna = await pubblicazioni.campagnaPerNome(ORG, { nome: "Città" }, ALESSANDRO);
		const altra = await pubblicazioni.createUscita(
			ORG,
			{
				campagnaId: campagna.id,
				canale: "facebook",
				account: "QRevely",
				formato: "post",
				grafiche: [{ descrizione: "immagine" }]
			},
			ALESSANDRO
		);
		const solo = await task("2026-11-24-immagine-citta", { agente: "Maria" });
		scrivi(solo.id, `${STAGING_DIR}/fb.png`, "per facebook");
		scrivi(solo.id, GRAFICHE_FILE, [
			{ uscita: 9999, posizione: 1, file: "fb.png" },
			{ uscita: altra.id, posizione: 1, file: "fb.png" }
		]);
		const perFile = await consegna(solo, "Maria");
		expect(await grafiche(solo, perFile)).toStrictEqual({
			agganciate: 0,
			avvisi: [
				"grafica 1 di grafiche.json: l'uscita 9999 non è fra quelle del task, non agganciata",
				`grafica 2 di grafiche.json: l'uscita ${altra.id} non è fra quelle del task, non agganciata`
			]
		});
		const [doc] = await rows("documenti", { id: perFile.get("fb.png") });
		expect(doc).toMatchObject({
			titolo: "Città · non usata · 1",
			cartellaId: campagna.cartellaId,
			tag: ["non-usata"]
		});
		expect((await pubblicazioni.get(ORG, altra.id)).grafiche[0].documentoId).toBeNull();
	});

	test("agganciata ma non descritta: il diario lo dice così, e conta", async () => {
		const u = await carosello();
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-3.png`, "la slide 3");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 3, file: "slide-3.png" }]);
		const perFile = await consegna(maria, "Maria");
		const rotto = {
			...archivio,
			async update() {
				throw new Error("disco pieno");
			}
		};
		const imp = createImportPubblicazioni({ aiRoot: root, call, archivio: rotto, pubblicazioni });
		expect(await imp.importGrafiche(ORG, maria, { agente: "Maria", perFile })).toStrictEqual({
			agganciate: 1,
			avvisi: [
				`uscita ${u.id}, grafica 3 agganciata, ma titolo e cartella del documento non si sono aggiornati: disco pieno`
			]
		});
		expect((await pubblicazioni.get(ORG, u.id)).grafiche[2].documentoId).toBe(
			perFile.get("slide-3.png")
		);
	});

	test("un'uscita segnata pubblicata mentre la consegna la legge non prende la grafica", async () => {
		const u = await carosello();
		const maria = await aspetta(ALESSIA);
		scrivi(MARIA, `${STAGING_DIR}/slide-3.png`, "la slide 3");
		scrivi(MARIA, GRAFICHE_FILE, [{ uscita: u.id, posizione: 3, file: "slide-3.png" }]);
		const perFile = await consegna(maria, "Maria");
		let segnata = false;
		const svelta = {
			...pubblicazioni,
			async get(orgId, id) {
				const letta = await pubblicazioni.get(orgId, id);
				if (!segnata) {
					segnata = true;
					await pubblicazioni.segnaPubblicato(orgId, id, {}, ALESSANDRO);
				}
				return letta;
			}
		};
		const imp = createImportPubblicazioni({ aiRoot: root, call, archivio, pubblicazioni: svelta });
		expect(await imp.importGrafiche(ORG, maria, { agente: "Maria", perFile })).toStrictEqual({
			agganciate: 0,
			avvisi: [`uscita ${u.id} già pubblicata: grafica 3 non agganciata`]
		});
		expect((await pubblicazioni.get(ORG, u.id)).grafiche[2].documentoId).toBeNull();
		expect((await importate(MARIA)) ?? []).toStrictEqual([]);
	});

	test("senza uscite del task le immagini seguono le regole di sempre; file rotto o mancante", async () => {
		const solo = await task("2026-11-24-immagini", { agente: "Maria" });
		scrivi(solo.id, `${STAGING_DIR}/a.png`, "a");
		scrivi(solo.id, GRAFICHE_FILE, "rotto");
		const perFile = await consegna(solo, "Maria");
		const esito = await grafiche(solo, perFile);
		expect(esito.agganciate).toBe(0);
		expect(esito.avvisi).toHaveLength(1);
		expect(esito.avvisi[0]).toMatch(/^grafiche\.json non valido/);
		const [doc] = await rows("documenti", { id: perFile.get("a.png") });
		expect(doc).toMatchObject({ titolo: "a.png", cartellaId: null });

		const senza = await task("2026-11-24-niente", { agente: "Maria" });
		expect(await grafiche(senza, new Map())).toStrictEqual({ agganciate: 0, avvisi: [] });
	});
});

// Le uscite delle campagne di un task, per il prompt di chi scrive i post: una
// funzione sul risultato di pubblicazioni.list, senza database.
describe("usciteCollegate", () => {
	const campagne = [
		{ id: 1, nome: "QR volantini" },
		{ id: 2, nome: "Città" },
		{ id: 3, nome: "Menù del giorno" },
		{ id: 4, nome: "QR" }
	];
	const uscita = (id, campagnaId, pubblicato = null) => ({
		id,
		campagnaId,
		canale: "linkedin",
		pubblicato
	});
	const lista = {
		campagne,
		uscite: [
			uscita(10, 1),
			uscita(11, 1),
			uscita(12, 1, "2026-11-20T09:00:00.000Z"),
			uscita(20, 2),
			uscita(30, 3),
			uscita(40, 4)
		]
	};
	const ids = task => usciteCollegate(ORG, task, lista).map(u => u.id);

	test("un link alla scheda porta le non pubblicate della sua campagna, con la campagna", () => {
		const task = {
			titolo: "Correggi il post",
			richiesta: `Il post http://localhost:4700/o/${ORG}/pubblicazioni/11 va spostato.`
		};
		expect(ids(task)).toStrictEqual([10, 11]);
		expect(usciteCollegate(ORG, task, lista)[0].campagna).toStrictEqual(campagne[0]);
	});

	test("il nome della campagna nel titolo o nella descrizione, senza maiuscole né accenti", () => {
		// Anche «QR» è un nome intero dentro «qr VOLANTINI»: un'uscita in più nel prompt.
		expect(ids({ titolo: "I post di qr VOLANTINI", richiesta: "" })).toStrictEqual([
			10, 11, 40
		]);
		expect(
			ids({ titolo: "Post", richiesta: "Per la campagna citta, due post." })
		).toStrictEqual([20]);
		expect(ids({ titolo: "Menu del giorno: le storie", richiesta: "" })).toStrictEqual([30]);
	});

	test("solo il nome intero; un link di un'altra organizzazione non conta", () => {
		// «QR» sta dentro «QRevely» e «QR volantini»: conta solo dove è una parola.
		expect(ids({ titolo: "Post per QRevely", richiesta: "" })).toStrictEqual([]);
		expect(ids({ titolo: "Un QR code", richiesta: "" })).toStrictEqual([40]);
		expect(
			ids({
				titolo: "Post",
				richiesta: "/o/altra/pubblicazioni/10 e /o/qrevely/pubblicazioni/10x"
			})
		).toStrictEqual([]);
		expect(ids({ titolo: "Niente", richiesta: "" })).toStrictEqual([]);
	});

	test("idCollegati: gli id dei link dell'organizzazione, senza doppioni", () => {
		expect([
			...idCollegati(
				ORG,
				`/o/${ORG}/pubblicazioni/3, /o/${ORG}/pubblicazioni/3 e /o/${ORG}/pubblicazioni/41`
			)
		]).toStrictEqual([3, 41]);
	});
});
