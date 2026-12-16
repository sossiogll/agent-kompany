"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { writeZip } = require("../../lib/zip");

let dir;

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-zip-")));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function file(name, content) {
	const percorso = path.join(dir, name);
	fs.writeFileSync(percorso, content);
	return percorso;
}

// Lo zip scritto in un file; `dimensione` è quella annunciata prima del primo byte.
async function zipInFile(voci, opzioni = {}) {
	const out = path.join(dir, "uscita.zip");
	let dimensione = null;
	await writeZip(fs.createWriteStream(out), voci, {
		...opzioni,
		prima: n => {
			dimensione = n;
		}
	});
	return { out, dimensione, raw: fs.readFileSync(out) };
}

// Le voci dell'intestazione centrale: nome, dimensioni, CRC e posizione.
function centrale(raw) {
	const fine = raw.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	assert.ok(fine >= 0, "manca la fine dell'intestazione centrale");
	const quante = raw.readUInt16LE(fine + 10);
	let inizio = raw.readUInt32LE(fine + 16);
	if (inizio === 0xffffffff) {
		// ZIP64: la posizione è nel record ZIP64, che il localizzatore indica.
		const localizzatore = fine - 20;
		assert.equal(raw.readUInt32LE(localizzatore), 0x07064b50);
		const record = Number(raw.readBigUInt64LE(localizzatore + 8));
		assert.equal(raw.readUInt32LE(record), 0x06064b50);
		inizio = Number(raw.readBigUInt64LE(record + 48));
	}
	const voci = [];
	for (let i = 0, p = inizio; i < quante; i++) {
		assert.equal(raw.readUInt32LE(p), 0x02014b50);
		const nomeLen = raw.readUInt16LE(p + 28);
		const extraLen = raw.readUInt16LE(p + 30);
		const commentoLen = raw.readUInt16LE(p + 32);
		voci.push({
			flag: raw.readUInt16LE(p + 8),
			metodo: raw.readUInt16LE(p + 10),
			crc: raw.readUInt32LE(p + 16),
			compressa: raw.readUInt32LE(p + 20),
			dimensione: raw.readUInt32LE(p + 24),
			nome: raw.subarray(p + 46, p + 46 + nomeLen).toString("utf8"),
			offset: raw.readUInt32LE(p + 42),
			extra: raw.subarray(p + 46 + nomeLen, p + 46 + nomeLen + extraLen)
		});
		p += 46 + nomeLen + extraLen + commentoLen;
	}
	return voci;
}

const unzip = (...args) => execFileSync("unzip", args, { encoding: "utf8" });

describe("writeZip", () => {
	const A = Buffer.from("# Il testo del post\n");
	const B = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256));

	test("due file: unzip li elenca con nomi e dimensioni giuste, CRC corretti", async () => {
		const voci = [
			{ nome: "01-testo è.md", file: file("a.md", A) },
			{ nome: "02-immagine.png", file: file("b.png", B) }
		];
		const { out, dimensione, raw } = await zipInFile(voci);
		assert.equal(dimensione, raw.length);

		const elenco = unzip("-l", out);
		expect(elenco).toMatch(new RegExp(`\\s${A.length}\\s.*01-testo`));
		expect(elenco).toMatch(new RegExp(`\\s${B.length}\\s.*02-immagine\\.png`));
		expect(elenco).toMatch(/\s2 files/);
		expect(unzip("-t", out)).toMatch(/No errors detected/);
		assert.ok(unzip("-p", out, "02-immagine.png").length > 0);

		expect(centrale(raw)).toMatchObject([
			{
				nome: "01-testo è.md",
				// Il nome è in UTF-8 (bit 11), senza compressione.
				flag: 0x0800,
				metodo: 0,
				crc: zlib.crc32(A),
				compressa: A.length,
				dimensione: A.length,
				offset: 0
			},
			{
				nome: "02-immagine.png",
				flag: 0x0800,
				metodo: 0,
				crc: zlib.crc32(B),
				compressa: B.length,
				dimensione: B.length
			}
		]);
		// Il contenuto è quello dei file, così com'è.
		const [, seconda] = centrale(raw);
		const locale = seconda.offset;
		const inizio = locale + 30 + raw.readUInt16LE(locale + 26) + raw.readUInt16LE(locale + 28);
		assert.ok(raw.subarray(inizio, inizio + B.length).equals(B));
	});

	test("un file vuoto e nessun file", async () => {
		const vuoto = await zipInFile([{ nome: "01-vuoto.txt", file: file("v.txt", "") }]);
		expect(unzip("-t", vuoto.out)).toMatch(/No errors detected/);
		expect(centrale(vuoto.raw)).toMatchObject([
			{ nome: "01-vuoto.txt", dimensione: 0, crc: 0 }
		]);

		const niente = await zipInFile([]);
		assert.equal(niente.raw.length, 22);
		assert.equal(niente.dimensione, 22);
	});

	test("oltre i 4 GB le posizioni vanno in ZIP64 (qui forzato): unzip lo legge", async () => {
		const voci = [
			{ nome: "01-a.md", file: file("a.md", A) },
			{ nome: "02-b.png", file: file("b.png", B) }
		];
		const { out, dimensione, raw } = await zipInFile(voci, { zip64Da: 0 });
		assert.equal(dimensione, raw.length);
		expect(unzip("-t", out)).toMatch(/No errors detected/);
		const [prima, seconda] = centrale(raw);
		assert.equal(prima.offset, 0xffffffff);
		// Il campo extra ZIP64 (0x0001) con la posizione vera.
		assert.equal(seconda.extra.readUInt16LE(0), 0x0001);
		const vera = Number(seconda.extra.readBigUInt64LE(4));
		assert.equal(raw.readUInt32LE(vera), 0x04034b50);
		assert.ok(unzip("-p", out, "01-a.md") === A.toString());
	});

	test("un file che non c'è: errore prima del primo byte", async () => {
		const out = fs.createWriteStream(path.join(dir, "rotto.zip"));
		let annunciato = false;
		await expect(
			writeZip(
				out,
				[
					{ nome: "01-a.md", file: file("a.md", A) },
					{ nome: "02-manca.png", file: path.join(dir, "manca.png") }
				],
				{ prima: () => (annunciato = true) }
			)
		).rejects.toThrow();
		assert.equal(annunciato, false);
		// `out` resta aperto e vuoto: chi chiama può ancora rispondere con un errore.
		assert.equal(out.bytesWritten, 0);
		assert.equal(out.writableEnded, false);
		out.destroy();
	});

	test("un link al posto di un file non si segue", async () => {
		const vero = file("vero.md", A);
		const link = path.join(dir, "link.md");
		fs.symlinkSync(vero, link);
		const out = fs.createWriteStream(path.join(dir, "l.zip"));
		await expect(writeZip(out, [{ nome: "01-l.md", file: link }])).rejects.toThrow();
		out.destroy();
	});
});
