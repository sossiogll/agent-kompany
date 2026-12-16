"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { orgMeta } = require("./db");
const { VIDEO_FORMATS, taskDir } = require("./store");
const {
	ETICHETTA_CANALE,
	GIA_PUBBLICATA,
	GRAFICHE_MAX,
	VOCI_MAX,
	checkGrafiche,
	checkUscita
} = require("./pubblicazioni");

// Le pubblicazioni che arrivano dalle consegne: le uscite di
// pubblicazioni.json (chi scrive i post, Alessia) e le grafiche di
// grafiche.json (chi le fa, Maria), tutti e due in tasks/<id>/deliverables/.
// Si importano a consegna riuscita, dopo i documenti dell'archivio
// (lib/archivio, importDelivery), con il suo perFile: il nome di ogni file di
// deliverables/documenti/ → il suo documento. Una voce sbagliata si salta con
// un avviso, mai un errore per la consegna. Il task si segna in
// pubblicazioniImportate, così un nuovo giro non duplica niente.

const PUBBLICAZIONI_FILE = "pubblicazioni.json";
const GRAFICHE_FILE = "grafiche.json";

// Più di quanto servono 50 uscite piene; oltre il file non si legge.
const FILE_MAX = 4 * 1024 * 1024;
// I file di una consegna che sono immagini o video: quelli che non vanno in
// grafiche.json finiscono nella cartella della campagna, come «non usata».
const FORMATI_IMMAGINE = ["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "svg"];
// I video: la stessa lista dell'archivio (lib/store), che li accetta fino a 500 MB.
const FORMATI_VIDEO = VIDEO_FORMATS;
const TAG_NON_USATA = "non-usata";
// Le voci di un grafiche.json: tutti i posti di 50 uscite piene.
const AGGANCI_MAX = VOCI_MAX * GRAFICHE_MAX;
const TAG_LEN = 40;
const NOME_MAX = 120;

const SENZA_SEGNI = /\p{M}/gu;

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

function pieno(value) {
	return value !== null && value !== undefined;
}

function toId(value) {
	if (typeof value === "string" && !value.trim()) return null;
	if (typeof value !== "number" && typeof value !== "string") return null;
	const id = Number(value);
	return Number.isSafeInteger(id) ? id : null;
}

function improntaDi(testo) {
	return createHash("sha256").update(testo).digest("hex");
}

function messaggio(error) {
	return error?.message ?? String(error);
}

function oggetto(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Il nome di una campagna come tag: «QR volantini» → «qr-volantini». */
function slugDi(nome) {
	return String(nome)
		.normalize("NFD")
		.replace(SENZA_SEGNI, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+/, "")
		.slice(0, TAG_LEN)
		.replace(/-+$/, "");
}

/**
 * Gli id delle uscite che `testo` (la descrizione di un task) collega con il
 * link della scheda, /o/<orgId>/pubblicazioni/<id>: solo quelli di `orgId`.
 */
function idCollegati(orgId, testo) {
	const org = String(orgId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const link = new RegExp(`/o/${org}/pubblicazioni/(\\d+)(?![\\w-])`, "g");
	const ids = new Set();
	for (const match of String(testo ?? "").matchAll(link)) {
		const id = toId(match[1]);
		if (id !== null) ids.add(id);
	}
	return ids;
}

// Senza maiuscole né accenti, con gli spazi ridotti: per cercare un nome in un testo.
function piano(testo) {
	return String(testo ?? "")
		.normalize("NFD")
		.replace(SENZA_SEGNI, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Se titolo o descrizione del task nominano `nome`: il nome intero, senza
 * badare a maiuscole e accenti («QR» non sta dentro «QRevely»).
 */
function nomina(task, nome) {
	const cercato = piano(nome);
	if (!cercato) return false;
	const testo = ` ${piano(`${task?.titolo ?? ""}\n${task?.richiesta ?? ""}`)} `;
	const esatto = cercato.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`[^\\p{L}\\p{N}]${esatto}[^\\p{L}\\p{N}]`, "u").test(testo);
}

/**
 * Le uscite non pubblicate delle campagne di un task, per il prompt di chi
 * scrive i post (lib/prompts, usciteBlock): delle campagne delle uscite che la
 * descrizione collega con il link della scheda e di quelle che titolo o
 * descrizione nominano (il nome intero, senza badare a maiuscole e accenti).
 * `lista` è quella di pubblicazioni.list ({ campagne, uscite }); ogni uscita
 * esce con `campagna` (la riga della campagna), come get.
 */
function usciteCollegate(orgId, task, { campagne = [], uscite = [] } = {}) {
	const linkate = idCollegati(orgId, task?.richiesta);
	const ids = new Set(uscite.filter(u => linkate.has(u.id)).map(u => u.campagnaId));
	for (const c of campagne) if (nomina(task, c.nome)) ids.add(c.id);
	const perId = new Map(campagne.map(c => [c.id, c]));
	return uscite
		.filter(u => ids.has(u.campagnaId) && !pieno(u.pubblicato))
		.map(u => ({ ...u, campagna: perId.get(u.campagnaId) ?? null }));
}

/**
 * Un elenco JSON lasciato da un dipendente: si apre senza seguire i link (e
 * senza bloccarsi su una FIFO), solo se è un file vero, al più FILE_MAX byte.
 * { assente: true } se non c'è, { errore } se non si prende, { valore }.
 */
function leggiElenco(file) {
	let fd;
	try {
		fd = fs.openSync(
			file,
			fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
		);
	} catch (error) {
		if (error.code === "ENOENT") return { assente: true };
		return { errore: "non è un file vero" };
	}
	let testo;
	try {
		const stat = fs.fstatSync(fd);
		// Un link fisico è lo stesso file di un altro percorso.
		if (!stat.isFile() || stat.nlink > 1) return { errore: "non è un file vero" };
		const buffer = Buffer.alloc(FILE_MAX + 1);
		let length = 0;
		let n;
		while (
			length < buffer.length &&
			(n = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0
		)
			length += n;
		if (length > FILE_MAX) return { errore: "è troppo grande" };
		testo = buffer.toString("utf8", 0, length);
	} catch (error) {
		return { errore: `non si legge (${error.code ?? error.message})` };
	} finally {
		fs.closeSync(fd);
	}
	let valore;
	try {
		valore = JSON.parse(testo);
	} catch {
		return { errore: "non è un JSON leggibile" };
	}
	if (!Array.isArray(valore)) return { errore: "non è un elenco" };
	return { valore };
}

// Le voci di pubblicazioniImportate: { voce, uscitaId, impronta } per le
// uscite di pubblicazioni.json, { uscita, posizione, impronta } per gli
// agganci di grafiche.json.
const isVoceUscita = e => Number.isSafeInteger(e?.voce) && Number.isSafeInteger(e?.uscitaId);
const isAggancio = e =>
	Number.isSafeInteger(e?.uscita) &&
	Number.isSafeInteger(e?.posizione) &&
	typeof e?.impronta === "string";
const chiaveAggancio = e => `${e.uscita}:${e.posizione}:${e.impronta}`;

/**
 * `pubblicazioni` è quello di lib/pubblicazioni (createPubblicazioni):
 * le uscite e le grafiche passano solo dai suoi metodi, uno dopo l'altro (sono
 * in fila per organizzazione: qui non se ne chiama uno dentro un altro).
 * `archivio` è quello di lib/archivio.
 */
function createImportPubblicazioni({ aiRoot, call, archivio, pubblicazioni }) {
	const db = (orgId, action, params) => call(action, params, orgMeta(orgId));

	function fileDelTask(orgId, task, nome) {
		return path.join(taskDir(aiRoot, orgId, task.id), "deliverables", nome);
	}

	// pubblicazioniImportate dalla riga: il task del flusso non lo porta (lib/repo).
	async function importate(orgId, task) {
		const [row] = await db(orgId, "db-tasks.find", { query: { id: task.id, orgId } });
		return Array.isArray(row?.pubblicazioniImportate) ? row.pubblicazioniImportate : [];
	}

	function segna(orgId, task, pubblicazioniImportate) {
		return db(orgId, "db-tasks.update", { id: task.id, pubblicazioniImportate });
	}

	// Gli id delle uscite che la descrizione del task collega con il link della
	// scheda, /o/<orgId>/pubblicazioni/<id>.
	const collegate = (orgId, task) => idCollegati(orgId, task.richiesta);

	/**
	 * Le uscite non pubblicate del task: quelle create da un task che aspetta
	 * (attesa di tipo task) e quelle che la sua descrizione collega. Come get di
	 * lib/pubblicazioni, per id.
	 */
	async function usciteDelTask(orgId, task) {
		const attesi = [
			...new Set(
				(task.attese ?? [])
					.filter(a => a?.tipo === "task" && typeof a.taskId === "string" && a.taskId)
					.map(a => a.taskId)
			)
		];
		const linkate = [...collegate(orgId, task)];
		const [daTask, daLink] = await Promise.all([
			attesi.length
				? db(orgId, "db-uscite.find", { query: { orgId, taskId: { $in: attesi } } })
				: [],
			linkate.length
				? db(orgId, "db-uscite.find", { query: { orgId, id: { $in: linkate } } })
				: []
		]);
		const righe = new Map([...daTask, ...daLink].map(u => [u.id, u]));
		const ids = [...righe.values()]
			.filter(u => !pieno(u.pubblicato))
			.map(u => u.id)
			.sort((a, b) => a - b);
		const uscite = [];
		for (const id of ids) {
			try {
				uscite.push(await pubblicazioni.get(orgId, id));
			} catch (error) {
				// Eliminata mentre si leggeva.
				if (error.status !== 404) throw error;
			}
		}
		return uscite;
	}

	// ── pubblicazioni.json ──

	// Il rimando { uscita: N, posizione: P } di una grafica della voce `n`:
	// l'id della grafica P dell'uscita della voce N, solo se N viene prima nel
	// file ed è entrata. null se no.
	function rimando(value, n, fatte) {
		if (!oggetto(value)) return null;
		const voce = toId(value.uscita);
		const posizione = toId(value.posizione);
		if (voce === null || posizione === null || voce < 1 || voce >= n) return null;
		return fatte.get(voce)?.grafiche.find(g => g.posizione === posizione)?.id ?? null;
	}

	// Le grafiche di una voce, in ordine, sopra quelle che l'uscita ha già
	// (`esistenti`, dalla vista: un documento eliminato vi è già vuoto): alla
	// stessa posizione si tengono id, documento e i campi non scritti. `file` è
	// un documento della consegna (perFile), `stessaDi` una grafica di una voce
	// prima. Un riferimento che non va lascia il posto vuoto, con un avviso.
	// `daFile`: posizione → documento, i posti riempiti con `file`.
	function graficheDellaVoce(lista, n, { esistenti, fatte, perFile, avvisi }) {
		const daFile = new Map();
		if (!Array.isArray(lista))
			return { valore: [], errori: ["Grafiche non valide: un elenco"], daFile };
		const grafiche = lista.map((voce, i) => {
			const g = oggetto(voce) ? voce : {};
			const posizione = i + 1;
			const prima = esistenti.find(e => e.posizione === posizione);
			const grafica = prima
				? {
						id: prima.id,
						tipo: prima.tipo,
						descrizione: prima.descrizione,
						alt: prima.alt,
						documentoId: prima.documentoId,
						stessaDi: prima.stessaDi
					}
				: { documentoId: null, stessaDi: null };
			for (const campo of ["tipo", "descrizione", "alt"])
				if (g[campo] !== undefined) grafica[campo] = g[campo];
			const dove = `voce ${n}, grafica ${posizione}`;
			if (pieno(g.stessaDi)) {
				grafica.documentoId = null;
				grafica.stessaDi = rimando(g.stessaDi, n, fatte);
				if (grafica.stessaDi === null)
					avvisi.push(
						`${dove}: stessaDi vale solo verso una grafica di un'uscita precedente del file, il posto resta vuoto`
					);
			} else if (pieno(g.file)) {
				grafica.stessaDi = null;
				grafica.documentoId =
					typeof g.file === "string" && perFile.has(g.file) ? perFile.get(g.file) : null;
				if (grafica.documentoId === null)
					avvisi.push(
						`${dove}: ${oneLine(g.file).slice(0, NOME_MAX)} non è fra i documenti della consegna, il posto resta vuoto`
					);
				else daFile.set(posizione, grafica.documentoId);
			}
			return grafica;
		});
		return { ...checkGrafiche(grafiche), daFile };
	}

	// I documenti della consegna che la voce ha messo nei posti (`daFile`)
	// prendono titolo, cartella e tag dell'uscita, come quelli di grafiche.json.
	// Fuori dalla fila delle pubblicazioni: l'uscita è già salvata.
	async function descriviDaFile(orgId, uscita, daFile, agente, avvisi) {
		for (const [posizione, documentoId] of daFile) {
			const posto = uscita.grafiche.find(g => g.posizione === posizione);
			if (posto?.documentoId !== documentoId) continue;
			try {
				await descrivi(orgId, uscita, posizione, documentoId, agente, avvisi);
			} catch (error) {
				avvisi.push(
					`uscita ${uscita.id}, grafica ${posizione} agganciata, ma titolo e cartella del documento non si sono aggiornati: ${messaggio(error)}`
				);
			}
		}
	}

	// I campi dell'uscita scritti nella voce: tutti tranne id, campagna e grafiche.
	function campiDellaVoce(voce) {
		return Object.fromEntries(
			Object.entries(voce).filter(([nome]) => !["id", "campagna", "grafiche"].includes(nome))
		);
	}

	function campagnaDellaVoce(value) {
		if (typeof value === "string") return { nome: value };
		if (oggetto(value)) return { nome: value.nome, link: value.link };
		return null;
	}

	// La campagna della voce, per nome; se non ha un link e la voce lo porta, lo prende.
	async function campagnaPer(orgId, richiesta, chi) {
		const campagna = await pubblicazioni.campagnaPerNome(orgId, richiesta, chi);
		if (!pieno(campagna.link) && richiesta.link)
			return pubblicazioni.renameCampagna(orgId, campagna.id, { link: richiesta.link });
		return campagna;
	}

	// L'uscita per id, o null se non c'è.
	async function uscitaO404(orgId, id) {
		try {
			return await pubblicazioni.get(orgId, id);
		} catch (error) {
			if (error.status === 404) return null;
			throw error;
		}
	}

	/**
	 * Una voce di pubblicazioni.json, la numero `n`: un'uscita nuova o, con `id`
	 * (o per la stessa voce già importata da questo task), quella da
	 * aggiornare. Lancia con il motivo per scartarla. Restituisce l'esito:
	 * "creata", "aggiornata" o null (niente da fare), e l'uscita. Gli avvisi
	 * sui posti lasciati vuoti valgono solo per una voce entrata. Un'uscita
	 * pubblicata non si aggiorna; una modificata da una persona solo se il task
	 * la nomina: la descrizione la collega con il link della scheda, o titolo o
	 * descrizione nominano la sua campagna (come usciteCollegate). Le due
	 * condizioni si guardano anche dentro la fila di updateUscita, perché una
	 * persona può cambiarla mentre la consegna si importa.
	 */
	async function importaVoce(orgId, task, voce, n, ctx) {
		const { chi, perFile, prima, fatte } = ctx;
		const posti = [];
		if (!oggetto(voce)) throw new Error("non è un'uscita");
		const impronta = improntaDi(JSON.stringify(voce));
		const scritto = pieno(voce.id) ? toId(voce.id) : null;
		if (pieno(voce.id) && scritto === null) throw new Error("id non valido");
		const giaFatta = prima.get(n);
		let id = scritto;
		if (giaFatta && (id === null || id === giaFatta.uscitaId)) {
			const uscita = await uscitaO404(orgId, giaFatta.uscitaId);
			// Eliminata da una persona: non torna.
			if (!uscita) return { esito: null, uscita: null };
			// La stessa voce di prima: niente da cambiare.
			if (giaFatta.impronta === impronta) return { esito: null, uscita };
			id = uscita.id;
		}

		if (id !== null) {
			const uscita = await uscitaO404(orgId, id);
			if (!uscita) throw new Error(`l'uscita ${id} non c'è`);
			const giaPubblicata = `uscita ${uscita.id} già pubblicata: non aggiornata`;
			const nonNominata = `voce ${n}: uscita ${uscita.id} modificata da una persona e non nominata dal task: non aggiornata`;
			if (pieno(uscita.pubblicato)) {
				ctx.avvisi.push(giaPubblicata);
				return { esito: null, uscita: null };
			}
			const nominata =
				collegate(orgId, task).has(uscita.id) || nomina(task, uscita.campagna?.nome);
			if (uscita.modificatoDaPersona && !nominata) {
				ctx.avvisi.push(nonNominata);
				return { esito: null, uscita: null };
			}
			const { valore, errori } = checkUscita(campiDellaVoce(voce), { parziale: true });
			const modifiche = { ...valore };
			let daFile = new Map();
			if (voce.grafiche !== undefined) {
				const grafiche = graficheDellaVoce(voce.grafiche, n, {
					esistenti: uscita.grafiche,
					fatte,
					perFile,
					avvisi: posti
				});
				errori.push(...grafiche.errori);
				modifiche.grafiche = grafiche.valore;
				daFile = grafiche.daFile;
			}
			if (errori.length) throw new Error(errori.join("; "));
			if (pieno(voce.campagna)) {
				const richiesta = campagnaDellaVoce(voce.campagna);
				if (!richiesta) throw new Error("campagna non valida");
				modifiche.campagnaId = (await campagnaPer(orgId, richiesta, chi)).id;
			}
			let dopo;
			try {
				dopo = await pubblicazioni.updateUscita(orgId, uscita.id, modifiche, chi, {
					soloNonPubblicata: true,
					soloNonModificata: !nominata
				});
			} catch (error) {
				// Pubblicata o modificata da una persona dopo la lettura di sopra.
				if (error.status !== 409) throw error;
				ctx.avvisi.push(error.message === GIA_PUBBLICATA ? giaPubblicata : nonNominata);
				return { esito: null, uscita: null };
			}
			ctx.avvisi.push(...posti);
			await descriviDaFile(orgId, dopo, daFile, chi.nome, ctx.avvisi);
			if (dopo.modificatoDaPersona)
				ctx.avvisi.push(
					`uscita ${uscita.id} modificata da una persona: aggiornata perché il task la nomina`
				);
			return { esito: "aggiornata", uscita: dopo, impronta };
		}

		const { valore, errori } = checkUscita(campiDellaVoce(voce));
		const grafiche = graficheDellaVoce(voce.grafiche ?? [], n, {
			esistenti: [],
			fatte,
			perFile,
			avvisi: posti
		});
		errori.push(...grafiche.errori);
		if (errori.length) throw new Error(errori.join("; "));
		if (!pieno(voce.campagna)) throw new Error("manca la campagna");
		const richiesta = campagnaDellaVoce(voce.campagna);
		if (!richiesta) throw new Error("campagna non valida");
		const campagna = await campagnaPer(orgId, richiesta, chi);
		const uscita = await pubblicazioni.createUscita(
			orgId,
			{ ...valore, campagnaId: campagna.id, taskId: task.id, grafiche: grafiche.valore },
			chi
		);
		ctx.avvisi.push(...posti);
		await descriviDaFile(orgId, uscita, grafiche.daFile, chi.nome, ctx.avvisi);
		return { esito: "creata", uscita, impronta };
	}

	/**
	 * Le uscite di pubblicazioni.json del task, scritte da `agente`: ogni voce
	 * da sola, al più VOCI_MAX. File mancante: niente; rotto: un avviso.
	 * Restituisce { create, aggiornate, avvisi }.
	 */
	async function importUscite(orgId, task, { agente, perFile = new Map() } = {}) {
		const esito = { create: 0, aggiornate: 0, avvisi: [] };
		const letto = leggiElenco(fileDelTask(orgId, task, PUBBLICAZIONI_FILE));
		if (letto.assente) return esito;
		if (letto.errore) {
			esito.avvisi.push(
				`${PUBBLICAZIONI_FILE} non valido (${letto.errore}): nessuna uscita importata`
			);
			return esito;
		}
		let voci = letto.valore;
		if (voci.length > VOCI_MAX) {
			esito.avvisi.push(
				`${PUBBLICAZIONI_FILE} ha ${voci.length} voci: entrano solo le prime ${VOCI_MAX}`
			);
			voci = voci.slice(0, VOCI_MAX);
		}
		const chi = { nome: String(agente ?? ""), tipo: "dipendente" };
		const tutte = await importate(orgId, task);
		const prima = new Map(tutte.filter(isVoceUscita).map(e => [e.voce, e]));
		const fatte = new Map();
		const ctx = { chi, perFile, prima, fatte, avvisi: esito.avvisi };
		for (const [i, voce] of voci.entries()) {
			const n = i + 1;
			let fatto;
			let uscita;
			let impronta;
			try {
				({ esito: fatto, uscita, impronta } = await importaVoce(orgId, task, voce, n, ctx));
			} catch (error) {
				esito.avvisi.push(`voce ${n} scartata: ${messaggio(error)}`);
				continue;
			}
			if (uscita) fatte.set(n, uscita);
			if (!fatto) continue;
			if (fatto === "creata") esito.create++;
			else esito.aggiornate++;
			prima.set(n, { voce: n, uscitaId: uscita.id, impronta });
			// Subito, voce per voce: un giro che si ferma a metà non rifà, con
			// Riprova, quelle già entrate.
			await segna(orgId, task, [
				...tutte.filter(e => !isVoceUscita(e)),
				...[...prima.values()].sort((a, b) => a.voce - b.voce)
			]);
		}
		return esito;
	}

	// ── grafiche.json ──

	// Le impronte dei documenti, per id: quello che è stato agganciato.
	async function impronte(orgId, ids) {
		if (!ids.length) return new Map();
		const righe = await db(orgId, "db-documenti.find", {
			query: { orgId, id: { $in: ids } }
		});
		return new Map(righe.map(d => [d.id, d]));
	}

	// Il documento agganciato prende titolo, cartella e tag dell'uscita.
	async function descrivi(orgId, uscita, posizione, documentoId, agente, avvisi) {
		const { campagna } = uscita;
		const posto = uscita.grafiche.find(g => g.posizione === posizione);
		const cosa = uscita.grafiche.length > 1 ? `slide ${posizione}` : posto.tipo;
		const etichetta = ETICHETTA_CANALE[uscita.canale] ?? uscita.canale;
		const modifiche = {
			titolo: `${campagna.nome} · ${etichetta} ${uscita.account} · ${cosa}`,
			tag: [slugDi(campagna.nome), uscita.canale]
		};
		try {
			await archivio.update(
				orgId,
				documentoId,
				{ ...modifiche, cartellaId: campagna.cartellaId },
				agente
			);
		} catch (error) {
			// La cartella della campagna non c'è più: titolo e tag sì.
			if (error.status !== 404) throw error;
			await archivio.update(orgId, documentoId, modifiche, agente);
			avvisi.push(
				`la cartella della campagna ${campagna.nome} non c'è: ${modifiche.titolo} resta dov'è`
			);
		}
	}

	/**
	 * Le immagini e i video della consegna che grafiche.json non nomina (le
	 * prove, le varianti scartate) e che documenti.json non ha messo in una
	 * cartella vanno nella cartella della campagna, come «<campagna> · non
	 * usata · N». Non quelli che una grafica usa già.
	 */
	async function nonUsate(orgId, campagna, { perFile, nominati, agente, avvisi }) {
		const ids = [...perFile].filter(([nome]) => !nominati.has(nome)).map(([, id]) => id);
		if (!ids.length || !pieno(campagna?.cartellaId)) return;
		const [documenti, usati] = await Promise.all([
			impronte(orgId, ids),
			db(orgId, "db-grafiche.find", {
				query: { orgId, documentoId: { $in: ids } },
				fields: ["documentoId"]
			})
		]);
		const occupati = new Set(usati.map(g => g.documentoId));
		const media = [...FORMATI_IMMAGINE, ...FORMATI_VIDEO];
		const candidati = ids
			.map(id => documenti.get(id))
			.filter(
				d => d && media.includes(d.formato) && !pieno(d.cartellaId) && !occupati.has(d.id)
			);
		if (!candidati.length) return;
		// Il numero continua quelli già nella cartella.
		const prefisso = `${campagna.nome} · non usata · `;
		const gia = await db(orgId, "db-documenti.find", {
			query: { orgId, cartellaId: campagna.cartellaId },
			fields: ["titolo"]
		});
		let numero = gia.filter(d => String(d.titolo).startsWith(prefisso)).length;
		for (const doc of candidati) {
			numero++;
			try {
				await archivio.update(
					orgId,
					doc.id,
					{
						titolo: `${prefisso}${numero}`,
						cartellaId: campagna.cartellaId,
						tag: [TAG_NON_USATA]
					},
					agente
				);
			} catch (error) {
				avvisi.push(`${doc.file} non spostato nella campagna: ${messaggio(error)}`);
			}
		}
	}

	// La campagna della prima uscita che c'è fra `ids` (in ordine), o null.
	async function campagnaDellaPrima(orgId, ids) {
		if (!ids.length) return null;
		const righe = await db(orgId, "db-uscite.find", {
			query: { orgId, id: { $in: ids } },
			fields: ["id"]
		});
		const ci = new Set(righe.map(u => u.id));
		const id = ids.find(x => ci.has(x));
		return id === undefined ? null : ((await uscitaO404(orgId, id))?.campagna ?? null);
	}

	/**
	 * Le grafiche di grafiche.json del task, fatte da `agente`:
	 * [{ uscita, posizione, file }], `file` un documento della consegna
	 * (perFile). Solo verso le uscite del task (usciteDelTask), non pubblicate
	 * (anche dentro la fila di setGrafiche). Un posto vuoto o riempito da un
	 * dipendente si riempie; uno riempito da una persona solo se la descrizione
	 * collega l'uscita. Lo stesso aggancio non si ripete. Un file che non si
	 * aggancia segue la regola delle immagini non usate (nonUsate): nella
	 * campagna della consegna o, senza uscite del task, in quella della prima
	 * uscita nominata che c'è. Restituisce { agganciate, avvisi }.
	 */
	async function importGrafiche(orgId, task, { agente, perFile = new Map() } = {}) {
		const esito = { agganciate: 0, avvisi: [] };
		const { avvisi } = esito;
		const letto = leggiElenco(fileDelTask(orgId, task, GRAFICHE_FILE));
		if (letto.errore)
			avvisi.push(
				`${GRAFICHE_FILE} non valido (${letto.errore}): nessuna grafica agganciata`
			);
		let voci = letto.valore ?? [];
		if (voci.length > AGGANCI_MAX) {
			avvisi.push(
				`${GRAFICHE_FILE} ha ${voci.length} grafiche: entrano solo le prime ${AGGANCI_MAX}`
			);
			voci = voci.slice(0, AGGANCI_MAX);
		}
		const chi = { nome: String(agente ?? ""), tipo: "dipendente" };
		const delTask = await usciteDelTask(orgId, task);
		const perId = new Map(delTask.map(u => [u.id, u]));
		const linkate = collegate(orgId, task);
		const tutte = await importate(orgId, task);
		const fatti = new Set(tutte.filter(isAggancio).map(chiaveAggancio));
		const nuovi = [];
		// I file agganciati, o già al loro posto: gli altri sono «non usata».
		const nominati = new Set();
		// Le uscite nominate che non sono del task, in ordine.
		const fuori = [];
		const documenti = await impronte(orgId, [...new Set(perFile.values())]);
		let primaUscita = null;

		for (const [i, voce] of voci.entries()) {
			const dove = `grafica ${i + 1} di ${GRAFICHE_FILE}`;
			const g = oggetto(voce) ? voce : {};
			const uscitaId = toId(g.uscita);
			const posizione = toId(g.posizione);
			if (uscitaId === null || posizione === null || typeof g.file !== "string") {
				avvisi.push(`${dove} scartata: servono uscita, posizione e file`);
				continue;
			}
			const uscita = perId.get(uscitaId);
			if (!uscita) {
				avvisi.push(
					`${dove}: l'uscita ${uscitaId} non è fra quelle del task, non agganciata`
				);
				if (!fuori.includes(uscitaId)) fuori.push(uscitaId);
				continue;
			}
			const posto = uscita.grafiche.find(x => x.posizione === posizione);
			if (!posto) {
				avvisi.push(`${dove}: l'uscita ${uscitaId} non ha la grafica ${posizione}`);
				continue;
			}
			const documento = documenti.get(perFile.get(g.file));
			if (!documento) {
				avvisi.push(
					`${dove}: ${oneLine(g.file).slice(0, NOME_MAX)} non è fra i documenti della consegna`
				);
				continue;
			}
			const aggancio = { uscita: uscitaId, posizione, impronta: documento.impronta ?? "" };
			if (fatti.has(chiaveAggancio(aggancio)) || posto.documentoId === documento.id) {
				nominati.add(g.file);
				primaUscita ??= uscita;
				continue;
			}
			if (
				pieno(posto.documentoId) &&
				posto.agganciataTipo === "persona" &&
				!linkate.has(uscitaId)
			) {
				avvisi.push(
					`uscita ${uscitaId}, grafica ${posizione}: l'ha messa una persona e il task non collega l'uscita, non sostituita`
				);
				continue;
			}
			// Le altre grafiche come sono: `documentoId` della vista, così un
			// documento eliminato non si rimanda.
			const lista = uscita.grafiche.map(x => ({
				id: x.id,
				tipo: x.tipo,
				descrizione: x.descrizione,
				alt: x.alt,
				documentoId: x.id === posto.id ? documento.id : x.documentoId,
				stessaDi: x.id === posto.id ? null : x.stessaDi
			}));
			let dopo;
			try {
				dopo = await pubblicazioni.setGrafiche(orgId, uscitaId, lista, chi, {
					soloNonPubblicata: true
				});
			} catch (error) {
				avvisi.push(
					error.status === 409 && error.message === GIA_PUBBLICATA
						? `uscita ${uscitaId} già pubblicata: grafica ${posizione} non agganciata`
						: `uscita ${uscitaId}, grafica ${posizione} non agganciata: ${messaggio(error)}`
				);
				continue;
			}
			perId.set(uscitaId, dopo);
			fatti.add(chiaveAggancio(aggancio));
			nuovi.push(aggancio);
			nominati.add(g.file);
			esito.agganciate++;
			primaUscita ??= dopo;
			try {
				await descrivi(orgId, dopo, posizione, documento.id, agente, avvisi);
			} catch (error) {
				avvisi.push(
					`uscita ${uscitaId}, grafica ${posizione} agganciata, ma titolo e cartella del documento non si sono aggiornati: ${messaggio(error)}`
				);
			}
		}
		if (nuovi.length) await segna(orgId, task, [...tutte, ...nuovi]);
		const campagna =
			(primaUscita ?? delTask[0])?.campagna ?? (await campagnaDellaPrima(orgId, fuori));
		if (campagna) await nonUsate(orgId, campagna, { perFile, nominati, agente, avvisi });
		return esito;
	}

	return { usciteDelTask, importUscite, importGrafiche };
}

module.exports = {
	PUBBLICAZIONI_FILE,
	GRAFICHE_FILE,
	FORMATI_IMMAGINE,
	FORMATI_VIDEO,
	slugDi,
	idCollegati,
	usciteCollegate,
	createImportPubblicazioni
};
