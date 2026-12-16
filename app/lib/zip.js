"use strict";

const fs = require("node:fs");
const { pipeline } = require("node:stream/promises");
const zlib = require("node:zlib");

// Uno zip senza compressione (metodo 0, «stored»), scritto a pezzi: i file non
// stanno mai tutti in memoria, neanche un video da 500 MB. Le immagini e i
// video sono già compressi: comprimerli di nuovo non farebbe guadagnare quasi
// nulla. Il CRC di ogni file si calcola prima, leggendolo una volta (zlib.crc32
// di Node), così ogni intestazione è completa e lo zip si apre ovunque, anche
// con i lettori che non accettano il «data descriptor».

const FIRMA_LOCALE = 0x04034b50;
const FIRMA_CENTRALE = 0x02014b50;
const FIRMA_FINE = 0x06054b50;
const FIRMA_FINE_64 = 0x06064b50;
const FIRMA_LOCALIZZATORE_64 = 0x07064b50;
// Il nome del file è in UTF-8 (bit 11).
const NOME_UTF8 = 0x0800;
const VERSIONE = 20;
const VERSIONE_64 = 45;
// Creato su Unix: i permessi del file stanno negli attributi esterni.
const CREATO_DA = (3 << 8) | VERSIONE_64;
const PERMESSI = (0o100644 << 16) >>> 0;
const MAX_32 = 0xffffffff;
const LOCALE = 30;
const CENTRALE = 46;
const FINE = 22;
const FINE_64 = 56;
const LOCALIZZATORE_64 = 20;
const EXTRA_64 = 12;

// Data e ora di MS-DOS, nell'ora locale: dal 1980 in poi.
function dosTime(date) {
	const anno = Math.max(date.getFullYear(), 1980);
	return {
		ora: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		data: ((anno - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
	};
}

// Il file, aperto senza seguire link: deve essere un file vero.
async function apri(file) {
	const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
	try {
		const stat = await handle.stat();
		if (!stat.isFile()) throw new Error(`Non è un file: ${file}`);
		if (stat.size >= MAX_32) throw new Error(`File troppo grande per lo zip: ${file}`);
		return { handle, size: stat.size, mtime: stat.mtime };
	} catch (error) {
		await handle.close().catch(() => {});
		throw error;
	}
}

// I pezzi dei primi `size` byte del file, dall'inizio; il file resta aperto.
async function* pezzi(handle, size) {
	if (size === 0) return;
	let letti = 0;
	for await (const chunk of handle.createReadStream({
		start: 0,
		end: size - 1,
		autoClose: false
	})) {
		letti += chunk.length;
		yield chunk;
	}
	if (letti !== size) throw new Error("Il file è cambiato durante lo zip");
}

async function crcDi(handle, size) {
	let crc = 0;
	for await (const chunk of pezzi(handle, size)) crc = zlib.crc32(chunk, crc);
	return crc;
}

function intestazioneLocale(voce) {
	const buf = Buffer.alloc(LOCALE);
	buf.writeUInt32LE(FIRMA_LOCALE, 0);
	buf.writeUInt16LE(voce.versione, 4);
	buf.writeUInt16LE(NOME_UTF8, 6);
	buf.writeUInt16LE(0, 8);
	buf.writeUInt16LE(voce.dos.ora, 10);
	buf.writeUInt16LE(voce.dos.data, 12);
	buf.writeUInt32LE(voce.crc, 14);
	buf.writeUInt32LE(voce.size, 18);
	buf.writeUInt32LE(voce.size, 22);
	buf.writeUInt16LE(voce.nome.length, 26);
	buf.writeUInt16LE(0, 28);
	return Buffer.concat([buf, voce.nome]);
}

// Oltre i 4 GB la posizione della voce va nel campo extra ZIP64 (0x0001); le
// dimensioni no: un file solo non arriva mai a 4 GB.
function intestazioneCentrale(voce) {
	const extra = voce.zip64 ? Buffer.alloc(EXTRA_64) : Buffer.alloc(0);
	if (voce.zip64) {
		extra.writeUInt16LE(0x0001, 0);
		extra.writeUInt16LE(8, 2);
		extra.writeBigUInt64LE(BigInt(voce.offset), 4);
	}
	const buf = Buffer.alloc(CENTRALE);
	buf.writeUInt32LE(FIRMA_CENTRALE, 0);
	buf.writeUInt16LE(CREATO_DA, 4);
	buf.writeUInt16LE(voce.versione, 6);
	buf.writeUInt16LE(NOME_UTF8, 8);
	buf.writeUInt16LE(0, 10);
	buf.writeUInt16LE(voce.dos.ora, 12);
	buf.writeUInt16LE(voce.dos.data, 14);
	buf.writeUInt32LE(voce.crc, 16);
	buf.writeUInt32LE(voce.size, 20);
	buf.writeUInt32LE(voce.size, 24);
	buf.writeUInt16LE(voce.nome.length, 28);
	buf.writeUInt16LE(extra.length, 30);
	buf.writeUInt16LE(0, 32);
	buf.writeUInt16LE(0, 34);
	buf.writeUInt16LE(0, 36);
	buf.writeUInt32LE(PERMESSI, 38);
	buf.writeUInt32LE(voce.zip64 ? MAX_32 : voce.offset, 42);
	return Buffer.concat([buf, voce.nome, extra]);
}

// La fine dello zip: con l'intestazione centrale oltre i 4 GB, prima il record
// ZIP64 e il suo localizzatore.
function fine(quante, inizio, lunghezza, zip64) {
	const parti = [];
	if (zip64) {
		const record = Buffer.alloc(FINE_64);
		record.writeUInt32LE(FIRMA_FINE_64, 0);
		record.writeBigUInt64LE(BigInt(FINE_64 - 12), 4);
		record.writeUInt16LE(CREATO_DA, 12);
		record.writeUInt16LE(VERSIONE_64, 14);
		record.writeUInt32LE(0, 16);
		record.writeUInt32LE(0, 20);
		record.writeBigUInt64LE(BigInt(quante), 24);
		record.writeBigUInt64LE(BigInt(quante), 32);
		record.writeBigUInt64LE(BigInt(lunghezza), 40);
		record.writeBigUInt64LE(BigInt(inizio), 48);
		const localizzatore = Buffer.alloc(LOCALIZZATORE_64);
		localizzatore.writeUInt32LE(FIRMA_LOCALIZZATORE_64, 0);
		localizzatore.writeUInt32LE(0, 4);
		localizzatore.writeBigUInt64LE(BigInt(inizio + lunghezza), 8);
		localizzatore.writeUInt32LE(1, 16);
		parti.push(record, localizzatore);
	}
	const buf = Buffer.alloc(FINE);
	buf.writeUInt32LE(FIRMA_FINE, 0);
	buf.writeUInt16LE(quante, 8);
	buf.writeUInt16LE(quante, 10);
	buf.writeUInt32LE(lunghezza, 12);
	buf.writeUInt32LE(zip64 ? MAX_32 : inizio, 16);
	parti.push(buf);
	return Buffer.concat(parti);
}

/**
 * Scrive in `out` lo zip dei file `voci` ({ nome, file }: il nome nello zip e
 * il percorso del file), in quell'ordine, e chiude `out`. Prima apre tutti i
 * file (senza seguire link) e ne calcola il CRC: se uno manca la promessa si
 * rifiuta prima di aver scritto un byte, e `out` resta com'è. Poi chiama
 * `prima(dimensione)` con la lunghezza esatta dello zip (per Content-Length) e
 * scrive, rispettando la contropressione di `out`. `zip64Da`: da quale
 * posizione si passa a ZIP64 (solo per le prove: di base 4 GB).
 */
async function writeZip(out, voci, { prima = () => {}, zip64Da = MAX_32 } = {}) {
	const aperti = [];
	try {
		for (const voce of voci) aperti.push({ ...(await apri(voce.file)), nome: voce.nome });
		let offset = 0;
		const righe = [];
		for (const { handle, size, mtime, nome } of aperti) {
			const zip64 = offset >= zip64Da;
			const riga = {
				handle,
				size,
				nome: Buffer.from(String(nome), "utf8"),
				dos: dosTime(mtime),
				crc: await crcDi(handle, size),
				offset,
				zip64,
				versione: zip64 ? VERSIONE_64 : VERSIONE
			};
			riga.locale = intestazioneLocale(riga);
			offset += riga.locale.length + size;
			righe.push(riga);
		}
		const centrale = Buffer.concat(righe.map(intestazioneCentrale));
		const coda = fine(righe.length, offset, centrale.length, offset >= zip64Da);
		prima(offset + centrale.length + coda.length);
		await pipeline(async function* zip() {
			for (const riga of righe) {
				yield riga.locale;
				yield* pezzi(riga.handle, riga.size);
			}
			yield centrale;
			yield coda;
		}, out);
	} finally {
		await Promise.all(aperti.map(({ handle }) => handle.close().catch(() => {})));
	}
}

module.exports = { writeZip };
