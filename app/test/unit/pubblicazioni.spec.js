"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-pubblicazioni-");
const services = dbServices();
const { createArchivio } = require("../../lib/archivio");
const { orgMeta } = require("../../lib/db");
const {
	CANALI,
	FORMATI,
	TIPI_GRAFICA,
	ETICHETTA_CANALE,
	statoDi,
	checkUscita,
	createPubblicazioni
} = require("../../lib/pubblicazioni");

const ORG = "qrevely";
const ALESSIA = { nome: "Alessia", tipo: "dipendente" };
const ALESSANDRO = { nome: "Alessandro", tipo: "persona" };

// Il 25 novembre 2026 Roma è a UTC+1.
const roma = (giorno, ora) => Date.parse(`${giorno}T${ora}:00+01:00`);

let root;
let broker;
let archivio;
let pubblicazioni;
let events;
let clock;

const call = (action, params, opts) => broker.call(action, params, opts);
const rows = (table, query = {}) =>
	call(`db-${table}.find`, { query: { orgId: ORG, ...query } }, orgMeta(ORG));

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	root = path.join(data.dir, "orgs");
	fs.mkdirSync(root, { recursive: true });
	await seedOrg(call, { id: ORG });
	events = [];
	clock = roma("2026-11-24", "12:00");
	const emit = (name, payload) => events.push([name, payload]);
	archivio = createArchivio({ aiRoot: root, call, emit: () => {}, warn: () => {} });
	pubblicazioni = createPubblicazioni({ call, archivio, emit, now: () => clock });
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

// Un'uscita valida, da cambiare dove serve.
const USCITA = {
	canale: "linkedin",
	account: "Pagina QRevely",
	formato: "post",
	data: "2026-11-25",
	ora: "10:30",
	testo: "Hai messo lo stesso QR code su volantino, cartolina e brochure?"
};

async function campagna(nome = "QR volantini", chi = ALESSIA) {
	return pubblicazioni.campagnaPerNome(ORG, { nome }, chi);
}

async function uscita(extra = {}, chi = ALESSIA) {
	const c = extra.campagnaId ? null : await campagna();
	return pubblicazioni.createUscita(ORG, { campagnaId: c?.id, ...USCITA, ...extra }, chi);
}

async function documento(nome = "immagine.png") {
	return archivio.create(ORG, {
		nomeFile: nome,
		contenuto: Buffer.from(`contenuto di ${nome}`),
		titolo: nome,
		autore: "Maria",
		autoreTipo: "dipendente"
	});
}

const rifiuta = (status, message) => expect.objectContaining({ status, message });

describe("le costanti", () => {
	test("canali, formati, tipi di grafica ed etichette", () => {
		expect(CANALI).toStrictEqual([
			"linkedin",
			"facebook",
			"instagram",
			"youtube",
			"tiktok",
			"altro"
		]);
		expect(FORMATI).toStrictEqual(["post", "carosello", "storia", "video", "altro"]);
		expect(TIPI_GRAFICA).toStrictEqual(["immagine", "video"]);
		expect(ETICHETTA_CANALE).toStrictEqual({
			linkedin: "LinkedIn",
			facebook: "Facebook",
			instagram: "Instagram",
			youtube: "YouTube",
			tiktok: "TikTok",
			altro: "Altro"
		});
	});
});

describe("statoDi", () => {
	const base = { id: 1, data: "2026-11-25", ora: "10:30", pubblicato: null };
	const piena = { id: 10, uscitaId: 1, posizione: 1, tipo: "immagine", documentoId: 5 };
	const vuota = { id: 11, uscitaId: 1, posizione: 2, tipo: "immagine", documentoId: null };
	const video = { id: 12, uscitaId: 1, posizione: 3, tipo: "video", documentoId: null };

	test("pubblicata: «pubblicato» anche se in ritardo e con un posto vuoto", () => {
		const stato = statoDi(
			{ ...base, pubblicato: roma("2026-11-25", "11:00") },
			[vuota],
			roma("2026-11-28", "09:00")
		);
		expect(stato).toStrictEqual({ stato: "pubblicato", senzaData: false, mancaGrafica: true });
	});

	test("data e ora passate: in ritardo, e dice se manca la grafica", () => {
		expect(statoDi(base, [piena, vuota], roma("2026-11-25", "10:31"))).toStrictEqual({
			stato: "in-ritardo",
			senzaData: false,
			mancaGrafica: true
		});
		expect(statoDi(base, [piena], roma("2026-11-25", "10:31")).mancaGrafica).toBe(false);
		// All'ora esatta non è ancora in ritardo.
		expect(statoDi(base, [piena], roma("2026-11-25", "10:30")).stato).toBe("pronto");
	});

	test("data di oggi senza ora: in ritardo solo dopo la mezzanotte di Roma", () => {
		const senzaOra = { ...base, ora: null };
		expect(statoDi(senzaOra, [piena], roma("2026-11-25", "23:59")).stato).toBe("pronto");
		expect(statoDi(senzaOra, [piena], roma("2026-11-26", "00:00")).stato).toBe("in-ritardo");
	});

	test("un posto vuoto: manca la grafica", () => {
		expect(statoDi(base, [piena, vuota], clock).stato).toBe("manca-grafica");
		// Un'immagine e un video vuoti: manca anche la grafica, non solo il video.
		expect(statoDi(base, [vuota, video], clock).stato).toBe("manca-grafica");
	});

	test("solo un video vuoto: manca il video", () => {
		expect(statoDi(base, [piena, video], clock)).toStrictEqual({
			stato: "manca-video",
			senzaData: false,
			mancaGrafica: true
		});
	});

	test("un posto con stessaDi verso uno pieno è pieno, anche di un'altra uscita", () => {
		const altra = { id: 20, uscitaId: 2, posizione: 1, tipo: "immagine", documentoId: 7 };
		const riusa = { ...vuota, stessaDi: 20 };
		expect(statoDi(base, [riusa, altra], clock).stato).toBe("pronto");
		// Verso uno vuoto resta vuoto; un giro di stessaDi non si ferma male.
		const giro1 = { ...vuota, id: 30, stessaDi: 31 };
		const giro2 = { ...vuota, id: 31, posizione: 3, stessaDi: 30 };
		expect(statoDi(base, [giro1, giro2], clock).stato).toBe("manca-grafica");
	});

	test("tutto pieno: pronto; senza grafiche anche", () => {
		expect(statoDi(base, [piena], clock)).toStrictEqual({
			stato: "pronto",
			senzaData: false,
			mancaGrafica: false
		});
		expect(statoDi(base, [], clock).stato).toBe("pronto");
	});

	test("senza data: «Senza data» e mai in ritardo", () => {
		expect(
			statoDi({ ...base, data: null, ora: null }, [vuota], roma("2027-01-01", "12:00"))
		).toStrictEqual({
			stato: "manca-grafica",
			senzaData: true,
			mancaGrafica: true
		});
	});
});

describe("checkUscita", () => {
	const errori = (extra, opts) => checkUscita({ ...USCITA, ...extra }, opts).errori;

	test("un'uscita giusta passa, ripulita", () => {
		const { valore, errori: e } = checkUscita({
			...USCITA,
			account: "  Pagina   QRevely ",
			testo: "  Ciao\n\ncome va?  ",
			avvertenze: ["  Non prima delle 9:00 ", "", "   "],
			link: " https://qrevely.com/?utm_source=linkedin ",
			variante: "",
			grafiche: [{ tipo: "immagine", descrizione: " I tre stampati ", alt: " Un volantino " }]
		});
		expect(e).toStrictEqual([]);
		expect(valore).toMatchObject({
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			data: "2026-11-25",
			ora: "10:30",
			testo: "Ciao\n\ncome va?",
			avvertenze: ["Non prima delle 9:00"],
			link: "https://qrevely.com/?utm_source=linkedin",
			variante: "",
			grafiche: [
				{
					tipo: "immagine",
					descrizione: "I tre stampati",
					alt: "Un volantino",
					documentoId: null
				}
			]
		});
	});

	test("i campi che non vanno", () => {
		expect(errori({ canale: "x" })).toHaveLength(1);
		expect(errori({ formato: "reel" })).toHaveLength(1);
		expect(errori({ account: "" })).toHaveLength(1);
		expect(errori({ account: "a".repeat(81) })).toHaveLength(1);
		expect(errori({ data: null })).toHaveLength(1);
		expect(errori({ data: null, ora: null })).toStrictEqual([]);
		expect(errori({ data: "2026-02-30" })).toHaveLength(1);
		expect(errori({ ora: "24:00" })).toHaveLength(1);
		expect(errori({ link: "http://qrevely.com" })).toHaveLength(1);
		expect(errori({ link: `https://qrevely.com/${"a".repeat(2000)}` })).toHaveLength(1);
		expect(
			errori({ avvertenze: Array.from({ length: 11 }, (_, i) => `Riga ${i}`) })
		).toHaveLength(1);
		expect(errori({ avvertenze: ["a".repeat(301)] })).toHaveLength(1);
		expect(
			errori({ grafiche: Array.from({ length: 21 }, () => ({ tipo: "immagine" })) })
		).toHaveLength(1);
		expect(errori({ grafiche: [{ tipo: "gif" }] })).toHaveLength(1);
		expect(errori({ grafiche: [{ tipo: "immagine", alt: "a".repeat(1001) }] })).toHaveLength(1);
		expect(errori({ testo: "a".repeat(5001) })).toHaveLength(1);
		expect(errori({ testo: "a".repeat(5000) })).toStrictEqual([]);
		expect(errori({ variante: "a".repeat(5001) })).toHaveLength(1);
		expect(errori({ primoCommento: "a".repeat(1001) })).toHaveLength(1);
	});

	test("parziale: solo i campi scritti", () => {
		const { valore, errori: e } = checkUscita({ testo: " Nuovo " }, { parziale: true });
		expect(e).toStrictEqual([]);
		expect(valore).toStrictEqual({ testo: "Nuovo" });
		expect(checkUscita({ canale: "x" }, { parziale: true }).errori).toHaveLength(1);
		// Senza parziale mancano canale, account e formato.
		expect(checkUscita({ testo: "Nuovo" }).errori).toHaveLength(3);
	});
});

describe("le campagne", () => {
	test("campagnaPerNome trova senza maiuscole e accenti, una sola cartella Social/<nome>", async () => {
		const prima = await campagna("QR volantini");
		const seconda = await campagna("qr VOLANTINI");
		expect(seconda.id).toBe(prima.id);
		expect(prima).toMatchObject({ nome: "QR volantini", creatoDa: "Alessia" });
		expect(await archivio.folderByPath(ORG, "Social/QR volantini")).toBe(prima.cartellaId);
		const { cartelle } = await archivio.list(ORG);
		expect(cartelle.map(c => c.nome).sort()).toStrictEqual(["QR volantini", "Social"]);
		// Una seconda campagna usa la stessa Social.
		await campagna("Quishing");
		expect((await archivio.list(ORG)).cartelle.filter(c => c.nome === "Social")).toHaveLength(
			1
		);
		expect(await campagna("Quíshing")).toMatchObject({ nome: "Quishing" });
		expect(events).toContainEqual(["ai.pubblicazioni.changed", { orgId: ORG }]);
	});

	test("renameCampagna rinomina anche la cartella; un nome già usato è 409", async () => {
		const c = await campagna("QR volantini");
		await campagna("Quishing");
		events.length = 0;
		const rinominata = await pubblicazioni.renameCampagna(
			ORG,
			c.id,
			{ nome: "QR flyer", link: "https://qrevely.com/flyer/" },
			ALESSANDRO
		);
		expect(rinominata).toMatchObject({
			id: c.id,
			nome: "QR flyer",
			link: "https://qrevely.com/flyer/"
		});
		expect(await archivio.folderByPath(ORG, "Social/QR flyer")).toBe(c.cartellaId);
		expect(await archivio.folderByPath(ORG, "Social/QR volantini")).toBeNull();
		expect(events).toStrictEqual([["ai.pubblicazioni.changed", { orgId: ORG }]]);
		await expect(
			pubblicazioni.renameCampagna(ORG, c.id, { nome: "QUISHING" }, ALESSANDRO)
		).rejects.toEqual(rifiuta(409, "Esiste già una campagna con questo nome"));
		await expect(
			pubblicazioni.renameCampagna(ORG, 999, { nome: "X" }, ALESSANDRO)
		).rejects.toEqual(rifiuta(404, "Campagna non trovata"));
	});

	test("removeCampagna: con delle uscite 409, vuota si toglie", async () => {
		const u = await uscita();
		await expect(pubblicazioni.removeCampagna(ORG, u.campagnaId)).rejects.toEqual(
			rifiuta(409, "La campagna ha ancora delle uscite")
		);
		await pubblicazioni.removeUscita(ORG, u.id);
		await pubblicazioni.removeCampagna(ORG, u.campagnaId);
		expect(await rows("campagne")).toStrictEqual([]);
		await expect(pubblicazioni.removeCampagna(ORG, u.campagnaId)).rejects.toEqual(
			rifiuta(404, "Campagna non trovata")
		);
	});
});

describe("le uscite", () => {
	test("createUscita e get: l'uscita con campagna, grafiche e stato", async () => {
		const u = await uscita({
			grafiche: [{ tipo: "immagine", descrizione: "I tre stampati", alt: "Un volantino" }]
		});
		expect(u).toMatchObject({
			canale: "linkedin",
			account: "Pagina QRevely",
			autore: "Alessia",
			autoreTipo: "dipendente",
			modificatoDaPersona: false,
			pubblicato: null,
			avvertenze: [],
			campagna: { nome: "QR volantini" },
			stato: "manca-grafica",
			senzaData: false,
			mancaGrafica: true
		});
		expect(u.grafiche).toMatchObject([
			{
				posizione: 1,
				tipo: "immagine",
				descrizione: "I tre stampati",
				documentoId: null,
				documento: null
			}
		]);
		expect(await pubblicazioni.get(ORG, u.id)).toStrictEqual(u);
		expect(events).toContainEqual(["ai.pubblicazioni.changed", { orgId: ORG }]);
	});

	test("gli errori: campi sbagliati 400, campagna e uscita che non ci sono 404", async () => {
		const c = await campagna();
		await expect(
			pubblicazioni.createUscita(
				ORG,
				{ ...USCITA, campagnaId: c.id, canale: "x", data: null },
				ALESSIA
			)
		).rejects.toEqual(
			expect.objectContaining({ status: 400, message: expect.stringContaining("; ") })
		);
		await expect(
			pubblicazioni.createUscita(ORG, { ...USCITA, campagnaId: 999 }, ALESSIA)
		).rejects.toEqual(rifiuta(404, "Campagna non trovata"));
		await expect(pubblicazioni.get(ORG, 999)).rejects.toEqual(
			rifiuta(404, "Uscita non trovata")
		);
		await expect(
			pubblicazioni.updateUscita(ORG, 999, { testo: "x" }, ALESSANDRO)
		).rejects.toEqual(rifiuta(404, "Uscita non trovata"));
		await expect(pubblicazioni.removeUscita(ORG, 999)).rejects.toEqual(
			rifiuta(404, "Uscita non trovata")
		);
	});

	test("updateUscita da una persona mette modificatoDaPersona", async () => {
		const u = await uscita();
		const daAlessia = await pubblicazioni.updateUscita(
			ORG,
			u.id,
			{ testo: "Da Alessia" },
			ALESSIA
		);
		expect(daAlessia).toMatchObject({ testo: "Da Alessia", modificatoDaPersona: false });
		clock += 1000;
		const daPersona = await pubblicazioni.updateUscita(ORG, u.id, { ora: "11:00" }, ALESSANDRO);
		expect(daPersona).toMatchObject({
			testo: "Da Alessia",
			ora: "11:00",
			modificatoDaPersona: true,
			modificato: clock
		});
		// Togliere la data lasciando l'ora non vale.
		await expect(
			pubblicazioni.updateUscita(ORG, u.id, { data: null }, ALESSANDRO)
		).rejects.toEqual(expect.objectContaining({ status: 400 }));
		const senzaData = await pubblicazioni.updateUscita(
			ORG,
			u.id,
			{ data: null, ora: null },
			ALESSANDRO
		);
		expect(senzaData).toMatchObject({ data: null, ora: null, senzaData: true });
	});

	// Le condizioni di chi importa una consegna: guardate in fila, dopo chi è
	// arrivato prima (qui segnaPubblicato e la modifica di una persona).
	test("updateUscita e setGrafiche con le condizioni: 409 se pubblicata o modificata da una persona", async () => {
		const u = await uscita({ grafiche: [{ descrizione: "immagine" }] });
		const [g] = u.grafiche;
		const doc = await archivio.create(ORG, {
			nomeFile: "post.png",
			contenuto: Buffer.from("png"),
			autore: "Maria",
			autoreTipo: "dipendente"
		});
		const persona = pubblicazioni.updateUscita(ORG, u.id, { ora: "11:00" }, ALESSANDRO);
		await expect(
			pubblicazioni.updateUscita(ORG, u.id, { testo: "x" }, ALESSIA, {
				soloNonModificata: true
			})
		).rejects.toEqual(rifiuta(409, "L'uscita è stata modificata da una persona"));
		await persona;
		// Senza la condizione sulla persona sì.
		await pubblicazioni.updateUscita(ORG, u.id, { testo: "y" }, ALESSIA, {
			soloNonPubblicata: true
		});

		const segnata = pubblicazioni.segnaPubblicato(ORG, u.id, {}, ALESSANDRO);
		const condizioni = { soloNonPubblicata: true };
		await expect(
			pubblicazioni.updateUscita(ORG, u.id, { testo: "z" }, ALESSIA, condizioni)
		).rejects.toEqual(rifiuta(409, "L'uscita è già pubblicata"));
		await expect(
			pubblicazioni.setGrafiche(ORG, u.id, [{ ...g, documentoId: doc.id }], ALESSIA, condizioni)
		).rejects.toEqual(rifiuta(409, "L'uscita è già pubblicata"));
		await segnata;
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo).toMatchObject({ testo: "y", ora: "11:00" });
		expect(dopo.grafiche[0].documentoId).toBeNull();
	});

	test("updateUscita sposta l'uscita in un'altra campagna", async () => {
		const u = await uscita();
		const altra = await campagna("Quishing");
		const spostata = await pubblicazioni.updateUscita(
			ORG,
			u.id,
			{ campagnaId: altra.id },
			ALESSANDRO
		);
		expect(spostata.campagna).toMatchObject({ id: altra.id, nome: "Quishing" });
		await expect(
			pubblicazioni.updateUscita(ORG, u.id, { campagnaId: 999 }, ALESSANDRO)
		).rejects.toEqual(rifiuta(404, "Campagna non trovata"));
	});

	test("list: campagne e uscite con lo stato", async () => {
		const u1 = await uscita({ data: "2026-11-26", ora: "12:30" });
		const u2 = await uscita({ data: null, ora: null });
		const u3 = await uscita({ data: "2026-11-25", ora: "10:30" });
		const { campagne, uscite } = await pubblicazioni.list(ORG);
		expect(campagne).toMatchObject([{ nome: "QR volantini" }]);
		// Per data e ora, quelle senza data in fondo.
		expect(uscite.map(u => u.id)).toStrictEqual([u3.id, u1.id, u2.id]);
		expect(uscite[2]).toMatchObject({ stato: "pronto", senzaData: true, grafiche: [] });
	});
});

describe("le grafiche", () => {
	test("setGrafiche sostituisce l'elenco in ordine e aggancia i documenti", async () => {
		const doc = await documento("uno.png");
		const u = await uscita({
			formato: "carosello",
			grafiche: [
				{ descrizione: "Slide 1" },
				{ descrizione: "Slide 2" },
				{ descrizione: "Slide 3" }
			]
		});
		const [g1, g2, g3] = u.grafiche;
		clock += 1000;
		const dopo = await pubblicazioni.setGrafiche(
			ORG,
			u.id,
			[
				{
					id: g3.id,
					tipo: "immagine",
					descrizione: "Slide 3, ora prima",
					documentoId: doc.id
				},
				{ id: g1.id, tipo: "immagine", descrizione: "Slide 1" },
				{ tipo: "video", descrizione: "Il video" }
			],
			ALESSANDRO
		);
		expect(dopo.grafiche).toMatchObject([
			{
				id: g3.id,
				posizione: 1,
				documentoId: doc.id,
				agganciataDa: "Alessandro",
				agganciataTipo: "persona",
				agganciata: clock,
				documento: { id: doc.id, titolo: "uno.png", file: "uno.png", formato: "png" }
			},
			{ id: g1.id, posizione: 2, documentoId: null, documento: null },
			{ posizione: 3, tipo: "video", descrizione: "Il video" }
		]);
		expect(dopo.grafiche.map(g => g.id)).not.toContain(g2.id);
		expect(dopo).toMatchObject({ stato: "manca-grafica", modificatoDaPersona: true });
		expect(await rows("grafiche", { uscitaId: u.id })).toHaveLength(3);
	});

	test("un documento che non c'è è 400; più di 20 grafiche anche", async () => {
		const u = await uscita();
		await expect(
			pubblicazioni.setGrafiche(
				ORG,
				u.id,
				[{ tipo: "immagine", documentoId: 999 }],
				ALESSANDRO
			)
		).rejects.toEqual(rifiuta(400, "Documento non trovato nell'archivio"));
		await expect(
			pubblicazioni.setGrafiche(
				ORG,
				u.id,
				Array.from({ length: 21 }, () => ({ tipo: "immagine" })),
				ALESSANDRO
			)
		).rejects.toEqual(expect.objectContaining({ status: 400 }));
		await expect(pubblicazioni.setGrafiche(ORG, 999, [], ALESSANDRO)).rejects.toEqual(
			rifiuta(404, "Uscita non trovata")
		);
	});

	test("stessaDi: il posto mostra il documento dell'altra uscita, e lo tiene se quella si elimina", async () => {
		const doc = await documento("comune.png");
		const pagina = await uscita({ grafiche: [{ tipo: "immagine", documentoId: doc.id }] });
		const profilo = await uscita({
			account: "Profilo Bullet Group",
			grafiche: [{ tipo: "immagine", stessaDi: pagina.grafiche[0].id }]
		});
		expect(profilo).toMatchObject({ stato: "pronto", mancaGrafica: false });
		expect(profilo.grafiche[0]).toMatchObject({ documentoId: null, documento: { id: doc.id } });

		await pubblicazioni.removeUscita(ORG, pagina.id);
		const dopo = await pubblicazioni.get(ORG, profilo.id);
		expect(dopo.grafiche[0]).toMatchObject({
			documentoId: doc.id,
			stessaDi: null,
			documento: { id: doc.id }
		});
		expect(dopo.stato).toBe("pronto");
	});

	test("un documento eliminato dall'archivio lascia il posto vuoto", async () => {
		const doc = await documento("via.png");
		const u = await uscita({ grafiche: [{ tipo: "immagine", documentoId: doc.id }] });
		expect(u.stato).toBe("pronto");
		await archivio.remove(ORG, doc.id);
		const dopo = await pubblicazioni.get(ORG, u.id);
		expect(dopo).toMatchObject({ stato: "manca-grafica", mancaGrafica: true });
		expect(dopo.grafiche[0].documento).toBeNull();
	});

	test("eliminare non tocca l'archivio", async () => {
		const [d1, d2, d3] = [
			await documento("a.png"),
			await documento("b.png"),
			await documento("c.png")
		];
		const prima = await uscita({
			grafiche: [
				{ tipo: "immagine", documentoId: d1.id },
				{ tipo: "immagine", documentoId: d2.id }
			]
		});
		const seconda = await uscita({ grafiche: [{ tipo: "immagine", documentoId: d3.id }] });
		await pubblicazioni.removeUscita(ORG, prima.id);
		await pubblicazioni.setGrafiche(ORG, seconda.id, [], ALESSANDRO);
		await pubblicazioni.removeUscita(ORG, seconda.id);
		await pubblicazioni.removeCampagna(ORG, prima.campagnaId);

		expect(await rows("grafiche")).toStrictEqual([]);
		const { documenti, cartelle } = await archivio.list(ORG);
		expect(documenti.map(d => d.id).sort()).toStrictEqual([d1.id, d2.id, d3.id].sort());
		for (const doc of [d1, d2, d3])
			expect(fs.readFileSync(archivio.filePath(ORG, doc), "utf8")).toBe(
				`contenuto di ${doc.file}`
			);
		// Anche la cartella della campagna resta.
		expect(cartelle.map(c => c.nome).sort()).toStrictEqual(["QR volantini", "Social"]);
	});
});

describe("pubblicato", () => {
	test("segnaPubblicato con il link, annullaPubblicato lo svuota", async () => {
		const u = await uscita();
		events.length = 0;
		clock = roma("2026-11-25", "10:35");
		const fatta = await pubblicazioni.segnaPubblicato(
			ORG,
			u.id,
			{ link: "https://www.linkedin.com/feed/update/123" },
			ALESSANDRO
		);
		expect(fatta).toMatchObject({
			stato: "pubblicato",
			pubblicato: clock,
			pubblicatoDa: "Alessandro",
			linkPubblicato: "https://www.linkedin.com/feed/update/123"
		});
		expect(events).toStrictEqual([["ai.pubblicazioni.changed", { orgId: ORG }]]);
		await expect(
			pubblicazioni.segnaPubblicato(ORG, u.id, { link: "http://x.it" }, ALESSANDRO)
		).rejects.toEqual(expect.objectContaining({ status: 400 }));

		const annullata = await pubblicazioni.annullaPubblicato(ORG, u.id);
		expect(annullata).toMatchObject({
			stato: "in-ritardo",
			pubblicato: null,
			pubblicatoDa: null,
			linkPubblicato: null
		});
		// Senza link vale lo stesso.
		expect(
			(await pubblicazioni.segnaPubblicato(ORG, u.id, {}, ALESSANDRO)).linkPubblicato
		).toBeNull();
	});

	test("daPubblicare alle 8 del 25 novembre: quelle di oggi e quelle in ritardo", async () => {
		const oggi = await uscita({ data: "2026-11-25", ora: "10:30" });
		const oggiSenzaOra = await uscita({ data: "2026-11-25", ora: null });
		const ieri = await uscita({
			data: "2026-11-24",
			ora: "18:00",
			account: "Profilo Bullet Group"
		});
		await uscita({ data: "2026-11-26", ora: "09:00" });
		await uscita({ data: null, ora: null });
		const pubblicata = await uscita({ data: "2026-11-25", ora: "09:00" });
		await pubblicazioni.segnaPubblicato(ORG, pubblicata.id, {}, ALESSANDRO);

		const lista = await pubblicazioni.daPubblicare(ORG, roma("2026-11-25", "08:00"));
		expect(lista).toStrictEqual([
			{
				id: ieri.id,
				campagna: "QR volantini",
				canale: "linkedin",
				account: "Profilo Bullet Group",
				data: "2026-11-24",
				ora: "18:00"
			},
			expect.objectContaining({ id: oggiSenzaOra.id, data: "2026-11-25", ora: null }),
			expect.objectContaining({ id: oggi.id, data: "2026-11-25", ora: "10:30" })
		]);
	});

	test("prossime: le uscite dei prossimi giorni, per il prompt", async () => {
		const domani = await uscita({ data: "2026-11-25", ora: "10:30" });
		const fraUnMese = await uscita({ data: "2026-12-30", ora: "10:30" });
		await uscita({ data: "2026-11-23", ora: "10:30" });
		await uscita({ data: null, ora: null });
		const lista = await pubblicazioni.prossime(ORG, 30);
		expect(lista.map(u => u.id)).toStrictEqual([domani.id]);
		expect(lista[0]).toMatchObject({
			campagna: "QR volantini",
			canale: "linkedin",
			account: "Pagina QRevely",
			formato: "post",
			data: "2026-11-25",
			ora: "10:30"
		});
		expect((await pubblicazioni.prossime(ORG, 40)).map(u => u.id)).toContain(fraUnMese.id);
	});
});
