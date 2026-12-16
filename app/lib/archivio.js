"use strict";

const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const { orgMeta } = require("./db");
const {
	DOCUMENT_FILE,
	MANIFEST_FILE,
	STAGING_DIR,
	VIDEO_FORMATS,
	documentiDir,
	taskDir
} = require("./store");
const { WorkflowError } = require("./workflow");

// I limiti dell'archivio dei documenti: i file stanno su disco, le righe nel
// database dell'organizzazione (servizi db-documenti e db-cartelle).
const MAX_BYTES = 25 * 1024 * 1024;
// I video (VIDEO_FORMATS, generati da Maria) arrivano fino a 500 MB, e si
// leggono e si copiano a pezzi; tutti gli altri formati restano a 25 MB.
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const TEXT_MAX = 2 * 1024 * 1024;
const TEXT_FORMATS = ["md", "txt", "csv", "json"];
const TAG_MAX = 20;
const TAG_LEN = 40;
const TITOLO_MAX = 200;
const CARTELLA_NOME_MAX = 80;
const PROFONDITA_MAX = 5;
const INDICE_FILE = "indice.md";

// Il riassunto dello sviluppatore (lib/workflow): resta nel task, non va
// nell'archivio.
const SUMMARY_FILE = "riassunto.md";
const READ_CHUNK = 64 * 1024;

const FILE_MAX = 120;
const EXT = /\.([A-Za-z0-9]{1,10})$/;

const SENZA_SEGNI = /\p{M}/gu;

/** Il limite di dimensione di un formato: 500 MB per i video, 25 MB per il resto. */
function maxBytesOf(formato) {
	return VIDEO_FORMATS.includes(formato) ? MAX_VIDEO_BYTES : MAX_BYTES;
}

// «25 MB» o «500 MB»: il limite scritto, per i messaggi.
function limiteScritto(max) {
	return `${max / (1024 * 1024)} MB`;
}

// Senza accenti né maiuscole: il confronto dei nomi delle cartelle.
function normalized(text) {
	return String(text).normalize("NFD").replace(SENZA_SEGNI, "").toLowerCase();
}

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Il nome con cui un file sta sul disco: senza percorso, accenti, caratteri
 * strani o punti iniziali, al più 120 caratteri, con l'estensione. Un nome non
 * valido si ripulisce; null se non ne resta uno con l'estensione.
 */
function cleanFileName(name) {
	if (typeof name !== "string") return null;
	const cleaned = name
		.normalize("NFD")
		.replace(SENZA_SEGNI, "")
		// Un percorso risalito (../../x.md) perde la parte di percorso davanti.
		.replace(/^(\.{1,2}[/\\])+/, "")
		.replace(/[^A-Za-z0-9._ -]/g, "-")
		.replace(/\.{2,}/g, ".")
		.replace(/ {2,}/g, " ")
		.replace(/^[. ]+/, "")
		.trim();
	const ext = cleaned.match(EXT)?.[0];
	if (!ext) return null;
	const base = cleaned.slice(0, -ext.length).replace(/[. ]+$/, "");
	if (!base) return null;
	return base.slice(0, FILE_MAX - ext.length).replace(/[. ]+$/, "") + ext;
}

/** I tag: minuscoli, senza doppioni né vuoti, al più 20 di al più 40 caratteri. */
function cleanTags(list) {
	if (!Array.isArray(list)) return [];
	const tags = list
		.filter(tag => typeof tag === "string")
		.map(tag => tag.trim().toLowerCase())
		.filter(tag => tag && tag.length <= TAG_LEN);
	return [...new Set(tags)].slice(0, TAG_MAX);
}

/** Il formato di un file: la sua estensione, minuscola. */
function formatOf(file) {
	return path.extname(String(file)).slice(1).toLowerCase();
}

// Chi ha fatto una modifica: il nome, o un oggetto che lo porta in `nome`.
function nomeDi(chi) {
	const nome = typeof chi === "object" && chi ? chi.nome : chi;
	return String(nome ?? "");
}

// Un id arrivato da fuori (un corpo JSON può portarlo come stringa) in numero
// intero, o null se non lo è: si confronta e si salva sempre quello.
function toId(value) {
	if (typeof value === "string" && !value.trim()) return null;
	if (typeof value !== "number" && typeof value !== "string") return null;
	const id = Number(value);
	return Number.isSafeInteger(id) ? id : null;
}

function titoloDi(value) {
	return oneLine(value).slice(0, TITOLO_MAX);
}

// Un file mai a metà: si scrive in un nome temporaneo accanto e poi si rinomina.
function writeAtomic(file, content) {
	const tmp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
	try {
		fs.writeFileSync(tmp, content);
		fs.renameSync(tmp, file);
	} catch (error) {
		fs.rmSync(tmp, { force: true });
		throw error;
	}
}

/** L'impronta di un contenuto: SHA-256, esadecimale. */
function improntaDi(contenuto) {
	return createHash("sha256").update(contenuto).digest("hex");
}

// Perché un file non si prende, dal suo stato: apposta (link, cartella, non un
// file normale), o null. Un link fisico è lo stesso file di un altro percorso,
// magari ~/.ssh.
function motivoNonFile(stat) {
	if (stat.isSymbolicLink()) return "è un link";
	if (stat.isDirectory()) return "è una cartella";
	if (!stat.isFile()) return "non è un file";
	if (stat.nlink > 1) return "è un link";
	return null;
}

/**
 * Un file lasciato da un dipendente, letto a pezzi (i video: mai tutto in
 * memoria) con le stesse cautele di readDelivered: aperto senza seguire link e
 * senza bloccarsi su una FIFO, e deve restare un file normale e non più grande
 * di `max` mentre si legge. Calcola l'impronta durante la lettura; con
 * `destinazione` copia anche i byte lì (in un file temporaneo accanto,
 * rinominato alla fine: mai un file a metà). Restituisce { impronta, dimensione }.
 */
async function leggiAPezzi(sorgente, max, destinazione = null) {
	const tmp = destinazione ? path.join(path.dirname(destinazione), `.${randomUUID()}.tmp`) : null;
	let fd;
	try {
		try {
			fd = fs.openSync(
				sorgente,
				fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
			);
		} catch (error) {
			if (error.code === "ELOOP") throw new WorkflowError(400, "è un link");
			throw new WorkflowError(400, `non si legge (${error.code ?? error.message})`);
		}
		// Fra il controllo e l'apertura il file può essere cambiato.
		const opened = fs.fstatSync(fd);
		const motivo = motivoNonFile(opened);
		if (motivo) throw new WorkflowError(400, motivo);
		const troppo = new WorkflowError(
			413,
			`File troppo grande: al più ${limiteScritto(max)}${max === MAX_VIDEO_BYTES ? " per un video" : ""}`
		);
		if (opened.size > max) throw troppo;
		const hash = createHash("sha256");
		let dimensione = 0;
		const conta = new Transform({
			transform(chunk, _encoding, done) {
				dimensione += chunk.length;
				// Un file che cresce mentre si legge non passa per uno piccolo.
				if (dimensione > max) return done(troppo);
				hash.update(chunk);
				return done(null, chunk);
			}
		});
		const lettura = fs.createReadStream(null, {
			fd,
			autoClose: false,
			highWaterMark: 1024 * 1024
		});
		if (tmp) {
			await pipeline(lettura, conta, fs.createWriteStream(tmp, { flags: "wx" }));
			fs.renameSync(tmp, destinazione);
		} else {
			await pipeline(
				lettura,
				conta,
				new Transform({ transform: (_chunk, _encoding, done) => done() })
			);
		}
		return { impronta: hash.digest("hex"), dimensione };
	} catch (error) {
		if (tmp) fs.rmSync(tmp, { force: true });
		throw error;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

// I file di un caricamento dalla bacheca stanno qui, nella cartella dei
// documenti dell'organizzazione (lo stesso disco: la copia finale è locale),
// finché il documento non c'è; dopo si tolgono. Indice e elenco leggono le
// righe del database, mai la cartella, quindi non li vedono.
const CARICAMENTO = /^\.caricamento-[0-9a-f-]{36}$/;
const CARICAMENTO_VECCHIO_MS = 24 * 60 * 60 * 1000;

/**
 * Un file temporaneo per un caricamento: { fd, percorso }, aperto in scrittura
 * ed esclusiva, nella cartella dei documenti di `orgId` (che c'è solo se
 * l'organizzazione c'è: una che non c'è è «non trovata», senza creare
 * niente). Con l'occasione toglie i temporanei di più di un giorno rimasti da
 * un programma chiuso a metà.
 */
function nuovoCaricamento(aiRoot, orgId) {
	const base = documentiDir(aiRoot, orgId);
	if (!fs.lstatSync(path.dirname(base), { throwIfNoEntry: false })?.isDirectory()) {
		const error = new Error("Organizzazione non trovata");
		error.code = "ENOTFOUND";
		throw error;
	}
	fs.mkdirSync(base, { recursive: true });
	for (const nome of fs.readdirSync(base)) {
		if (!CARICAMENTO.test(nome)) continue;
		const file = path.join(base, nome);
		const stat = fs.lstatSync(file, { throwIfNoEntry: false });
		if (stat && Date.now() - stat.mtimeMs > CARICAMENTO_VECCHIO_MS)
			fs.rmSync(file, { force: true });
	}
	const percorso = path.join(base, `.caricamento-${randomUUID()}`);
	return { fd: fs.openSync(percorso, "wx", 0o600), percorso };
}

/** Un percorso è un caricamento di `orgId` se è un file temporaneo nella sua cartella dei documenti. */
function eUnCaricamento(aiRoot, orgId, percorso) {
	if (typeof percorso !== "string" || !path.isAbsolute(percorso)) return false;
	const base = documentiDir(aiRoot, orgId);
	return (
		path.resolve(percorso) === percorso &&
		path.dirname(percorso) === base &&
		CARICAMENTO.test(path.basename(percorso))
	);
}

// Al più `max` byte da un file aperto; null se ce ne sono di più (un file che
// cresce mentre si legge non passa per uno piccolo).
function readAtMost(fd, max) {
	const chunks = [];
	const chunk = Buffer.alloc(READ_CHUNK);
	let total = 0;
	for (;;) {
		const n = fs.readSync(fd, chunk, 0, chunk.length, null);
		if (n === 0) break;
		total += n;
		if (total > max) return null;
		chunks.push(Buffer.from(chunk.subarray(0, n)));
	}
	return Buffer.concat(chunks, total);
}

/**
 * Un file lasciato da un dipendente: quello che lascia sul disco non è fidato.
 * Si apre senza seguire i link (e senza bloccarsi su una FIFO) e se ne leggono
 * al più 25 MB (500 MB per un video). Restituisce { contenuto, quando }
 * (quando = la data del file), o per un video { sorgente, dimensione, quando }
 * senza leggerlo: chi importa lo copia a pezzi (leggiAPezzi), con gli stessi
 * controlli. O { motivo } se il file non si prende: apposta (link, cartella,
 * oltre il limite) o, con `transitorio`, perché non si è potuto leggere
 * (permessi, disco).
 */
function readDelivered(file) {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return { motivo: "non c'è" };
	const motivo = motivoNonFile(stat);
	if (motivo) return { motivo };
	const formato = formatOf(file);
	const max = maxBytesOf(formato);
	if (stat.size > max) return { motivo: `oltre ${limiteScritto(max)}` };
	if (VIDEO_FORMATS.includes(formato))
		return { sorgente: file, dimensione: stat.size, quando: Math.round(stat.mtimeMs) };
	let fd;
	try {
		fd = fs.openSync(
			file,
			fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
		);
		// Fra il controllo e l'apertura il file può essere cambiato.
		const opened = fs.fstatSync(fd);
		if (!opened.isFile()) return { motivo: "non è un file" };
		if (opened.nlink > 1) return { motivo: "è un link" };
		const contenuto = readAtMost(fd, MAX_BYTES);
		if (!contenuto) return { motivo: "oltre 25 MB" };
		return { contenuto, quando: Math.round(opened.mtimeMs) };
	} catch (error) {
		if (error.code === "ELOOP") return { motivo: "è un link" };
		return { motivo: `non si legge (${error.code ?? error.message})`, transitorio: true };
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

// Le voci di documentiImportati che hanno la forma giusta: origine e impronta.
// Di solito anche documentoId, il documento creato o cambiato; le voci scritte
// prima che ci fosse (la migrazione dei task di prima) non lo hanno.
function voceValida(voce) {
	return typeof voce?.origine === "string" && typeof voce?.impronta === "string";
}

function voceOf({ origine, impronta, documentoId }) {
	return Number.isSafeInteger(documentoId)
		? { origine, impronta, documentoId }
		: { origine, impronta };
}

/**
 * Il documento `doc` è uno di quelli che le voci `voci` (documentiImportati di
 * un task) hanno importato: per il suo id o, per una voce senza documentoId,
 * per origine e impronta.
 */
function documentoDelTask(voci, doc) {
	if (!Array.isArray(voci)) return false;
	return voci.filter(voceValida).some(voce =>
		Number.isSafeInteger(voce.documentoId)
			? voce.documentoId === doc.id
			: voce.origine === doc.origine && voce.impronta === doc.impronta
	);
}

// La data di un istante a Roma, come «2026-11-16».
const ROMA_DAY = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/Rome",
	year: "numeric",
	month: "2-digit",
	day: "2-digit"
});

function toDocumento(row) {
	const { impronta, ...doc } = row;
	return doc;
}

function toCartella(row) {
	return { id: row.id, nome: row.nome, padreId: row.padreId ?? null };
}

// Le riscritture dell'indice di un'organizzazione si mettono in fila, per
// cartella dei documenti e non per istanza (la bacheca e il flusso dei task ne
// hanno una ciascuno): l'ultima vince e due non scrivono insieme.
const indexQueues = new Map();

// I percorsi di tutte le cartelle, «Marketing/Piani», per id.
function pathsOf(folders) {
	const byId = new Map(folders.map(folder => [folder.id, folder]));
	const pathOf = folder =>
		folder.padreId && byId.has(folder.padreId)
			? `${pathOf(byId.get(folder.padreId))}/${folder.nome}`
			: folder.nome;
	return new Map(folders.map(folder => [folder.id, pathOf(folder)]));
}

function indexText(folders, documenti) {
	const paths = pathsOf(folders);
	const lines = ["# Archivio dei documenti", "", "## Cartelle", ""];
	const tree = (padreId, indent) => {
		for (const folder of folders.filter(f => (f.padreId ?? null) === padreId)) {
			lines.push(`${"  ".repeat(indent)}- ${folder.nome}`);
			tree(folder.id, indent + 1);
		}
	};
	tree(null, 0);
	if (!folders.length) lines.push("Nessuna cartella.");
	lines.push("", "## Documenti", "");
	for (const doc of documenti) {
		const parts = [
			`**${doc.titolo}**`,
			`file: ${doc.id}/${doc.file}`,
			`cartella: ${paths.get(doc.cartellaId) ?? "—"}`,
			`tag: ${doc.tag?.length ? doc.tag.join(", ") : "—"}`,
			`autore: ${doc.autore || "—"}`,
			`data: ${ROMA_DAY.format(doc.creato)}`,
			`task: ${doc.taskId ? oneLine(doc.taskTitolo || doc.taskId) : "—"}`
		];
		lines.push(`- ${parts.join(" · ")}`);
	}
	if (!documenti.length) lines.push("Nessun documento.");
	return `${lines.join("\n")}\n`;
}

/**
 * indice.md vuoto nella cartella dei documenti `dir`, se non c'è: il prompt
 * di sistema lo cita anche in un'organizzazione senza documenti (lib/runner).
 * Uno che c'è già non si tocca.
 */
function ensureIndex(dir) {
	fs.mkdirSync(dir, { recursive: true });
	try {
		fs.writeFileSync(path.join(dir, INDICE_FILE), indexText([], []), { flag: "wx" });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
	}
}

/**
 * `warn` riceve gli avvisi che non fermano niente, come un indice.md che non
 * si scrive.
 */
function createArchivio({
	aiRoot,
	call,
	emit = () => {},
	warn = message => console.warn(message)
}) {
	const db = (orgId, action, params) => call(action, params, orgMeta(orgId));

	function baseDir(orgId) {
		return documentiDir(aiRoot, orgId);
	}

	function docDir(orgId, id) {
		return path.join(baseDir(orgId), String(id));
	}

	/** Il percorso del file di un documento, sempre dentro la cartella dei documenti. */
	function filePath(orgId, doc) {
		const base = baseDir(orgId);
		const file = path.resolve(base, String(doc.id), String(doc.file));
		if (!file.startsWith(base + path.sep))
			throw new WorkflowError(404, "Documento non trovato");
		return file;
	}

	async function fetchDoc(orgId, id) {
		const number = toId(id);
		if (number === null) throw new WorkflowError(404, "Documento non trovato");
		const [row] = await db(orgId, "db-documenti.find", { query: { id: number, orgId } });
		if (!row) throw new WorkflowError(404, "Documento non trovato");
		return row;
	}

	async function allFolders(orgId) {
		return db(orgId, "db-cartelle.find", { query: { orgId }, sort: ["nome", "id"] });
	}

	// L'id di una cartella che c'è, come numero; null (o vuoto) è «nessuna
	// cartella». Una che non c'è è 404, o null con `ripiego` (le importazioni:
	// la cartella può sparire mentre si importa).
	async function folderRef(orgId, value, { ripiego = false } = {}) {
		if (value === null || value === undefined || value === "") return null;
		const id = toId(value);
		const [row] =
			id === null ? [] : await db(orgId, "db-cartelle.find", { query: { id, orgId } });
		if (row) return id;
		if (ripiego) return null;
		throw new WorkflowError(404, "Cartella non trovata");
	}

	// Una cartella eliminata fra il controllo e il salvataggio (removeFolder non
	// ha visto la riga): il documento va in «Senza cartella», mai a una cartella
	// che non c'è.
	async function keepFolder(orgId, row) {
		if (row.cartellaId === null || row.cartellaId === undefined) return row;
		if ((await folderRef(orgId, row.cartellaId, { ripiego: true })) !== null) return row;
		return db(orgId, "db-documenti.update", { id: row.id, cartellaId: null });
	}

	// Il file `file` (nome già ripulito) ha `dimensione` byte: al più 500 MB un
	// video, 25 MB il resto.
	function assertSize(dimensione, file) {
		const formato = formatOf(file);
		if (dimensione > maxBytesOf(formato))
			throw new WorkflowError(
				413,
				VIDEO_FORMATS.includes(formato)
					? "File troppo grande: al più 500 MB per un video"
					: "File troppo grande: al più 25 MB"
			);
	}

	// La dimensione di un file da copiare (`sorgente`, un percorso), per il
	// controllo del limite prima di scrivere qualsiasi cosa.
	function sizeOfSource(sorgente) {
		const stat = fs.statSync(sorgente, { throwIfNoEntry: false });
		if (!stat?.isFile()) throw new WorkflowError(400, "Manca il file");
		return stat.size;
	}

	function assertName(nomeFile) {
		const file = cleanFileName(nomeFile);
		if (!file) throw new WorkflowError(400, "Nome di file non valido");
		return file;
	}

	// La modifica è salvata: un indice che non si scrive non la fa fallire (si
	// riscrive alla prossima), lo dice un avviso.
	async function changed(orgId) {
		try {
			await writeIndex(orgId);
		} catch (error) {
			warn(`Archivio dei documenti di ${orgId}: ${INDICE_FILE} non scritto: ${error.message}`);
		}
		emit("ai.documenti.changed", { orgId });
	}

	/**
	 * I documenti (tutti, o quelli del task `taskId`) e le cartelle. Un task
	 * eliminato e rifatto ha lo stesso id: se il task c'è si danno solo i
	 * documenti nati da lui (taskCreato uguale al suo creato; uno senza
	 * taskCreato se il task lo nomina in documentiImportati).
	 */
	async function list(orgId, { taskId } = {}) {
		const query = taskId ? { orgId, taskId } : { orgId };
		const [documenti, cartelle, [task]] = await Promise.all([
			db(orgId, "db-documenti.find", { query, sort: ["-modificato", "-id"] }),
			allFolders(orgId),
			taskId ? db(orgId, "db-tasks.find", { query: { id: taskId, orgId } }) : []
		]);
		const suoi = task
			? documenti.filter(doc =>
					doc.taskCreato
						? doc.taskCreato === task.creato
						: documentoDelTask(task.documentiImportati, doc)
				)
			: documenti;
		return { documenti: suoi.map(toDocumento), cartelle: cartelle.map(toCartella) };
	}

	async function get(orgId, id) {
		return toDocumento(await fetchDoc(orgId, id));
	}

	// La riga e il file di un documento nuovo, senza riscrivere l'indice né
	// avvisare: lo fa chi chiama, una volta sola anche per tanti documenti.
	// `quando` (creato e modificato) solo dalle importazioni: di base adesso.
	async function insert(
		orgId,
		{
			nomeFile,
			contenuto,
			sorgente,
			titolo,
			cartellaId,
			tag,
			autore,
			autoreTipo,
			taskId,
			taskTitolo,
			taskCreato,
			origine,
			impronta,
			quando,
			ripiego = false
		}
	) {
		const file = assertName(nomeFile);
		const dimensione = sorgente ? sizeOfSource(sorgente) : contenuto.length;
		assertSize(dimensione, file);
		const cartella = await folderRef(orgId, cartellaId, { ripiego });
		const now = quando ?? Date.now();
		let row = await db(orgId, "db-documenti.create", {
			orgId,
			titolo: titoloDi(titolo) || file.replace(EXT, ""),
			file,
			formato: formatOf(file),
			dimensione,
			cartellaId: cartella,
			tag: cleanTags(tag),
			autore: nomeDi(autore),
			autoreTipo: String(autoreTipo ?? ""),
			taskId: taskId ?? null,
			taskTitolo: taskTitolo ?? null,
			taskCreato: taskCreato || null,
			origine: origine ?? null,
			// Copiando da un percorso l'impronta viene dalla copia (sotto).
			impronta: sorgente ? null : (impronta ?? null),
			creato: now,
			modificato: now,
			modificatoDa: nomeDi(autore)
		});
		try {
			fs.mkdirSync(docDir(orgId, row.id), { recursive: true });
			if (sorgente) {
				const copia = await leggiAPezzi(
					sorgente,
					maxBytesOf(formatOf(file)),
					filePath(orgId, row)
				);
				row = await db(orgId, "db-documenti.update", {
					id: row.id,
					dimensione: copia.dimensione,
					impronta: copia.impronta
				});
			} else writeAtomic(filePath(orgId, row), contenuto);
		} catch (error) {
			// Una riga senza il suo file non deve restare.
			await db(orgId, "db-documenti.remove", { id: row.id }).catch(() => {});
			fs.rmSync(docDir(orgId, row.id), { recursive: true, force: true });
			throw error;
		}
		return keepFolder(orgId, row);
	}

	async function create(
		orgId,
		{
			nomeFile,
			contenuto,
			sorgente,
			titolo,
			cartellaId,
			tag,
			autore,
			autoreTipo,
			taskId,
			taskTitolo,
			origine,
			impronta
		}
	) {
		const row = await insert(orgId, {
			nomeFile,
			contenuto,
			sorgente,
			titolo,
			cartellaId,
			tag,
			autore,
			autoreTipo,
			taskId,
			taskTitolo,
			origine,
			impronta
		});
		await changed(orgId);
		return toDocumento(row);
	}

	async function update(orgId, id, { titolo, cartellaId, tag } = {}, chi) {
		const doc = await fetchDoc(orgId, id);
		const changes = {};
		if (titolo !== undefined) {
			changes.titolo = titoloDi(titolo);
			if (!changes.titolo) throw new WorkflowError(400, "Scrivi il titolo");
		}
		if (cartellaId !== undefined) {
			changes.cartellaId = await folderRef(orgId, cartellaId);
		}
		if (tag !== undefined) changes.tag = cleanTags(tag);
		const row = await keepFolder(
			orgId,
			await db(orgId, "db-documenti.update", {
				id: doc.id,
				...changes,
				modificato: Date.now(),
				modificatoDa: nomeDi(chi)
			})
		);
		await changed(orgId);
		return toDocumento(row);
	}

	async function writeText(orgId, id, testo, chi) {
		const doc = await fetchDoc(orgId, id);
		if (!TEXT_FORMATS.includes(doc.formato))
			throw new WorkflowError(400, "Si modificano come testo solo md, txt, csv e json");
		const contenuto = Buffer.from(String(testo ?? ""), "utf8");
		if (contenuto.length > TEXT_MAX)
			throw new WorkflowError(413, "Testo troppo lungo: al più 2 MB");
		writeAtomic(filePath(orgId, doc), contenuto);
		const row = await db(orgId, "db-documenti.update", {
			id: doc.id,
			dimensione: contenuto.length,
			modificato: Date.now(),
			modificatoDa: nomeDi(chi)
		});
		await changed(orgId);
		return toDocumento(row);
	}

	// Il file nuovo al posto di quello del documento `doc`, con `extra` nella
	// riga; senza riscrivere l'indice né avvisare, come insert. Con `sorgente`
	// il file si copia a pezzi; `conImpronta` ne mette nella riga l'impronta
	// calcolata durante la copia (le importazioni).
	async function swapFile(
		orgId,
		doc,
		{ nomeFile, contenuto, sorgente },
		chi,
		extra = {},
		{ conImpronta = false } = {}
	) {
		const file = assertName(nomeFile);
		assertSize(sorgente ? sizeOfSource(sorgente) : contenuto.length, file);
		const target = filePath(orgId, { id: doc.id, file });
		fs.mkdirSync(docDir(orgId, doc.id), { recursive: true });
		let copia = null;
		if (sorgente) copia = await leggiAPezzi(sorgente, maxBytesOf(formatOf(file)), target);
		else writeAtomic(target, contenuto);
		const row = await db(orgId, "db-documenti.update", {
			id: doc.id,
			file,
			formato: formatOf(file),
			dimensione: copia ? copia.dimensione : contenuto.length,
			...extra,
			...(copia && conImpronta ? { impronta: copia.impronta } : {}),
			modificato: Date.now(),
			modificatoDa: nomeDi(chi)
		});
		// Il file di prima, e ogni altro avanzo, esce dalla cartella del documento.
		for (const name of fs.readdirSync(docDir(orgId, doc.id)))
			if (name !== file)
				fs.rmSync(path.join(docDir(orgId, doc.id), name), { recursive: true, force: true });
		return row;
	}

	async function replaceFile(orgId, id, { nomeFile, contenuto, sorgente }, chi) {
		const doc = await fetchDoc(orgId, id);
		const row = await swapFile(orgId, doc, { nomeFile, contenuto, sorgente }, chi);
		await changed(orgId);
		return toDocumento(row);
	}

	async function remove(orgId, id) {
		const doc = await fetchDoc(orgId, id);
		await db(orgId, "db-documenti.remove", { id: doc.id });
		fs.rmSync(docDir(orgId, doc.id), { recursive: true, force: true });
		await changed(orgId);
	}

	// ── Cartelle ──

	function assertFolderName(nome) {
		const clean = typeof nome === "string" ? oneLine(nome) : "";
		if (!clean || clean.length > CARTELLA_NOME_MAX || clean.includes("/"))
			throw new WorkflowError(400, "Nome di cartella non valido");
		return clean;
	}

	// I livelli da una cartella alla radice, lei compresa.
	function depthOf(byId, id) {
		let depth = 0;
		for (let at = id; at !== null && at !== undefined; at = byId.get(at)?.padreId) depth++;
		return depth;
	}

	// I livelli del suo sottoalbero, lei compresa.
	function heightOf(folders, id) {
		const children = folders.filter(folder => folder.padreId === id);
		return 1 + Math.max(0, ...children.map(child => heightOf(folders, child.id)));
	}

	function assertFree(folders, nome, padreId, exceptId) {
		const key = normalized(nome);
		const clash = folders.some(
			folder =>
				folder.id !== exceptId &&
				(folder.padreId ?? null) === padreId &&
				normalized(folder.nome) === key
		);
		if (clash) throw new WorkflowError(409, "Esiste già una cartella con questo nome qui");
	}

	async function createFolder(orgId, { nome, padreId } = {}) {
		const clean = assertFolderName(nome);
		const padre = await folderRef(orgId, padreId);
		const folders = await allFolders(orgId);
		const byId = new Map(folders.map(folder => [folder.id, folder]));
		if (depthOf(byId, padre) + 1 > PROFONDITA_MAX)
			throw new WorkflowError(400, "Cartelle annidate al più 5 livelli");
		assertFree(folders, clean, padre, null);
		const row = await db(orgId, "db-cartelle.create", { orgId, nome: clean, padreId: padre });
		await changed(orgId);
		return toCartella(row);
	}

	async function updateFolder(orgId, id, { nome, padreId } = {}) {
		const folders = await allFolders(orgId);
		const byId = new Map(folders.map(folder => [folder.id, folder]));
		const current = byId.get(toId(id));
		if (!current) throw new WorkflowError(404, "Cartella non trovata");
		const clean = nome === undefined ? current.nome : assertFolderName(nome);
		const padre =
			padreId === undefined ? (current.padreId ?? null) : await folderRef(orgId, padreId);
		// Dentro se stessa o dentro una sua discendente: salendo dalla nuova madre si
		// incontrerebbe la cartella stessa.
		for (let at = padre; at !== null && at !== undefined; at = byId.get(at)?.padreId)
			if (at === current.id)
				throw new WorkflowError(400, "Una cartella non può stare dentro se stessa");
		if (depthOf(byId, padre) + heightOf(folders, current.id) > PROFONDITA_MAX)
			throw new WorkflowError(400, "Cartelle annidate al più 5 livelli");
		assertFree(folders, clean, padre, current.id);
		const row = await db(orgId, "db-cartelle.update", {
			id: current.id,
			nome: clean,
			padreId: padre
		});
		await changed(orgId);
		return toCartella(row);
	}

	// Un nome libero sotto la madre: se c'è già, «nome (2)», «nome (3)»…
	function freeName(folders, nome, padreId) {
		const taken = new Set(
			folders
				.filter(folder => (folder.padreId ?? null) === padreId)
				.map(folder => normalized(folder.nome))
		);
		let candidate = nome;
		for (let n = 2; taken.has(normalized(candidate)); n++) {
			const suffix = ` (${n})`;
			candidate = nome.slice(0, CARTELLA_NOME_MAX - suffix.length).trimEnd() + suffix;
		}
		return candidate;
	}

	async function removeFolder(orgId, id) {
		const folders = await allFolders(orgId);
		const current = folders.find(folder => folder.id === toId(id));
		if (!current) throw new WorkflowError(404, "Cartella non trovata");
		const padre = current.padreId ?? null;
		// Niente si perde: documenti e sottocartelle salgono alla madre (o in cima).
		const documenti = await db(orgId, "db-documenti.find", {
			query: { orgId, cartellaId: current.id }
		});
		for (const doc of documenti)
			await db(orgId, "db-documenti.update", { id: doc.id, cartellaId: padre });
		const others = folders.filter(folder => folder.id !== current.id);
		for (const figlia of others.filter(folder => folder.padreId === current.id)) {
			// Se sopra c'è già una cartella con lo stesso nome, la figlia prende un numero.
			figlia.nome = freeName(others, figlia.nome, padre);
			figlia.padreId = padre;
			await db(orgId, "db-cartelle.update", {
				id: figlia.id,
				nome: figlia.nome,
				padreId: padre
			});
		}
		await db(orgId, "db-cartelle.remove", { id: current.id });
		await changed(orgId);
	}

	// I percorsi di tutte le cartelle, ordinati.
	async function folderPaths(orgId) {
		return [...pathsOf(await allFolders(orgId)).values()].sort();
	}

	/** L'id della cartella con questo percorso, o null. */
	async function folderByPath(orgId, percorso) {
		const names = String(percorso ?? "")
			.split("/")
			.map(oneLine);
		if (!names.every(Boolean)) return null;
		const folders = await allFolders(orgId);
		let padreId = null;
		for (const name of names) {
			const found = folders.find(
				folder =>
					(folder.padreId ?? null) === padreId &&
					normalized(folder.nome) === normalized(name)
			);
			if (!found) return null;
			padreId = found.id;
		}
		return padreId;
	}

	// ── Dalle consegne ──

	function deliverablesOf(orgId, task) {
		return path.join(taskDir(aiRoot, orgId, task.id), "deliverables");
	}

	// documenti.json: i file elencati per nome, la prima voce per ciascuno.
	// Mancante non dice nulla; rotto vale come vuoto, con un avviso.
	function readManifest(deliverables, avvisi) {
		const file = path.join(deliverables, MANIFEST_FILE);
		if (!fs.lstatSync(file, { throwIfNoEntry: false })) return new Map();
		const { contenuto } = readDelivered(file);
		let list = null;
		try {
			list = contenuto ? JSON.parse(contenuto.toString("utf8")) : null;
		} catch {
			// Rotto: come vuoto, lo dice l'avviso qui sotto.
		}
		if (!Array.isArray(list)) {
			avvisi.push(
				`${MANIFEST_FILE} non valido: i documenti si archiviano col nome del file, senza tag né cartella`
			);
			return new Map();
		}
		const voci = new Map();
		for (const voce of list)
			if (typeof voce?.file === "string" && !voci.has(voce.file)) voci.set(voce.file, voce);
		return voci;
	}

	// I nomi in deliverables/documenti/, in ordine. Una documenti/ che non è una
	// cartella vera (un link) non si apre.
	function stagingNames(deliverables, avvisi) {
		const dir = path.join(deliverables, STAGING_DIR);
		const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
		if (!stat) return [];
		if (!stat.isDirectory()) {
			avvisi.push(`${STAGING_DIR}/ non è una cartella: nessun file archiviato da lì`);
			return [];
		}
		return fs.readdirSync(dir).sort();
	}

	// L'ultima importazione del task, dalla sua riga: il task del flusso non la
	// porta (lib/repo).
	async function importedOf(orgId, task) {
		const [row] = await db(orgId, "db-tasks.find", { query: { id: task.id, orgId } });
		const list = row ? row.documentiImportati : task.documentiImportati;
		return Array.isArray(list) ? list.filter(voceValida) : [];
	}

	// Il documento che la voce `voce` di questo task ha importato, o null (mai
	// importato, o eliminato da una persona). Per id, e solo se è di questo
	// task; una voce scritta prima di documentoId lo cerca per task, origine e
	// impronta, mai un documento qualsiasi con la stessa origine: un task
	// rifatto con lo stesso id di uno eliminato non tocca i documenti di quello.
	async function importedDoc(orgId, task, voce) {
		if (!voce) return null;
		const query = Number.isSafeInteger(voce.documentoId)
			? { orgId, id: voce.documentoId, taskId: task.id }
			: { orgId, taskId: task.id, origine: voce.origine, impronta: voce.impronta };
		const [doc] = await db(orgId, "db-documenti.find", { query, sort: ["id"], limit: 1 });
		return doc ?? null;
	}

	/**
	 * I candidati nell'archivio. Uno con la stessa impronta dell'ultima
	 * importazione della sua origine si salta: un documento eliminato non torna e
	 * una modifica di una persona non si perde. Se no, e se il documento di
	 * quella importazione c'è ancora (importedDoc), prende il contenuto nuovo
	 * (titolo, tag e cartella restano); se non c'è (eliminato) o l'origine è
	 * nuova, ne nasce uno. Alla fine documentiImportati nel task (una voce per
	 * origine: l'ultima impronta e il suo documento) e un solo avviso alla bacheca.
	 * `parziale: false` (la migrazione): con un candidato non riuscito, o con
	 * `falliti` già contati da chi chiama, il task non si segna e si riprova.
	 * Restituisce quanti documenti ha creato o cambiato e `voci`, l'origine →
	 * { impronta, documentoId } dopo l'importazione.
	 */
	async function archive(
		orgId,
		task,
		candidati,
		{ chi, prima, avvisi, parziale = true, falliti: giaFalliti = 0 }
	) {
		const voci = new Map(prima.map(voce => [voce.origine, voceOf(voce)]));
		let importati = 0;
		let falliti = giaFalliti;
		try {
			for (const candidato of candidati) {
				const { nome, nomeFile, origine, contenuto, sorgente } = candidato;
				try {
					// Un video non si legge intero: se l'origine c'è già se ne calcola
					// l'impronta a pezzi per il confronto, se no la dà la copia.
					let impronta = null;
					if (!sorgente) impronta = improntaDi(contenuto);
					else if (voci.has(origine))
						({ impronta } = await leggiAPezzi(
							sorgente,
							maxBytesOf(formatOf(nomeFile))
						));
					if (impronta && voci.get(origine)?.impronta === impronta) continue;
					const doc = await importedDoc(orgId, task, voci.get(origine));
					const row = doc
						? await swapFile(
								orgId,
								doc,
								{ nomeFile, contenuto, sorgente },
								chi,
								sorgente ? {} : { impronta },
								{ conImpronta: Boolean(sorgente) }
							)
						: await insert(orgId, {
								nomeFile,
								contenuto,
								sorgente,
								titolo: candidato.titolo,
								cartellaId: candidato.cartellaId ?? null,
								tag: candidato.tag,
								autore: chi,
								autoreTipo: "dipendente",
								taskId: task.id,
								taskTitolo: task.titolo ?? null,
								taskCreato: task.creato,
								origine,
								impronta: sorgente ? null : impronta,
								quando: candidato.quando,
								// La cartella del manifesto può sparire mentre si importa.
								ripiego: true
							});
					voci.set(origine, {
						origine,
						impronta: sorgente ? row.impronta : impronta,
						documentoId: row.id
					});
					importati++;
				} catch (error) {
					avvisi.push(`Non archiviato ${nome}: ${error.message}`);
					falliti++;
				}
			}
			if (parziale || falliti === 0) {
				const documentiImportati = [...voci.values()];
				await db(orgId, "db-tasks.update", { id: task.id, documentiImportati });
				task.documentiImportati = documentiImportati;
			}
		} finally {
			if (importati > 0) await changed(orgId);
		}
		return { importati, voci };
	}

	/**
	 * A consegna riuscita: nell'archivio i .md confermati (non per lo
	 * sviluppatore, i suoi sono riassunto e pacchetto), origine
	 * `consegna/<file>`, e i file di deliverables/documenti/, origine
	 * `documenti/<file>`, con titolo, tag e cartella da documenti.json. Un file
	 * che non si prende (link, cartella, oltre 25 MB o, per un video, 500 MB,
	 * nome non valido) si salta
	 * con un avviso; mai un errore per un file solo.
	 * Restituisce { importati, avvisi, perFile }: `perFile` è il nome di ogni
	 * file di documenti/ → il suo documento (creato, cambiato, o già importato
	 * con la stessa impronta e ancora nell'archivio), per le pubblicazioni.
	 */
	async function importDelivery(orgId, task, { agente, developer = false } = {}) {
		const deliverables = deliverablesOf(orgId, task);
		const avvisi = [];
		const candidati = [];
		const prendi = (nome, file, voce) => {
			const letto = readDelivered(file);
			if (!letto.contenuto && !letto.sorgente)
				return avvisi.push(`Non archiviato ${nome}: ${letto.motivo}`);
			const nomeFile = cleanFileName(nome);
			if (!nomeFile) return avvisi.push(`Non archiviato ${nome}: nome di file non valido`);
			return candidati.push({
				nome,
				nomeFile,
				contenuto: letto.contenuto,
				sorgente: letto.sorgente,
				...voce
			});
		};
		if (!developer)
			for (const doc of task.documenti ?? [])
				if (doc?.scelto && DOCUMENT_FILE.test(doc.file))
					prendi(doc.file, path.join(deliverables, doc.file), {
						origine: `consegna/${doc.file}`,
						titolo: doc.titolo
					});
		const manifest = readManifest(deliverables, avvisi);
		for (const nome of stagingNames(deliverables, avvisi)) {
			const voce = manifest.get(nome);
			manifest.delete(nome);
			const titolo = typeof voce?.titolo === "string" ? voce.titolo : "";
			prendi(nome, path.join(deliverables, STAGING_DIR, nome), {
				origine: `${STAGING_DIR}/${nome}`,
				titolo: titoloDi(titolo) || nome,
				tag: voce?.tag,
				cartellaId:
					typeof voce?.cartella === "string"
						? await folderByPath(orgId, voce.cartella)
						: null
			});
		}
		for (const nome of manifest.keys())
			avvisi.push(
				`${MANIFEST_FILE} elenca ${oneLine(nome).slice(0, FILE_MAX)}, che non c'è in ${STAGING_DIR}/`
			);
		const prima = await importedOf(orgId, task);
		const { importati, voci } = await archive(orgId, task, candidati, {
			chi: agente,
			prima,
			avvisi
		});
		const perFile = new Map();
		for (const { nome, origine } of candidati) {
			if (!origine.startsWith(`${STAGING_DIR}/`)) continue;
			// Quello saltato perché uguale c'è ancora solo se una persona non l'ha eliminato.
			const doc = await importedDoc(orgId, task, voci.get(origine));
			if (doc) perFile.set(nome, doc.id);
		}
		return { importati, avvisi, perFile };
	}

	/**
	 * I documenti di un task consegnato prima dell'archivio: ogni .md di
	 * deliverables/ (non riassunto.md dello sviluppatore) con il titolo proposto,
	 * la data del file e il task come autore. I file restano dove sono. Il task
	 * si segna anche senza documenti, così la migrazione non lo riguarda più; un
	 * file saltato apposta (un link, oltre 25 MB) ha un avviso e il task si segna
	 * lo stesso. Un file che non si legge o non si scrive ha un avviso e il task
	 * resta da segnare: il prossimo avvio riprova.
	 * Restituisce { importati, avvisi }.
	 */
	async function importLegacy(orgId, task) {
		const deliverables = deliverablesOf(orgId, task);
		const titoli = new Map((task.documenti ?? []).map(doc => [doc?.file, doc?.titolo]));
		const nomi = fs.lstatSync(deliverables, { throwIfNoEntry: false })?.isDirectory()
			? fs
					.readdirSync(deliverables)
					.filter(nome => DOCUMENT_FILE.test(nome) && nome !== SUMMARY_FILE)
					.sort()
			: [];
		const avvisi = [];
		const candidati = [];
		let falliti = 0;
		for (const nome of nomi) {
			const letto = readDelivered(path.join(deliverables, nome));
			if (!letto.contenuto) {
				avvisi.push(`Non archiviato ${nome}: ${letto.motivo}`);
				if (letto.transitorio) falliti++;
				continue;
			}
			candidati.push({
				nome,
				nomeFile: nome,
				contenuto: letto.contenuto,
				quando: letto.quando,
				origine: `consegna/${nome}`,
				titolo: titoloDi(titoli.get(nome)) || nome
			});
		}
		// Un task da segnare viene da prima dell'archivio (lib/repo crea i nuovi
		// con la lista vuota): suoi documenti nell'archivio li ha creati solo una
		// migrazione interrotta, e valgono come importati, così non si duplicano.
		const prima = (
			await db(orgId, "db-documenti.find", {
				query: { orgId, taskId: task.id },
				sort: ["id"]
			})
		)
			.map(doc => ({ origine: doc.origine, impronta: doc.impronta, documentoId: doc.id }))
			.filter(voceValida);
		const { importati } = await archive(orgId, task, candidati, {
			chi: task.agente,
			prima,
			avvisi,
			parziale: false,
			falliti
		});
		return { importati, avvisi };
	}

	// ── Indice ──

	/** Riscrive documenti/indice.md: l'albero delle cartelle e una riga per documento. */
	function writeIndex(orgId) {
		const key = baseDir(orgId);
		const run = (indexQueues.get(key) ?? Promise.resolve()).then(async () => {
			const [folders, documenti] = await Promise.all([
				allFolders(orgId),
				db(orgId, "db-documenti.find", { query: { orgId }, sort: ["creato", "id"] })
			]);
			fs.mkdirSync(baseDir(orgId), { recursive: true });
			writeAtomic(path.join(baseDir(orgId), INDICE_FILE), indexText(folders, documenti));
		});
		const queued = run.catch(() => {});
		indexQueues.set(key, queued);
		// La coda si svuota quando nessuno vi si è accodato dopo.
		queued.then(() => indexQueues.get(key) === queued && indexQueues.delete(key));
		return run;
	}

	return {
		list,
		get,
		filePath,
		create,
		update,
		writeText,
		replaceFile,
		remove,
		createFolder,
		updateFolder,
		removeFolder,
		folderPaths,
		folderByPath,
		writeIndex,
		changed,
		importDelivery,
		importLegacy
	};
}

module.exports = {
	MAX_BYTES,
	MAX_VIDEO_BYTES,
	VIDEO_FORMATS,
	maxBytesOf,
	nuovoCaricamento,
	eUnCaricamento,
	TEXT_MAX,
	TEXT_FORMATS,
	TAG_MAX,
	TAG_LEN,
	TITOLO_MAX,
	CARTELLA_NOME_MAX,
	PROFONDITA_MAX,
	INDICE_FILE,
	STAGING_DIR,
	MANIFEST_FILE,
	cleanFileName,
	cleanTags,
	formatOf,
	documentoDelTask,
	ensureIndex,
	createArchivio
};
