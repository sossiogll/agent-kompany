"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { ServiceBroker } = require("moleculer");

const { useTempData, dbServices, seedOrg } = require("../helpers/seed");

// Prima di caricare i servizi dati: la cartella dati si legge al caricamento.
const data = useTempData("ai-company-archivio-");
const services = dbServices();
const archivioLib = require("../../lib/archivio");
const { orgMeta } = require("../../lib/db");
const { documentiDir, taskDir } = require("../../lib/store");
const { createRepo } = require("../../lib/repo");

const {
	MAX_BYTES,
	MAX_VIDEO_BYTES,
	VIDEO_FORMATS,
	maxBytesOf,
	TEXT_MAX,
	INDICE_FILE,
	STAGING_DIR,
	MANIFEST_FILE,
	cleanFileName,
	cleanTags,
	formatOf,
	createArchivio
} = archivioLib;

const ORG = "qrevely";

let root;
let broker;
let archivio;
let events;

const call = (action, params, opts) => broker.call(action, params, opts);

function rejects(status, message) {
	return error => error.status === status && error.message === message;
}

beforeEach(async () => {
	broker = new ServiceBroker({ logger: false });
	for (const service of services) broker.createService(service);
	await broker.start();
	root = path.join(data.dir, "orgs");
	fs.mkdirSync(root, { recursive: true });
	await seedOrg(call, { id: ORG });
	events = [];
	archivio = createArchivio({
		aiRoot: root,
		call,
		emit: (name, payload) => events.push([name, payload])
	});
});

afterEach(async () => {
	await broker.stop();
	data.reset();
});

afterAll(() => data.restore());

const dir = () => documentiDir(root, ORG);
const rows = (table, query = {}) =>
	call(`db-${table}.find`, { query: { orgId: ORG, ...query } }, orgMeta(ORG));

async function nuovo(extra = {}) {
	return archivio.create(ORG, {
		nomeFile: "piano.md",
		contenuto: Buffer.from("# Piano\n"),
		titolo: "Piano",
		autore: "Sofia",
		autoreTipo: "agente",
		...extra
	});
}

describe("cleanFileName", () => {
	it("tiene un nome già valido", () => {
		assert.equal(cleanFileName("Piano editoriale.csv"), "Piano editoriale.csv");
	});

	it("toglie il percorso e i punti iniziali", () => {
		assert.equal(cleanFileName("../../x.md"), "x.md");
		assert.equal(cleanFileName("..\\..\\x.md"), "x.md");
		assert.equal(cleanFileName("a..b.md"), "a.b.md");
	});

	it("rifiuta un nome senza estensione", () => {
		assert.equal(cleanFileName(".env"), null);
		assert.equal(cleanFileName("senza-estensione"), null);
		assert.equal(cleanFileName(""), null);
		assert.equal(cleanFileName(undefined), null);
	});

	it("toglie gli accenti e sostituisce i caratteri non ammessi", () => {
		assert.equal(cleanFileName("città è.md"), "citta e.md");
		const name = cleanFileName("a/b\\c?.pdf");
		assert.equal(name, "a-b-c-.pdf");
		assert.doesNotMatch(name, /[/\\?]/);
	});

	it("accorcia un nome lungo e conserva l'estensione", () => {
		const name = cleanFileName(`${"a".repeat(300)}.pdf`);
		assert.ok(name.length <= 120);
		assert.ok(name.endsWith(".pdf"));
	});
});

describe("cleanTags", () => {
	it("minuscoli, senza doppioni né vuoti, al più 20, scarta i troppo lunghi", () => {
		const molti = Array.from({ length: 21 }, (_, i) => `tag${i}`);
		const tags = cleanTags([" SEO ", "seo", "", "x".repeat(41), ...molti]);
		assert.equal(tags.length, 20);
		assert.deepEqual(tags.slice(0, 3), ["seo", "tag0", "tag1"]);
		assert.ok(!tags.includes("x".repeat(41)));
		assert.equal(new Set(tags).size, tags.length);
	});

	it("un tag di 40 caratteri resta; ciò che non è una lista dà una lista vuota", () => {
		assert.deepEqual(cleanTags(["x".repeat(40)]), ["x".repeat(40)]);
		assert.deepEqual(cleanTags("seo"), []);
		assert.deepEqual(cleanTags([1, null, "a"]), ["a"]);
	});
});

describe("formatOf", () => {
	it("l'estensione in minuscolo", () => {
		assert.equal(formatOf("Piano.CSV"), "csv");
		assert.equal(formatOf("a.tar.gz"), "gz");
	});
});

describe("documenti", () => {
	it("create scrive documenti/<id>/<file> e la riga", async () => {
		const doc = await nuovo({ tag: ["SEO"], taskId: "t1", taskTitolo: "Un task" });
		assert.equal(doc.file, "piano.md");
		assert.equal(doc.formato, "md");
		assert.equal(doc.dimensione, 8);
		assert.equal(doc.creato, doc.modificato);
		assert.equal(doc.modificatoDa, "Sofia");
		assert.equal(doc.autore, "Sofia");
		assert.equal(doc.autoreTipo, "agente");
		assert.deepEqual(doc.tag, ["seo"]);
		assert.equal(doc.taskId, "t1");
		assert.equal(doc.impronta, undefined);
		assert.equal(
			fs.readFileSync(path.join(dir(), String(doc.id), "piano.md"), "utf8"),
			"# Piano\n"
		);
		assert.equal(archivio.filePath(ORG, doc), path.join(dir(), String(doc.id), "piano.md"));
		assert.deepEqual(events.at(-1), ["ai.documenti.changed", { orgId: ORG }]);
	});

	it("create salva impronta, origine e titolo del task nella riga", async () => {
		const doc = await nuovo({
			taskId: "t1",
			taskTitolo: "Un task",
			origine: "consegna/piano.md",
			impronta: "abc123"
		});
		const [riga] = await rows("documenti", { id: doc.id });
		expect(riga).toMatchObject({
			taskId: "t1",
			taskTitolo: "Un task",
			origine: "consegna/piano.md",
			impronta: "abc123"
		});
		// Senza task: tutti vuoti.
		const caricato = await nuovo({ nomeFile: "b.md" });
		const [vuota] = await rows("documenti", { id: caricato.id });
		expect(vuota).toMatchObject({
			taskId: null,
			taskTitolo: null,
			origine: null,
			impronta: null
		});
	});

	it("create ripulisce il nome del file e prende il titolo dal nome", async () => {
		const doc = await nuovo({ nomeFile: "../../Brief iniziale.md", titolo: undefined });
		assert.equal(doc.file, "Brief iniziale.md");
		assert.equal(doc.titolo, "Brief iniziale");
	});

	it("create rifiuta un nome non valido", async () => {
		await assert.rejects(nuovo({ nomeFile: ".env" }), rejects(400, "Nome di file non valido"));
	});

	it("create oltre 25 MB: 413, nessuna riga e nessun file", async () => {
		await assert.rejects(
			nuovo({ contenuto: Buffer.alloc(MAX_BYTES + 1) }),
			rejects(413, "File troppo grande: al più 25 MB")
		);
		assert.deepEqual(await rows("documenti"), []);
		assert.deepEqual(fs.existsSync(dir()) ? [...fs.readdirSync(dir())] : [], []);
	});

	it("create in una cartella che non c'è: 404", async () => {
		await assert.rejects(nuovo({ cartellaId: 99 }), rejects(404, "Cartella non trovata"));
		assert.deepEqual(await rows("documenti"), []);
	});

	it("update salva la cartella come numero anche se arriva come stringa", async () => {
		const doc = await nuovo();
		const cartella = await archivio.createFolder(ORG, { nome: "Marketing" });
		const dopo = await archivio.update(
			ORG,
			String(doc.id),
			{ cartellaId: String(cartella.id) },
			"M"
		);
		assert.equal(dopo.cartellaId, cartella.id);
		assert.equal(typeof dopo.cartellaId, "number");
		const [riga] = await rows("documenti", { id: doc.id });
		assert.equal(typeof riga.cartellaId, "number");
		await assert.rejects(
			archivio.update(ORG, doc.id, { cartellaId: "abc" }, "M"),
			rejects(404, "Cartella non trovata")
		);
		await assert.rejects(archivio.get(ORG, "1x"), rejects(404, "Documento non trovato"));
	});

	it("get e un documento che non c'è", async () => {
		const doc = await nuovo();
		assert.equal((await archivio.get(ORG, doc.id)).titolo, "Piano");
		await assert.rejects(archivio.get(ORG, 999), rejects(404, "Documento non trovato"));
		await assert.rejects(archivio.get(ORG, "abc"), rejects(404, "Documento non trovato"));
	});

	it("filePath non esce dalla cartella dei documenti", () => {
		assert.throws(
			() => archivio.filePath(ORG, { id: 1, file: "../../org.json" }),
			rejects(404, "Documento non trovato")
		);
	});

	it("update: cartella inesistente è 404; i tag si ripuliscono", async () => {
		const doc = await nuovo();
		await assert.rejects(
			archivio.update(ORG, doc.id, { cartellaId: 99 }, "Marta"),
			rejects(404, "Cartella non trovata")
		);
		const cartella = await archivio.createFolder(ORG, { nome: "Marketing" });
		await new Promise(resolve => setTimeout(resolve, 5));
		const nuovoDoc = await archivio.update(
			ORG,
			doc.id,
			{ titolo: "  Nuovo   titolo ", cartellaId: cartella.id, tag: [" A ", "a", "B"] },
			"Marta"
		);
		assert.equal(nuovoDoc.titolo, "Nuovo titolo");
		assert.equal(nuovoDoc.cartellaId, cartella.id);
		assert.deepEqual(nuovoDoc.tag, ["a", "b"]);
		assert.equal(nuovoDoc.modificatoDa, "Marta");
		assert.ok(nuovoDoc.modificato > doc.modificato);
		const fuori = await archivio.update(ORG, doc.id, { cartellaId: null }, "Marta");
		assert.equal(fuori.cartellaId, null);
	});

	it("writeText su un pdf è 400; su un md riscrive il file", async () => {
		const pdf = await nuovo({ nomeFile: "a.pdf" });
		await assert.rejects(
			archivio.writeText(ORG, pdf.id, "x", "Marta"),
			rejects(400, "Si modificano come testo solo md, txt, csv e json")
		);
		const doc = await nuovo();
		await new Promise(resolve => setTimeout(resolve, 5));
		const dopo = await archivio.writeText(ORG, doc.id, "Ciao è tutto\n", "Marta");
		assert.equal(fs.readFileSync(archivio.filePath(ORG, doc), "utf8"), "Ciao è tutto\n");
		assert.equal(dopo.dimensione, Buffer.byteLength("Ciao è tutto\n"));
		assert.equal(dopo.modificatoDa, "Marta");
		assert.ok(dopo.modificato > doc.modificato);
		assert.equal(dopo.autore, "Sofia");
	});

	it("writeText oltre 2 MB: 413 e il file resta com'era", async () => {
		const doc = await nuovo();
		await assert.rejects(
			archivio.writeText(ORG, doc.id, "a".repeat(TEXT_MAX + 1), "Marta"),
			rejects(413, "Testo troppo lungo: al più 2 MB")
		);
		assert.equal(fs.readFileSync(archivio.filePath(ORG, doc), "utf8"), "# Piano\n");
	});

	it("replaceFile con un altro formato lascia nella cartella solo il file nuovo", async () => {
		const doc = await nuovo();
		const dopo = await archivio.replaceFile(
			ORG,
			doc.id,
			{ nomeFile: "Piano finale.pdf", contenuto: Buffer.from("%PDF-1.4") },
			"Marta"
		);
		assert.equal(dopo.file, "Piano finale.pdf");
		assert.equal(dopo.formato, "pdf");
		assert.equal(dopo.dimensione, 8);
		assert.equal(dopo.modificatoDa, "Marta");
		assert.deepEqual(
			[...fs.readdirSync(path.join(dir(), String(doc.id)))],
			["Piano finale.pdf"]
		);
		await assert.rejects(
			archivio.replaceFile(ORG, doc.id, { nomeFile: "x", contenuto: Buffer.from("a") }, "M"),
			rejects(400, "Nome di file non valido")
		);
		await assert.rejects(
			archivio.replaceFile(
				ORG,
				doc.id,
				{ nomeFile: "x.pdf", contenuto: Buffer.alloc(MAX_BYTES + 1) },
				"M"
			),
			rejects(413, "File troppo grande: al più 25 MB")
		);
	});

	it("replaceFile con lo stesso nome sovrascrive", async () => {
		const doc = await nuovo();
		await archivio.replaceFile(
			ORG,
			doc.id,
			{ nomeFile: "piano.md", contenuto: Buffer.from("nuovo") },
			"Marta"
		);
		assert.deepEqual([...fs.readdirSync(path.join(dir(), String(doc.id)))], ["piano.md"]);
		assert.equal(fs.readFileSync(archivio.filePath(ORG, doc), "utf8"), "nuovo");
	});

	it("remove toglie la riga e la cartella del documento", async () => {
		const doc = await nuovo();
		await archivio.remove(ORG, doc.id);
		assert.deepEqual(await rows("documenti"), []);
		assert.equal(fs.existsSync(path.join(dir(), String(doc.id))), false);
		await assert.rejects(archivio.remove(ORG, doc.id), rejects(404, "Documento non trovato"));
	});

	it("list filtra per task e dà anche le cartelle", async () => {
		await nuovo({ taskId: "t1", taskTitolo: "Uno" });
		await nuovo({ nomeFile: "b.md", taskId: "t2", taskTitolo: "Due" });
		await nuovo({ nomeFile: "c.md" });
		await archivio.createFolder(ORG, { nome: "Marketing" });
		const tutto = await archivio.list(ORG);
		assert.equal(tutto.documenti.length, 3);
		assert.equal(tutto.documenti[0].impronta, undefined);
		assert.deepEqual(
			tutto.cartelle.map(c => c.nome),
			["Marketing"]
		);
		assert.deepEqual(Object.keys(tutto.cartelle[0]).sort(), ["id", "nome", "padreId"]);
		const uno = await archivio.list(ORG, { taskId: "t1" });
		assert.deepEqual(
			uno.documenti.map(d => d.file),
			["piano.md"]
		);
	});
});

describe("cartelle", () => {
	it("un nome doppio sotto la stessa madre è 409, senza badare a maiuscole e accenti", async () => {
		await archivio.createFolder(ORG, { nome: "Marketing" });
		for (const nome of ["Marketing", "marketing", "Màrketing"])
			await assert.rejects(
				archivio.createFolder(ORG, { nome }),
				rejects(409, "Esiste già una cartella con questo nome qui")
			);
		const marketing = await archivio.folderByPath(ORG, "marketing");
		// Sotto un'altra madre lo stesso nome va bene.
		await archivio.createFolder(ORG, { nome: "Marketing", padreId: marketing });
	});

	it("nomi non validi", async () => {
		for (const nome of ["", "  ", "a/b", "x".repeat(81), undefined])
			await assert.rejects(
				archivio.createFolder(ORG, { nome }),
				rejects(400, "Nome di cartella non valido")
			);
		await assert.rejects(
			archivio.createFolder(ORG, { nome: "A", padreId: 99 }),
			rejects(404, "Cartella non trovata")
		);
	});

	it("al più 5 livelli", async () => {
		let padreId = null;
		for (let i = 1; i <= 5; i++)
			padreId = (await archivio.createFolder(ORG, { nome: `L${i}`, padreId })).id;
		await assert.rejects(
			archivio.createFolder(ORG, { nome: "L6", padreId }),
			rejects(400, "Cartelle annidate al più 5 livelli")
		);
	});

	it("spostare una cartella conta i livelli anche delle sue figlie", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		const b = await archivio.createFolder(ORG, { nome: "B", padreId: a.id });
		const c = await archivio.createFolder(ORG, { nome: "C", padreId: b.id });
		let padreId = null;
		for (let i = 1; i <= 4; i++)
			padreId = (await archivio.createFolder(ORG, { nome: `X${i}`, padreId })).id;
		await assert.rejects(
			archivio.updateFolder(ORG, a.id, { padreId }),
			rejects(400, "Cartelle annidate al più 5 livelli")
		);
		assert.equal((await archivio.updateFolder(ORG, c.id, { padreId: null })).padreId, null);
	});

	it("una cartella non sta dentro se stessa né dentro una sua discendente", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		const b = await archivio.createFolder(ORG, { nome: "B", padreId: a.id });
		const c = await archivio.createFolder(ORG, { nome: "C", padreId: b.id });
		for (const padreId of [a.id, b.id, c.id])
			await assert.rejects(
				archivio.updateFolder(ORG, a.id, { padreId }),
				rejects(400, "Una cartella non può stare dentro se stessa")
			);
		await assert.rejects(
			archivio.updateFolder(ORG, 99, { nome: "Z" }),
			rejects(404, "Cartella non trovata")
		);
	});

	it("rinominare e spostare; il nome di prima non conta come doppio", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		await archivio.createFolder(ORG, { nome: "B" });
		assert.equal((await archivio.updateFolder(ORG, a.id, { nome: "a" })).nome, "a");
		await assert.rejects(
			archivio.updateFolder(ORG, a.id, { nome: "b" }),
			rejects(409, "Esiste già una cartella con questo nome qui")
		);
	});

	it("folderPaths e folderByPath", async () => {
		const m = await archivio.createFolder(ORG, { nome: "Marketing" });
		const p = await archivio.createFolder(ORG, { nome: "Piani", padreId: m.id });
		await archivio.createFolder(ORG, { nome: "Archivio" });
		assert.deepEqual(await archivio.folderPaths(ORG), [
			"Archivio",
			"Marketing",
			"Marketing/Piani"
		]);
		assert.equal(await archivio.folderByPath(ORG, "Marketing/Piani"), p.id);
		assert.equal(await archivio.folderByPath(ORG, "Marketing/Altro"), null);
		assert.equal(await archivio.folderByPath(ORG, "Piani"), null);
		assert.equal(await archivio.folderByPath(ORG, ""), null);
	});

	it("eliminare una cartella sposta i figli alla madre", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		const b = await archivio.createFolder(ORG, { nome: "B", padreId: a.id });
		const c = await archivio.createFolder(ORG, { nome: "C", padreId: b.id });
		const doc = await nuovo({ cartellaId: b.id });
		await archivio.removeFolder(ORG, b.id);
		assert.equal((await archivio.get(ORG, doc.id)).cartellaId, a.id);
		const { cartelle } = await archivio.list(ORG);
		assert.deepEqual(
			cartelle.map(f => [f.nome, f.padreId]),
			[
				["A", null],
				["C", a.id]
			]
		);
		// Una cartella in cima: i figli salgono in cima.
		await archivio.removeFolder(ORG, a.id);
		assert.equal((await archivio.get(ORG, doc.id)).cartellaId, null);
		assert.equal((await archivio.list(ORG)).cartelle.find(f => f.id === c.id).padreId, null);
		await assert.rejects(
			archivio.removeFolder(ORG, a.id),
			rejects(404, "Cartella non trovata")
		);
	});

	it("eliminando una cartella un figlio con lo stesso nome di uno della madre non si perde", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		await archivio.createFolder(ORG, { nome: "Piani", padreId: a.id });
		const b = await archivio.createFolder(ORG, { nome: "B", padreId: a.id });
		await archivio.createFolder(ORG, { nome: "Piani", padreId: b.id });
		await archivio.removeFolder(ORG, b.id);
		assert.deepEqual(await archivio.folderPaths(ORG), ["A", "A/Piani", "A/Piani (2)"]);
	});

	it("gli id come stringa («3» da un corpo JSON) valgono come numeri", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		const b = await archivio.createFolder(ORG, { nome: "B", padreId: String(a.id) });
		const c = await archivio.createFolder(ORG, { nome: "C", padreId: String(b.id) });
		assert.equal(b.padreId, a.id);
		// Un ciclo non passa per la stringa.
		for (const padreId of [String(a.id), String(b.id), String(c.id)])
			await assert.rejects(
				archivio.updateFolder(ORG, String(a.id), { padreId }),
				rejects(400, "Una cartella non può stare dentro se stessa")
			);
		// Un nome doppio sotto la stessa madre non passa per la stringa.
		await assert.rejects(
			archivio.createFolder(ORG, { nome: "b", padreId: String(a.id) }),
			rejects(409, "Esiste già una cartella con questo nome qui")
		);
		const spostata = await archivio.updateFolder(ORG, String(c.id), { padreId: String(a.id) });
		assert.equal(spostata.padreId, a.id);
		assert.deepEqual(await archivio.folderPaths(ORG), ["A", "A/B", "A/C"]);
	});

	it("il sesto livello non passa con l'id della madre come stringa", async () => {
		let padreId = null;
		for (let i = 1; i <= 5; i++)
			padreId = (await archivio.createFolder(ORG, { nome: `L${i}`, padreId })).id;
		await assert.rejects(
			archivio.createFolder(ORG, { nome: "L6", padreId: String(padreId) }),
			rejects(400, "Cartelle annidate al più 5 livelli")
		);
	});

	it("un id che non è un numero è 404; null e vuoto sono «nessuna cartella»", async () => {
		const a = await archivio.createFolder(ORG, { nome: "A" });
		for (const padreId of ["abc", "1.5", {}, true, [1]])
			await assert.rejects(
				archivio.createFolder(ORG, { nome: "B", padreId }),
				rejects(404, "Cartella non trovata")
			);
		await assert.rejects(
			archivio.updateFolder(ORG, "abc", { nome: "Z" }),
			rejects(404, "Cartella non trovata")
		);
		await assert.rejects(
			archivio.removeFolder(ORG, "abc"),
			rejects(404, "Cartella non trovata")
		);
		await assert.rejects(archivio.removeFolder(ORG, ""), rejects(404, "Cartella non trovata"));
		assert.equal((await archivio.createFolder(ORG, { nome: "B", padreId: "" })).padreId, null);
		const doc = await nuovo({ cartellaId: String(a.id) });
		assert.equal(doc.cartellaId, a.id);
		assert.equal(
			(await archivio.update(ORG, doc.id, { cartellaId: "" }, "M")).cartellaId,
			null
		);
	});

	it("ogni modifica riscrive l'indice e avvisa", async () => {
		events.length = 0;
		await archivio.createFolder(ORG, { nome: "A" });
		assert.deepEqual(events, [["ai.documenti.changed", { orgId: ORG }]]);
		assert.ok(fs.existsSync(path.join(dir(), INDICE_FILE)));
	});
});

describe("writeIndex", () => {
	it("un indice che non si scrive non fa fallire la modifica: un avviso, e la bacheca lo sa", async () => {
		const avvisi = [];
		const conAvvisi = createArchivio({
			aiRoot: root,
			call,
			emit: (name, payload) => events.push([name, payload]),
			warn: message => avvisi.push(message)
		});
		// Al posto di indice.md una cartella: la rinomina sopra non riesce.
		fs.mkdirSync(path.join(dir(), INDICE_FILE, "dentro"), { recursive: true });
		events.length = 0;
		const doc = await conAvvisi.create(ORG, {
			nomeFile: "piano.md",
			contenuto: Buffer.from("# Piano\n"),
			autore: "Marta",
			autoreTipo: "persona"
		});
		assert.ok(doc.id);
		assert.equal((await rows("documenti")).length, 1);
		expect(events).toStrictEqual([["ai.documenti.changed", { orgId: ORG }]]);
		assert.equal(avvisi.length, 1);
		assert.match(avvisi[0], /indice\.md/);
		assert.match(avvisi[0], new RegExp(ORG));
	});

	it("in testa le cartelle, poi una riga per documento", async () => {
		const m = await archivio.createFolder(ORG, { nome: "Marketing" });
		await archivio.createFolder(ORG, { nome: "Piani", padreId: m.id });
		const doc = await nuovo({
			titolo: "Piano editoriale",
			cartellaId: m.id,
			tag: ["seo", "blog"],
			taskId: "t1",
			taskTitolo: "Calendario di novembre"
		});
		await nuovo({ nomeFile: "b.csv", titolo: "Senza cartella" });
		await archivio.writeIndex(ORG);
		const testo = fs.readFileSync(path.join(dir(), INDICE_FILE), "utf8");
		assert.ok(testo.indexOf("- Marketing") < testo.indexOf("  - Piani"));
		assert.ok(testo.indexOf("  - Piani") < testo.indexOf("Piano editoriale"));
		const riga = testo.split("\n").find(line => line.includes("Piano editoriale"));
		assert.ok(riga.includes(`${doc.id}/piano.md`));
		assert.ok(riga.includes("Marketing"));
		assert.ok(riga.includes("seo, blog"));
		assert.ok(riga.includes("Sofia"));
		assert.ok(riga.includes("Calendario di novembre"));
		assert.match(riga, /\d{4}-\d{2}-\d{2}/);
		assert.ok(testo.includes("Senza cartella"));
		// Nessun file temporaneo rimasto.
		assert.deepEqual([...fs.readdirSync(dir()).filter(name => name.endsWith(".tmp"))], []);
	});

	it("con l'archivio vuoto l'indice c'è lo stesso", async () => {
		await archivio.writeIndex(ORG);
		assert.ok(fs.readFileSync(path.join(dir(), INDICE_FILE), "utf8").length > 0);
	});

	it("scritture ravvicinate: l'ultima vince", async () => {
		await Promise.all([
			nuovo({ nomeFile: "a.md", titolo: "Primo" }),
			nuovo({ nomeFile: "b.md", titolo: "Secondo" }),
			nuovo({ nomeFile: "c.md", titolo: "Terzo" })
		]);
		const testo = fs.readFileSync(path.join(dir(), INDICE_FILE), "utf8");
		for (const titolo of ["Primo", "Secondo", "Terzo"]) assert.ok(testo.includes(titolo));
	});
});

// ── Dalle consegne all'archivio ──

const sha = content => createHash("sha256").update(content).digest("hex");

describe("importDelivery", () => {
	const ID = "2026-11-16-piano";
	const UNO = "# Uno\n";
	const DUE = "# Due\n";
	const CSV = "mese,uscite\ngennaio,4\n";
	const CONFERMATI = [
		{ file: "01-a.md", titolo: "Primo", scelto: true },
		{ file: "02-b.md", titolo: "Secondo", scelto: true },
		{ file: "03-c.md", titolo: "Scartato", scelto: false }
	];

	// La creazione del task: i suoi documenti la portano in taskCreato.
	const CREATO = "2026-11-16T09:00:00.000Z";

	const deliverables = () => path.join(taskDir(root, ORG, ID), "deliverables");
	const staging = () => path.join(deliverables(), STAGING_DIR);

	// Il task come lo legge il flusso: senza `documentiImportati` (lib/repo).
	async function task(fields = {}) {
		await call(
			"db-tasks.create",
			{
				id: ID,
				orgId: ORG,
				titolo: "Piano di novembre",
				agente: "Sofia",
				fase: "fatto",
				documenti: CONFERMATI,
				creato: CREATO,
				...fields
			},
			orgMeta(ORG)
		);
		return createRepo({ aiRoot: root, call }).getTask(ORG, ID);
	}

	function write(rel, content) {
		const file = path.join(deliverables(), rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, content);
		return file;
	}

	// Una consegna normale: due .md confermati (e uno scartato rimasto lì), un
	// CSV in documenti/ e il manifesto.
	function deliver(manifest) {
		write("01-a.md", UNO);
		write("02-b.md", DUE);
		write("03-c.md", "# Scartato\n");
		write(`${STAGING_DIR}/piano.csv`, CSV);
		write(
			MANIFEST_FILE,
			JSON.stringify(
				manifest ?? [
					{ file: "piano.csv", titolo: "Piano", tag: ["SEO"], cartella: "Marketing" }
				]
			)
		);
	}

	const importa = (t, opts = {}) =>
		archivio.importDelivery(ORG, t, { agente: "Sofia", developer: false, ...opts });
	const docs = async () => (await rows("documenti")).sort((a, b) => a.id - b.id);
	const importati = async () => (await rows("tasks", { id: ID }))[0].documentiImportati;
	const testo = doc => fs.readFileSync(archivio.filePath(ORG, doc), "utf8");

	it("una consegna normale: i .md confermati e i file di documenti/ col manifesto", async () => {
		const marketing = await archivio.createFolder(ORG, { nome: "Marketing" });
		const t = await task();
		deliver();
		events.length = 0;
		expect(await importa(t)).toMatchObject({ importati: 3, avvisi: [] });

		const [a, b, csv, ...altri] = await docs();
		expect(altri).toStrictEqual([]);
		const comune = {
			autore: "Sofia",
			autoreTipo: "dipendente",
			modificatoDa: "Sofia",
			taskId: ID,
			taskTitolo: "Piano di novembre",
			taskCreato: CREATO
		};
		expect(a).toMatchObject({
			...comune,
			titolo: "Primo",
			file: "01-a.md",
			origine: "consegna/01-a.md",
			impronta: sha(UNO),
			cartellaId: null,
			tag: []
		});
		expect(b).toMatchObject({ ...comune, titolo: "Secondo", origine: "consegna/02-b.md" });
		expect(csv).toMatchObject({
			...comune,
			titolo: "Piano",
			file: "piano.csv",
			formato: "csv",
			origine: `${STAGING_DIR}/piano.csv`,
			impronta: sha(CSV),
			cartellaId: marketing.id,
			tag: ["seo"]
		});
		assert.equal(testo(a), UNO);
		assert.equal(testo(csv), CSV);
		expect(await importati()).toStrictEqual([
			{ origine: "consegna/01-a.md", impronta: sha(UNO), documentoId: a.id },
			{ origine: "consegna/02-b.md", impronta: sha(DUE), documentoId: b.id },
			{ origine: `${STAGING_DIR}/piano.csv`, impronta: sha(CSV), documentoId: csv.id }
		]);
		// Un solo avviso alla bacheca per tutta la consegna, con l'indice aggiornato.
		expect(events).toStrictEqual([["ai.documenti.changed", { orgId: ORG }]]);
		assert.match(fs.readFileSync(path.join(dir(), INDICE_FILE), "utf8"), /Piano/);
		// I file della consegna restano dove sono.
		assert.equal(fs.readFileSync(path.join(deliverables(), "01-a.md"), "utf8"), UNO);
	});

	it("senza documenti.json: nessun avviso, titolo dal nome; cartella che non c'è: senza cartella", async () => {
		const t = await task({ documenti: [] });
		write(`${STAGING_DIR}/elenco.txt`, "a\n");
		expect(await importa(t)).toMatchObject({ importati: 1, avvisi: [] });
		const [doc] = await docs();
		expect(doc).toMatchObject({ titolo: "elenco.txt", cartellaId: null, tag: [] });

		await call("db-tasks.remove", { id: ID }, orgMeta(ORG));
		await archivio.remove(ORG, doc.id);
		const altro = await task({ documenti: [] });
		write(
			MANIFEST_FILE,
			JSON.stringify([{ file: "elenco.txt", titolo: "Elenco", cartella: "Non/Esiste" }])
		);
		expect(await importa(altro)).toMatchObject({ importati: 1, avvisi: [] });
		const [dopo] = await docs();
		expect(dopo).toMatchObject({ titolo: "Elenco", cartellaId: null });
	});

	it("consegna ripetuta con file invariati non tocca l'archivio", async () => {
		const t = await task();
		deliver();
		await importa(t);
		const [a, b, csv] = await docs();
		// Una persona elimina un documento e corregge il testo di un altro.
		await archivio.remove(ORG, a.id);
		await archivio.writeText(ORG, b.id, "# Due, corretto da Marta\n", "Marta");
		events.length = 0;

		expect(await importa(t)).toMatchObject({ importati: 0, avvisi: [] });
		const dopo = await docs();
		expect(dopo.map(doc => doc.id)).toStrictEqual([b.id, csv.id]);
		assert.equal(testo(b), "# Due, corretto da Marta\n");
		assert.equal(dopo[0].modificatoDa, "Marta");
		expect(events).toStrictEqual([]);
		expect((await importati()).map(voce => voce.origine)).toStrictEqual([
			"consegna/01-a.md",
			"consegna/02-b.md",
			`${STAGING_DIR}/piano.csv`
		]);
	});

	it("perFile: il nome di ogni file di documenti/ importato o già importato, col suo documento", async () => {
		const t = await task();
		deliver();
		write(`${STAGING_DIR}/slide-1.png`, "png 1");
		write(`${STAGING_DIR}/slide-2.png`, "png 2");
		// Uno che non si prende: un link.
		fs.symlinkSync("/etc/hosts", path.join(staging(), "link.png"));
		const prima = await importa(t);
		const byFile = async () => new Map((await docs()).map(doc => [doc.file, doc.id]));
		const ids = await byFile();
		expect(prima.perFile).toStrictEqual(
			new Map([
				["piano.csv", ids.get("piano.csv")],
				["slide-1.png", ids.get("slide-1.png")],
				["slide-2.png", ids.get("slide-2.png")]
			])
		);

		// Di nuovo: slide-1 uguale (già importata), slide-2 cambiata (stesso
		// documento, contenuto nuovo); il piano eliminato da una persona non c'è.
		await archivio.remove(ORG, ids.get("piano.csv"));
		write(`${STAGING_DIR}/slide-2.png`, "png 2, rifatta");
		const dopo = await importa(t);
		expect(dopo.importati).toBe(1);
		expect(dopo.perFile).toStrictEqual(
			new Map([
				["slide-1.png", ids.get("slide-1.png")],
				["slide-2.png", ids.get("slide-2.png")]
			])
		);
	});

	it("consegna ripetuta con un .md cambiato: stesso documento, contenuto nuovo, titolo/tag/cartella della persona", async () => {
		const t = await task();
		deliver();
		await importa(t);
		const [a] = await docs();
		const cartella = await archivio.createFolder(ORG, { nome: "Archivio" });
		await archivio.update(
			ORG,
			a.id,
			{ titolo: "Titolo di Marta", tag: ["mio"], cartellaId: cartella.id },
			"Marta"
		);
		const NUOVO = "# Uno, rifatto dopo le modifiche\n";
		write("01-a.md", NUOVO);
		await new Promise(resolve => setTimeout(resolve, 5));

		expect(await importa(t)).toMatchObject({ importati: 1, avvisi: [] });
		const tutti = await docs();
		assert.equal(tutti.length, 3);
		const [dopo] = await rows("documenti", { id: a.id });
		expect(dopo).toMatchObject({
			titolo: "Titolo di Marta",
			tag: ["mio"],
			cartellaId: cartella.id,
			file: "01-a.md",
			formato: "md",
			dimensione: Buffer.byteLength(NUOVO),
			modificatoDa: "Sofia",
			autore: "Sofia",
			impronta: sha(NUOVO)
		});
		assert.ok(dopo.modificato > a.modificato);
		assert.equal(testo(dopo), NUOVO);
		const voci = await importati();
		assert.equal(voci.length, 3);
		expect(voci.find(voce => voce.origine === "consegna/01-a.md").impronta).toBe(sha(NUOVO));
	});

	it("un documento eliminato e riscritto diverso dal dipendente rinasce nuovo", async () => {
		const t = await task();
		deliver();
		await importa(t);
		const [a] = await docs();
		await archivio.remove(ORG, a.id);
		write("01-a.md", "# Uno, riscritto\n");
		expect(await importa(t)).toMatchObject({ importati: 1, avvisi: [] });
		const rinato = (await docs()).find(doc => doc.origine === "consegna/01-a.md");
		assert.notEqual(rinato.id, a.id);
		expect(rinato).toMatchObject({ titolo: "Primo", impronta: sha("# Uno, riscritto\n") });
	});

	it("un task rifatto con lo stesso id non tocca i documenti di quello eliminato", async () => {
		const t = await task();
		deliver();
		await importa(t);
		const [a] = await docs();
		await archivio.writeText(ORG, a.id, "# Uno, corretto da Marta\n", "Marta");
		// La persona elimina il task (i documenti restano) e lo rifà con lo stesso
		// titolo lo stesso giorno: stesso id, una riga nuova (lib/repo, lista vuota).
		await call("db-tasks.remove", { id: ID }, orgMeta(ORG));
		fs.rmSync(taskDir(root, ORG, ID), { recursive: true, force: true });
		const nuovo = await task({
			titolo: "Piano rifatto",
			documenti: [CONFERMATI[0]],
			creato: "2026-11-16T15:00:00.000Z",
			documentiImportati: []
		});
		write("01-a.md", "# Uno, nuovo task\n");

		expect(await importa(nuovo, { agente: "Luca" })).toMatchObject({
			importati: 1,
			avvisi: []
		});
		const [vecchio] = await rows("documenti", { id: a.id });
		expect(vecchio).toMatchObject({
			taskTitolo: "Piano di novembre",
			modificatoDa: "Marta",
			impronta: sha(UNO)
		});
		assert.equal(testo(vecchio), "# Uno, corretto da Marta\n");
		const rifatti = (await docs()).filter(doc => doc.taskTitolo === "Piano rifatto");
		expect(rifatti.map(doc => [doc.origine, doc.autore])).toStrictEqual([
			["consegna/01-a.md", "Luca"]
		]);
		assert.notEqual(rifatti[0].id, a.id);

		// La seconda consegna del task rifatto, con il file cambiato: cambia il suo
		// documento, quello del task eliminato resta con la correzione di Marta.
		const SECONDA = "# Uno, nuovo task, seconda consegna\n";
		write("01-a.md", SECONDA);
		expect(await importa(nuovo, { agente: "Luca" })).toMatchObject({
			importati: 1,
			avvisi: []
		});
		const [vecchioDopo] = await rows("documenti", { id: a.id });
		expect(vecchioDopo).toMatchObject({ modificatoDa: "Marta", impronta: sha(UNO) });
		assert.equal(testo(vecchioDopo), "# Uno, corretto da Marta\n");
		const [rifattoDopo] = await rows("documenti", { id: rifatti[0].id });
		expect(rifattoDopo).toMatchObject({ impronta: sha(SECONDA), modificatoDa: "Luca" });
		assert.equal(testo(rifattoDopo), SECONDA);
		assert.equal((await docs()).length, 4);
	});

	it("voci di prima senza documentoId: si cambia il documento con la stessa impronta, mai un altro", async () => {
		// Due documenti con lo stesso task e la stessa origine: uno di un task
		// eliminato (impronta VECCHIO) e uno di questo (impronta UNO), con la voce
		// scritta prima di documentoId.
		const VECCHIO = "# Uno, task eliminato\n";
		const crea = (contenuto, titolo) =>
			archivio.create(ORG, {
				nomeFile: "01-a.md",
				contenuto: Buffer.from(contenuto),
				titolo,
				autore: "Sofia",
				autoreTipo: "dipendente",
				taskId: ID,
				origine: "consegna/01-a.md",
				impronta: sha(contenuto)
			});
		const altro = await crea(VECCHIO, "Del task eliminato");
		const suo = await crea(UNO, "Di questo task");
		const t = await task({
			documenti: [CONFERMATI[0]],
			documentiImportati: [{ origine: "consegna/01-a.md", impronta: sha(UNO) }]
		});
		const NUOVO = "# Uno, cambiato\n";
		write("01-a.md", NUOVO);
		expect(await importa(t)).toMatchObject({ importati: 1, avvisi: [] });
		const [altroDopo] = await rows("documenti", { id: altro.id });
		assert.equal(testo(altroDopo), VECCHIO);
		assert.equal(altroDopo.impronta, sha(VECCHIO));
		const [suoDopo] = await rows("documenti", { id: suo.id });
		assert.equal(testo(suoDopo), NUOVO);
		expect(await importati()).toStrictEqual([
			{ origine: "consegna/01-a.md", impronta: sha(NUOVO), documentoId: suo.id }
		]);

		// Una voce vecchia che non trova il suo documento (eliminato): ne nasce uno.
		await archivio.remove(ORG, suo.id);
		await call(
			"db-tasks.update",
			{ id: ID, documentiImportati: [{ origine: "consegna/01-a.md", impronta: sha(NUOVO) }] },
			orgMeta(ORG)
		);
		write("01-a.md", "# Uno, ancora\n");
		expect(await importa(t)).toMatchObject({ importati: 1, avvisi: [] });
		const tutti = await docs();
		assert.equal(tutti.length, 2);
		assert.equal(testo(tutti[0]), VECCHIO);
		assert.equal(testo(tutti[1]), "# Uno, ancora\n");
		assert.notEqual(tutti[1].id, suo.id);
	});

	it("list per task: solo i documenti del task di adesso, non quelli di uno eliminato con lo stesso id", async () => {
		const t = await task({ documenti: [CONFERMATI[0]] });
		write("01-a.md", UNO);
		await importa(t);
		const [vecchio] = await docs();
		assert.equal(vecchio.taskCreato, CREATO);
		// Il task si elimina: i suoi documenti restano e il filtro li dà ancora.
		await call("db-tasks.remove", { id: ID }, orgMeta(ORG));
		fs.rmSync(taskDir(root, ORG, ID), { recursive: true, force: true });
		expect(
			(await archivio.list(ORG, { taskId: ID })).documenti.map(doc => doc.id)
		).toStrictEqual([vecchio.id]);
		// Rifatto con lo stesso id: si vedono solo i suoi.
		const rifatto = await task({
			documenti: [CONFERMATI[0]],
			creato: "2026-11-16T15:00:00.000Z",
			documentiImportati: []
		});
		expect((await archivio.list(ORG, { taskId: ID })).documenti).toStrictEqual([]);
		write("01-a.md", "# Uno, rifatto\n");
		await importa(rifatto);
		const lista = (await archivio.list(ORG, { taskId: ID })).documenti;
		assert.equal(lista.length, 1);
		assert.notEqual(lista[0].id, vecchio.id);
		assert.equal(lista[0].taskCreato, "2026-11-16T15:00:00.000Z");
		// Un documento senza taskCreato resta solo se il task lo nomina.
		const senza = await archivio.create(ORG, {
			nomeFile: "x.md",
			contenuto: Buffer.from("x"),
			taskId: ID,
			origine: "documenti/x.md",
			impronta: sha("x")
		});
		const estraneo = await archivio.create(ORG, {
			nomeFile: "y.md",
			contenuto: Buffer.from("y"),
			taskId: ID,
			origine: "documenti/y.md",
			impronta: sha("y")
		});
		await call(
			"db-tasks.update",
			{
				id: ID,
				documentiImportati: [
					...(await importati()),
					{ origine: "documenti/x.md", impronta: sha("x"), documentoId: senza.id }
				]
			},
			orgMeta(ORG)
		);
		const ids = (await archivio.list(ORG, { taskId: ID })).documenti.map(doc => doc.id);
		assert.ok(ids.includes(senza.id));
		assert.ok(!ids.includes(estraneo.id));
		assert.ok(!ids.includes(vecchio.id));
	});

	it("una cartella eliminata mentre si importa: il documento va in «Senza cartella»", async () => {
		const marketing = await archivio.createFolder(ORG, { nome: "Marketing" });
		// La cartella sparisce dopo che il manifesto l'ha trovata, prima dell'archivio.
		const lento = createArchivio({
			aiRoot: root,
			call: async (action, params, opts) => {
				if (action === "db-tasks.find" && (await rows("cartelle")).length)
					await archivio.removeFolder(ORG, marketing.id);
				return call(action, params, opts);
			}
		});
		const t = await task({ documenti: [] });
		write(`${STAGING_DIR}/piano.csv`, CSV);
		write(MANIFEST_FILE, JSON.stringify([{ file: "piano.csv", cartella: "Marketing" }]));
		expect(
			await lento.importDelivery(ORG, t, { agente: "Sofia", developer: false })
		).toMatchObject({ importati: 1, avvisi: [] });
		const [doc] = await docs();
		expect(doc).toMatchObject({ file: "piano.csv", cartellaId: null });
	});

	it("un link fisico in documenti/ non si prende: magari è un file da tenere nascosto", async () => {
		const t = await task({ documenti: [] });
		const segreto = path.join(root, "segreto.md");
		fs.writeFileSync(segreto, "segreto\n");
		fs.mkdirSync(staging(), { recursive: true });
		fs.linkSync(segreto, path.join(staging(), "copia.md"));
		write(`${STAGING_DIR}/vero.md`, "vero\n");
		const esito = await importa(t);
		assert.equal(esito.importati, 1);
		assert.equal(esito.avvisi.length, 1, esito.avvisi.join("\n"));
		assert.match(esito.avvisi[0], /copia\.md/);
		expect((await docs()).map(doc => doc.file)).toStrictEqual(["vero.md"]);
	});

	it("manifesto rotto: i file si importano lo stesso, con un avviso; i file da non prendere si saltano", async () => {
		const t = await task({ documenti: [] });
		const segreto = path.join(root, "segreto.md");
		fs.writeFileSync(segreto, "segreto\n");
		write(`${STAGING_DIR}/a.txt`, "a\n");
		write(`${STAGING_DIR}/grande.bin`, Buffer.alloc(26 * 1024 * 1024));
		fs.symlinkSync(segreto, path.join(staging(), "link.md"));
		write(`${STAGING_DIR}/.env`, "SEGRETO=1\n");
		fs.mkdirSync(path.join(staging(), "sotto"));
		write(MANIFEST_FILE, "{ non è json");

		const esito = await importa(t);
		assert.equal(esito.importati, 1);
		assert.equal(esito.avvisi.length, 5, esito.avvisi.join("\n"));
		for (const nome of [MANIFEST_FILE, "grande.bin", "link.md", ".env", "sotto"])
			assert.ok(
				esito.avvisi.some(avviso => avviso.includes(nome)),
				`nessun avviso per ${nome}`
			);
		const [doc, ...altri] = await docs();
		expect(altri).toStrictEqual([]);
		expect(doc).toMatchObject({ file: "a.txt", titolo: "a.txt" });
		expect(await importati()).toStrictEqual([
			{ origine: `${STAGING_DIR}/a.txt`, impronta: sha("a\n"), documentoId: doc.id }
		]);
	});

	it("documenti/ che è un link: non si segue, un avviso", async () => {
		const t = await task({ documenti: [] });
		const fuori = path.join(root, "fuori");
		fs.mkdirSync(fuori);
		fs.writeFileSync(path.join(fuori, "x.md"), "x\n");
		fs.mkdirSync(deliverables(), { recursive: true });
		fs.symlinkSync(fuori, staging());
		const esito = await importa(t);
		assert.equal(esito.importati, 0);
		assert.equal(esito.avvisi.length, 1);
		expect(await docs()).toStrictEqual([]);
		expect(await importati()).toStrictEqual([]);
	});

	it("sviluppatore: riassunto.md e ramo.bundle no, i file di documenti/ sì", async () => {
		const t = await task({ documenti: [] });
		write("riassunto.md", "Ho cambiato i titoli.\n");
		write("ramo.bundle", "pacchetto");
		write(`${STAGING_DIR}/note.md`, "# Note\n");
		expect(await importa(t, { developer: true })).toMatchObject({ importati: 1, avvisi: [] });
		const [doc, ...altri] = await docs();
		expect(altri).toStrictEqual([]);
		expect(doc).toMatchObject({ file: "note.md", origine: `${STAGING_DIR}/note.md` });
	});

	it("repo.saveTask dopo l'importazione non azzera documentiImportati", async () => {
		const repo = createRepo({ aiRoot: root, call });
		const t = await task();
		deliver();
		await importa(t);
		await repo.saveTask(ORG, Object.assign(t, { fase: "fatto", errore: "" }));
		assert.equal((await importati()).length, 3);
	});
});

describe("video", () => {
	const MB = 1024 * 1024;

	it("i formati video e i limiti per formato", () => {
		assert.deepEqual(VIDEO_FORMATS, ["mp4", "mov", "webm"]);
		assert.equal(MAX_VIDEO_BYTES, 500 * MB);
		assert.equal(maxBytesOf("mp4"), 500 * MB);
		assert.equal(maxBytesOf("mov"), 500 * MB);
		assert.equal(maxBytesOf("webm"), 500 * MB);
		assert.equal(maxBytesOf("png"), MAX_BYTES);
		assert.equal(maxBytesOf("md"), MAX_BYTES);
	});

	// Un file sparso: la dimensione c'è, i byte veri sono zeri senza occupare disco.
	function sparso(nome, byte) {
		const file = path.join(data.dir, nome);
		fs.writeFileSync(file, "");
		fs.truncateSync(file, byte);
		return file;
	}

	const shaFile = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

	it("create con sorgente: copia a stream, impronta e dimensione dal file", async () => {
		const file = path.join(data.dir, "clip.mp4");
		fs.writeFileSync(file, "contenuto del video");
		const doc = await archivio.create(ORG, {
			nomeFile: "clip.mp4",
			sorgente: file,
			titolo: "Clip",
			autore: "Maria",
			autoreTipo: "agente"
		});
		expect(doc).toMatchObject({ file: "clip.mp4", formato: "mp4", dimensione: 19 });
		assert.equal(fs.readFileSync(archivio.filePath(ORG, doc), "utf8"), "contenuto del video");
		const [riga] = await rows("documenti");
		assert.equal(
			riga.impronta,
			createHash("sha256").update("contenuto del video").digest("hex")
		);
		// Il file di partenza resta dov'è.
		assert.ok(fs.existsSync(file));
	});

	it("create con sorgente: un video oltre 500 MB è 413, nessuna riga e nessun file", async () => {
		const file = sparso("enorme.mp4", MAX_VIDEO_BYTES + 1);
		await assert.rejects(
			archivio.create(ORG, { nomeFile: "enorme.mp4", sorgente: file, autore: "Maria" }),
			rejects(413, "File troppo grande: al più 500 MB per un video")
		);
		assert.deepEqual(await rows("documenti"), []);
		assert.deepEqual(fs.existsSync(dir()) ? [...fs.readdirSync(dir())] : [], []);
	});

	it("create con sorgente: un file non video oltre 25 MB è 413 con il messaggio dei 25 MB", async () => {
		const file = sparso("grande.pdf", 30 * MB);
		await assert.rejects(
			archivio.create(ORG, { nomeFile: "grande.pdf", sorgente: file, autore: "Maria" }),
			rejects(413, "File troppo grande: al più 25 MB")
		);
		assert.deepEqual(await rows("documenti"), []);
	});

	it("create con contenuto: un video oltre 25 MB passa, un'immagine no", async () => {
		const doc = await archivio.create(ORG, {
			nomeFile: "clip.webm",
			contenuto: Buffer.alloc(MAX_BYTES + 1),
			autore: "Alessandro"
		});
		assert.equal(doc.dimensione, MAX_BYTES + 1);
		await assert.rejects(
			archivio.create(ORG, {
				nomeFile: "foto.png",
				contenuto: Buffer.alloc(MAX_BYTES + 1),
				autore: "Alessandro"
			}),
			rejects(413, "File troppo grande: al più 25 MB")
		);
	});

	it("replaceFile con sorgente: il file nuovo al posto di quello di prima", async () => {
		const doc = await nuovo({ nomeFile: "clip.mp4", contenuto: Buffer.from("vecchio") });
		const file = path.join(data.dir, "nuovo.mp4");
		fs.writeFileSync(file, "nuovo!");
		const cambiato = await archivio.replaceFile(
			ORG,
			doc.id,
			{ nomeFile: "clip.mp4", sorgente: file },
			"Alessandro"
		);
		assert.equal(cambiato.dimensione, 6);
		assert.equal(fs.readFileSync(archivio.filePath(ORG, cambiato), "utf8"), "nuovo!");
		expect(fs.readdirSync(path.join(dir(), String(doc.id)))).toStrictEqual(["clip.mp4"]);
	});

	describe("dalla consegna", () => {
		const ID = "2026-11-24-video";
		const deliverables = () => path.join(taskDir(root, ORG, ID), "deliverables");
		const staging = () => path.join(deliverables(), STAGING_DIR);

		async function task() {
			await call(
				"db-tasks.create",
				{
					id: ID,
					orgId: ORG,
					titolo: "Video di novembre",
					agente: "Maria",
					fase: "fatto",
					documenti: [],
					creato: "2026-11-24T09:00:00.000Z"
				},
				orgMeta(ORG)
			);
			return createRepo({ aiRoot: root, call }).getTask(ORG, ID);
		}

		function metti(nome, byte) {
			fs.mkdirSync(staging(), { recursive: true });
			const file = path.join(staging(), nome);
			fs.writeFileSync(file, "");
			fs.truncateSync(file, byte);
			return file;
		}

		const importa = t => archivio.importDelivery(ORG, t, { agente: "Maria", developer: false });
		const docs = async () => (await rows("documenti")).sort((a, b) => a.id - b.id);

		it("un .mp4 di 30 MB si importa; un .png di 30 MB e un .mp4 di 500 MB + 1 si saltano", async () => {
			const t = await task();
			const video = metti("promo.mp4", 30 * MB);
			metti("grande.png", 30 * MB);
			metti("enorme.mp4", MAX_VIDEO_BYTES + 1);

			const esito = await importa(t);
			assert.equal(esito.importati, 1);
			assert.equal(esito.avvisi.length, 2, esito.avvisi.join("\n"));
			assert.ok(
				esito.avvisi.some(a => a.includes("grande.png") && a.includes("oltre 25 MB")),
				esito.avvisi.join("\n")
			);
			assert.ok(
				esito.avvisi.some(a => a.includes("enorme.mp4") && a.includes("oltre 500 MB")),
				esito.avvisi.join("\n")
			);
			const [doc, ...altri] = await docs();
			expect(altri).toStrictEqual([]);
			expect(doc).toMatchObject({
				file: "promo.mp4",
				formato: "mp4",
				dimensione: 30 * MB,
				origine: `${STAGING_DIR}/promo.mp4`,
				impronta: shaFile(video)
			});
			assert.equal(fs.statSync(archivio.filePath(ORG, doc)).size, 30 * MB);
			expect(esito.perFile).toStrictEqual(new Map([["promo.mp4", doc.id]]));
		});

		it("la stessa consegna di nuovo: nessun duplicato, perFile c'è; cambiata, stesso documento", async () => {
			const t = await task();
			const video = metti("promo.mp4", 2 * MB);
			const prima = await importa(t);
			const [doc] = await docs();

			const uguale = await importa(t);
			assert.equal(uguale.importati, 0);
			expect(uguale.perFile).toStrictEqual(new Map([["promo.mp4", doc.id]]));
			assert.equal((await docs()).length, 1);

			const fd = fs.openSync(video, "r+");
			fs.writeSync(fd, "ciao", 0);
			fs.closeSync(fd);
			const cambiato = await importa(t);
			assert.equal(cambiato.importati, 1);
			const [dopo, ...altri] = await docs();
			expect(altri).toStrictEqual([]);
			assert.equal(dopo.id, doc.id);
			assert.notEqual(dopo.impronta, doc.impronta);
			assert.equal(dopo.impronta, shaFile(video));
			assert.equal(prima.importati, 1);
		});

		it("un video che è un link, o un link fisico, non si prende", async () => {
			const t = await task();
			const segreto = path.join(root, "segreto.mp4");
			fs.writeFileSync(segreto, "segreto");
			fs.mkdirSync(staging(), { recursive: true });
			fs.symlinkSync(segreto, path.join(staging(), "link.mp4"));
			fs.linkSync(segreto, path.join(staging(), "fisico.mp4"));
			metti("vero.mp4", 1024);
			const esito = await importa(t);
			assert.equal(esito.importati, 1);
			assert.equal(esito.avvisi.length, 2, esito.avvisi.join("\n"));
			assert.ok(esito.avvisi.some(a => a.includes("link.mp4")));
			assert.ok(esito.avvisi.some(a => a.includes("fisico.mp4")));
			expect((await docs()).map(doc => doc.file)).toStrictEqual(["vero.mp4"]);
		});
	});
});

describe("importLegacy", () => {
	const ID = "2026-10-01-vecchio";
	const deliverables = () => path.join(taskDir(root, ORG, ID), "deliverables");

	async function task(fields = {}) {
		await call(
			"db-tasks.create",
			{
				id: ID,
				orgId: ORG,
				titolo: "Analisi di ottobre",
				agente: "Sofia",
				fase: "fatto",
				documenti: [{ file: "01-a.md", titolo: "Primo", scelto: true }],
				creato: "2026-10-01T07:00:00.000Z",
				...fields
			},
			orgMeta(ORG)
		);
		const [row] = await rows("tasks", { id: ID });
		return row;
	}

	it("ogni .md di deliverables con la data del file, tranne riassunto.md", async () => {
		const t = await task();
		fs.mkdirSync(deliverables(), { recursive: true });
		const file = path.join(deliverables(), "01-a.md");
		fs.writeFileSync(file, "# Uno\n");
		fs.writeFileSync(path.join(deliverables(), "02-senza-titolo.md"), "# Due\n");
		fs.writeFileSync(path.join(deliverables(), "riassunto.md"), "Ho fatto.\n");
		const quando = new Date("2026-10-01T08:00:00Z");
		fs.utimesSync(file, quando, quando);

		expect(await archivio.importLegacy(ORG, t)).toStrictEqual({ importati: 2, avvisi: [] });
		const [uno, due, ...altri] = (await rows("documenti")).sort((a, b) => a.id - b.id);
		expect(altri).toStrictEqual([]);
		expect(uno).toMatchObject({
			titolo: "Primo",
			file: "01-a.md",
			origine: "consegna/01-a.md",
			impronta: sha("# Uno\n"),
			autore: "Sofia",
			autoreTipo: "dipendente",
			modificatoDa: "Sofia",
			taskId: ID,
			taskTitolo: "Analisi di ottobre",
			cartellaId: null,
			tag: [],
			creato: quando.getTime(),
			modificato: quando.getTime()
		});
		expect(due).toMatchObject({ file: "02-senza-titolo.md", titolo: "02-senza-titolo.md" });
		const [riga] = await rows("tasks", { id: ID });
		expect(riga.documentiImportati).toStrictEqual([
			{ origine: "consegna/01-a.md", impronta: sha("# Uno\n"), documentoId: uno.id },
			{ origine: "consegna/02-senza-titolo.md", impronta: sha("# Due\n"), documentoId: due.id }
		]);
		// Con la data di creazione del task.
		assert.equal(uno.taskCreato, "2026-10-01T07:00:00.000Z");
		// Copiati, non spostati.
		assert.ok(fs.existsSync(file));
	});

	it("un task senza documenti si segna con una lista vuota", async () => {
		const t = await task();
		expect(await archivio.importLegacy(ORG, t)).toStrictEqual({ importati: 0, avvisi: [] });
		const [riga] = await rows("tasks", { id: ID });
		expect(riga.documentiImportati).toStrictEqual([]);
		expect(await rows("documenti")).toStrictEqual([]);
	});

	it("un task mai importato ha documentiImportati null", async () => {
		const t = await task();
		assert.equal(t.documentiImportati, null);
	});

	const segnato = async () => (await rows("tasks", { id: ID }))[0].documentiImportati;

	it("un file saltato apposta (un link) dà un avviso e il task si segna lo stesso", async () => {
		const t = await task();
		fs.mkdirSync(deliverables(), { recursive: true });
		fs.writeFileSync(path.join(deliverables(), "01-a.md"), "# Uno\n");
		const segreto = path.join(root, "segreto.md");
		fs.writeFileSync(segreto, "segreto\n");
		fs.symlinkSync(segreto, path.join(deliverables(), "02-link.md"));

		const esito = await archivio.importLegacy(ORG, t);
		assert.equal(esito.importati, 1);
		assert.equal(esito.avvisi.length, 1);
		assert.match(esito.avvisi[0], /02-link\.md/);
		const [doc] = await rows("documenti");
		expect(await segnato()).toStrictEqual([
			{ origine: "consegna/01-a.md", impronta: sha("# Uno\n"), documentoId: doc.id }
		]);
	});

	it("un file che non si legge: avviso, il task non si segna e la volta dopo non si duplica nulla", async () => {
		const t = await task();
		fs.mkdirSync(deliverables(), { recursive: true });
		fs.writeFileSync(path.join(deliverables(), "01-a.md"), "# Uno\n");
		const chiuso = path.join(deliverables(), "02-chiuso.md");
		fs.writeFileSync(chiuso, "# Due\n");
		fs.chmodSync(chiuso, 0o000);
		let esito;
		try {
			esito = await archivio.importLegacy(ORG, t);
		} finally {
			fs.chmodSync(chiuso, 0o644);
		}
		assert.equal(esito.importati, 1);
		assert.equal(esito.avvisi.length, 1);
		assert.match(esito.avvisi[0], /02-chiuso\.md/);
		assert.equal(await segnato(), null);

		// Al prossimo avvio: solo quello che mancava, nessun doppione.
		expect(await archivio.importLegacy(ORG, t)).toStrictEqual({ importati: 1, avvisi: [] });
		expect((await rows("documenti")).map(doc => doc.origine).sort()).toStrictEqual([
			"consegna/01-a.md",
			"consegna/02-chiuso.md"
		]);
		assert.equal((await segnato()).length, 2);
	});

	it("un documento che non si scrive nell'archivio: avviso e il task non si segna", async () => {
		const t = await task();
		fs.mkdirSync(deliverables(), { recursive: true });
		fs.writeFileSync(path.join(deliverables(), "01-a.md"), "# Uno\n");
		fs.mkdirSync(dir(), { recursive: true });
		fs.chmodSync(dir(), 0o555);
		let esito;
		try {
			esito = await archivio.importLegacy(ORG, t);
		} finally {
			fs.chmodSync(dir(), 0o755);
		}
		assert.equal(esito.importati, 0);
		assert.equal(esito.avvisi.length, 1);
		assert.match(esito.avvisi[0], /01-a\.md/);
		assert.equal(await segnato(), null);
		expect(await rows("documenti")).toStrictEqual([]);
	});
});
