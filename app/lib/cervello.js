"use strict";

const { orgMeta } = require("./db");
const lettura = require("./cervello-lettura");
const { CERVELLO_FILE, CERVELLO_NOTE_MAX } = require("./prompts");
const { ARGOMENTO_MAX, TESTO_MAX, TITOLO_MAX } = require("./cervello-limiti");

const { collegamenti } = lettura;

// I limiti del cervello (le note brevi dell'azienda): i testi di errore sono
// quelli che la bacheca mostra.
const TIPI = ["fatto", "decisione", "lezione", "riferimento"];
const STATI = ["da-rivedere", "confermata", "scartata"];
const FISSATE_MAX = 8;
const FISSATE_CARATTERI = 6000;
const NOTE_PER_GIRO = CERVELLO_NOTE_MAX;

// Una nota senza argomento va qui: gli argomenti sono liberi, ma una nota ne ha uno.
const ARGOMENTO_PREDEFINITO = "Generale";

const FONTI = ["dipendente", "persona"];

// Le forme di un segreto (chiavi, token, password), non le parole: «la password
// scade ogni 90 giorni» è una nota legittima.
const FORME_SEGRETO = [
	// Una chiave `sk-…`, non la fine di una parola come «task-…».
	/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
	/AKIA[0-9A-Z]{16}/,
	/-----BEGIN [A-Z ]*PRIVATE KEY/,
	/(?<![A-Za-z0-9])(?:ghp_|gho_|github_pat_)[A-Za-z0-9_]{8,}/,
	/(?<![A-Za-z0-9])xox[abp]-[A-Za-z0-9-]{8,}/,
	/AIza[0-9A-Za-z_-]{35}/,
	/(?<![A-Za-z0-9])ya29\.[0-9A-Za-z_-]{10,}/,
	// Una riga `nome=valore` o `nome: valore`: il nome porta key, secret, token o
	// password e il valore è una sola stringa di almeno 20 caratteri.
	// (anche con `export`, un elenco, `**nome**` o `nome` fra apici, e testo dopo il valore)
	/^[ \t]*(?:[-*+][ \t]+|>[ \t]*|\d+[.)][ \t]+)*(?:export[ \t]+)?[*`"']*[\w.-]*(?:key|secret|token|password)[\w.-]*[*`"']*[ \t]*[:=][ \t*`"']*[^\s"'`*,;]{20,}/im
];

/** Il testo ha la forma di un segreto: una chiave, un token, una password scritta per esteso. */
function sembraSegreto(testo) {
	const valore = String(testo ?? "");
	return FORME_SEGRETO.some(forma => forma.test(valore));
}

const SEGRETO_SCRITTO = "Il testo sembra contenere un segreto (una chiave o una password): toglilo";

// Una nota non porta segreti, da qualunque parte arrivi (bacheca, API, file di un giro).
function senzaSegreti({ titolo, argomento, testo }) {
	if (sembraSegreto(`${titolo}\n${argomento}\n${testo}`)) throw errore(400, SEGRETO_SCRITTO);
}

// Chi ha fatto una modifica: il nome, o un oggetto che lo porta in `nome`.
function nomeDi(chi) {
	const nome = typeof chi === "object" && chi ? chi.nome : chi;
	return String(nome ?? "");
}

// Un id arrivato da fuori (un corpo JSON può portarlo come stringa) in numero
// intero, o null se non lo è.
function toId(valore) {
	if (typeof valore === "string" && !valore.trim()) return null;
	if (typeof valore !== "number" && typeof valore !== "string") return null;
	const id = Number(valore);
	return Number.isSafeInteger(id) ? id : null;
}

function inUnaRiga(valore) {
	return String(valore ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

// WorkflowError si carica qui e non in cima: lib/workflow userà il cervello.
function errore(status, messaggio) {
	const { WorkflowError } = require("./workflow");
	return new WorkflowError(status, messaggio);
}

function pulisciTitolo(valore) {
	const titolo = inUnaRiga(valore);
	if (!titolo) throw errore(400, "Titolo mancante");
	if (titolo.length > TITOLO_MAX) throw errore(400, "Titolo troppo lungo: al più 120 caratteri");
	return titolo;
}

function pulisciArgomento(valore) {
	const argomento = inUnaRiga(valore);
	if (argomento.length > ARGOMENTO_MAX)
		throw errore(400, "Argomento troppo lungo: al più 60 caratteri");
	return argomento || ARGOMENTO_PREDEFINITO;
}

function pulisciTesto(valore) {
	const testo = String(valore ?? "").trim();
	if (testo.length > TESTO_MAX) throw errore(400, "Testo troppo lungo: al più 4.000 caratteri");
	return testo;
}

function pulisciTipo(valore) {
	if (!TIPI.includes(valore)) throw errore(400, "Tipo non valido");
	return valore;
}

function pulisciStato(valore) {
	if (!STATI.includes(valore)) throw errore(400, "Stato non valido");
	return valore;
}

// Fissata è vero o falso: un testo come "false" non vale per «vero».
function pulisciFissata(valore) {
	if (typeof valore !== "boolean") throw errore(400, "Fissata non valida: vero o falso");
	return valore;
}

// La fonte: chi ha scritto la nota. Una forma sbagliata diventa la persona che scrive.
function pulisciFonte(fonte, chi) {
	if (!FONTI.includes(fonte?.tipo) || !inUnaRiga(fonte.nome))
		return { tipo: "persona", nome: nomeDi(chi) };
	const pulita = { tipo: fonte.tipo, nome: inUnaRiga(fonte.nome) };
	if (typeof fonte.taskId === "string" && fonte.taskId) pulita.taskId = fonte.taskId;
	if (typeof fonte.taskTitolo === "string" && fonte.taskTitolo)
		pulita.taskTitolo = inUnaRiga(fonte.taskTitolo);
	return pulita;
}

// Un titolo per un avviso del diario: su una riga e non troppo lungo.
function breve(valore, max = 60) {
	const caratteri = Array.from(inUnaRiga(valore));
	return caratteri.length > max ? `${caratteri.slice(0, max - 1).join("")}…` : caratteri.join("");
}

// Un campo di testo di una nota del file: assente (undefined, null) è "", una
// stringa è se stessa; qualunque altra cosa è null, cioè «non valido».
function campoTesto(valore) {
	if (valore === undefined || valore === null) return "";
	return typeof valore === "string" ? valore : null;
}

// La nota con questo titolo fra `note`: nell'argomento indicato, se no in un
// altro argomento ma solo se è l'unica.
function perTitolo(note, titolo, argomento) {
	const chiave = lettura.normalizza(titolo);
	const stessoTitolo = note.filter(nota => lettura.normalizza(nota.titolo) === chiave);
	const chiaveArgomento = lettura.normalizza(argomento);
	return (
		stessoTitolo.find(nota => lettura.normalizza(nota.argomento) === chiaveArgomento) ??
		(stessoTitolo.length === 1 ? stessoTitolo[0] : null)
	);
}

// La nota è di questo dipendente (la fonte è lui)?
const delDipendente = (nota, agente) =>
	nota.fonte?.tipo === "dipendente" &&
	lettura.normalizza(nota.fonte.nome) === lettura.normalizza(agente);

// Le scritture di una stessa organizzazione una dopo l'altra, anche fra più
// createCervello (il servizio dell'API e il flusso dei giri ne hanno uno
// ciascuno): il controllo del titolo unico e dei limiti delle fissate non si
// accavalla.
const code = new Map();
function inFila(orgId, lavoro) {
	const corrente = (code.get(orgId) ?? Promise.resolve()).then(lavoro);
	const coda = corrente.catch(() => {});
	code.set(orgId, coda);
	coda.then(() => {
		if (code.get(orgId) === coda) code.delete(orgId);
	});
	return corrente;
}

/**
 * Il cervello dell'azienda: le note brevi, collegate fra loro, che i
 * dipendenti scrivono a fine giro («da rivedere») e la persona conferma, corregge
 * o scarta. Le righe stanno nel servizio db-note, nel database
 * dell'organizzazione; l'indice di ricerca (note_fts, FTS5) lo crea il servizio
 * con SQL grezzo e ogni scrittura (riga e indice) è una transazione sola.
 *
 * Le letture sono funzioni di lib/cervello-lettura, le stesse che userà il server
 * MCP sopra un handle sqlite3 in sola lettura. `dataDir` non serve: il database
 * lo apre il servizio.
 */
function createCervello({ call, emit = () => {} }) {
	const servizio = (orgId, azione, params) => call(`db-note.${azione}`, params, orgMeta(orgId));

	// L'interfaccia di lettura di lib/cervello-lettura sopra i servizi dati.
	const db = orgId => ({ all: (sql, params) => servizio(orgId, "leggiSql", { sql, params }) });

	async function prendi(orgId, id) {
		const numero = toId(id);
		const trovata = numero === null ? null : await lettura.nota(db(orgId), orgId, numero);
		if (!trovata) throw errore(404, "Nota non trovata");
		return trovata;
	}

	// Una scrittura logica: righe e indice di ricerca in una transazione sola.
	const scrivi = (orgId, operazioni) => servizio(orgId, "scrivi", { operazioni });

	// La nota in contrasto è una confermata che c'è.
	async function assicuraContrasto(orgId, valore) {
		if (valore === undefined || valore === null) return null;
		const id = toId(valore);
		const trovata = id === null ? null : await lettura.nota(db(orgId), orgId, id);
		if (trovata?.stato !== "confermata") throw errore(400, "Nota in contrasto non trovata");
		return id;
	}

	function cambiata(orgId) {
		emit("ai.cervello.changed", { orgId });
	}

	// Una nota viva (confermata o da rivedere, non proposta) per titolo e argomento: una sola.
	async function assicuraUnica(orgId, { titolo, argomento }, escludi = null) {
		if (await lettura.trovaViva(db(orgId), orgId, { titolo, argomento }, { escludi }))
			throw errore(409, "Esiste già una nota con questo titolo in questo argomento");
	}

	const viva = trovata =>
		trovata.sostituisce === null && ["confermata", "da-rivedere"].includes(trovata.stato);

	// Una nota fissata: confermata, al più 8 e 6.000 caratteri di testo in tutto
	// (con `trovata`, le altre fissate più questa).
	async function assicuraFissabile(orgId, trovata) {
		if (trovata.stato !== "confermata" || trovata.sostituisce !== null)
			throw errore(400, "Solo una nota confermata si può fissare");
		const altre = (await lettura.fissate(db(orgId), orgId)).filter(
			altra => altra.id !== trovata.id
		);
		if (altre.length + 1 > FISSATE_MAX) throw errore(400, "Al più 8 note fissate");
		const caratteri = altre.reduce((somma, altra) => somma + altra.testo.length, 0);
		if (caratteri + trovata.testo.length > FISSATE_CARATTERI)
			throw errore(
				400,
				"Le note fissate superano 6.000 caratteri: togli una nota dal prompt o accorcia il testo"
			);
	}

	// Le operazioni che tolgono una nota (`bersaglioId`): le sue proposte
	// diventano note «da rivedere» normali (se un'altra viva ha già il loro
	// titolo, la prima proposta appena resa normale, restano sue proposte) e i
	// contrasti con lei si sciolgono.
	async function operazioniDiRimozione(orgId, bersaglioId) {
		const proposte = await db(orgId).all(
			"SELECT id, titolo, argomento, stato FROM note WHERE orgId = ? AND sostituisce = ? ORDER BY id",
			[orgId, bersaglioId]
		);
		const operazioni = [{ op: "rimuovi", id: bersaglioId }];
		const liberate = new Map();
		for (const proposta of proposte) {
			const chiave = `${lettura.normalizza(proposta.argomento)}\n${lettura.normalizza(proposta.titolo)}`;
			// Una proposta scartata non entra nel confronto dei titoli.
			let nuovoBersaglio = null;
			if (proposta.stato !== "scartata") {
				nuovoBersaglio =
					liberate.get(chiave) ??
					(await lettura.trovaViva(db(orgId), orgId, proposta, { escludi: bersaglioId }))
						?.id ??
					null;
				if (nuovoBersaglio === null) liberate.set(chiave, proposta.id);
			}
			operazioni.push({
				op: "aggiorna",
				id: proposta.id,
				campi: { sostituisce: nuovoBersaglio }
			});
		}
		const inContrasto = await db(orgId).all(
			"SELECT id FROM note WHERE orgId = ? AND contrasto = ?",
			[orgId, bersaglioId]
		);
		for (const altra of inContrasto)
			operazioni.push({ op: "aggiorna", id: altra.id, campi: { contrasto: null } });
		return operazioni;
	}

	async function argomenti(orgId) {
		return lettura.argomenti(db(orgId), orgId);
	}

	async function elenco(orgId, filtri = {}) {
		return lettura.elenco(db(orgId), orgId, filtri);
	}

	/** Una nota intera, con le note che cita (`collegate`) e quelle che la citano (`citataDa`). */
	async function leggi(orgId, id) {
		const numero = toId(id);
		const trovata = numero === null ? null : await lettura.leggi(db(orgId), orgId, numero);
		if (!trovata) throw errore(404, "Nota non trovata");
		return trovata;
	}

	/**
	 * Una nota nuova. `nota`: titolo, argomento, testo, tipo, e se serve stato
	 * (di base «da-rivedere»), fissata, fonte, contrasto, sostituisce (l'id della
	 * nota che questa proposta vuole cambiare). Un titolo che c'è già in
	 * quell'argomento fra le note vive è 409, salvo per una proposta.
	 */
	async function crea(orgId, nota, chi) {
		return inFila(orgId, async () => {
			const dati = {
				titolo: pulisciTitolo(nota?.titolo),
				argomento: pulisciArgomento(nota?.argomento),
				testo: pulisciTesto(nota?.testo),
				tipo: pulisciTipo(nota?.tipo ?? "fatto"),
				stato: pulisciStato(nota?.stato ?? "da-rivedere"),
				fissata: nota?.fissata === undefined ? false : pulisciFissata(nota.fissata),
				fonte: pulisciFonte(nota?.fonte, chi),
				contrasto: await assicuraContrasto(orgId, nota?.contrasto),
				sostituisce: toId(nota?.sostituisce)
			};
			senzaSegreti(dati);
			if (nota?.sostituisce !== undefined && nota?.sostituisce !== null) {
				await prendi(orgId, nota.sostituisce);
				if (dati.stato === "confermata")
					throw errore(409, "È una proposta di aggiornamento: usa Applica");
			}
			if (viva(dati)) await assicuraUnica(orgId, dati);
			if (dati.fissata) await assicuraFissabile(orgId, { id: null, ...dati });
			const adesso = Date.now();
			const [id] = await scrivi(orgId, [
				{
					op: "crea",
					dati: {
						orgId,
						...dati,
						creato: adesso,
						modificato: adesso,
						modificatoDa: nomeDi(chi)
					}
				}
			]);
			cambiata(orgId);
			return prendi(orgId, id);
		});
	}

	/**
	 * Cambia titolo, argomento, testo, tipo, stato, fissata o contrasto di una
	 * nota (chi la cambia resta in `modificatoDa`). Confermare una proposta di
	 * aggiornamento è 409: si applica. Una nota che non è più confermata si
	 * toglie dal prompt da sola.
	 */
	async function modifica(orgId, id, campi = {}, chi) {
		return inFila(orgId, async () => {
			const prima = await prendi(orgId, id);
			const dopo = { ...prima };
			if ("titolo" in campi) dopo.titolo = pulisciTitolo(campi.titolo);
			if ("argomento" in campi) dopo.argomento = pulisciArgomento(campi.argomento);
			if ("testo" in campi) dopo.testo = pulisciTesto(campi.testo);
			if ("tipo" in campi) dopo.tipo = pulisciTipo(campi.tipo);
			if ("stato" in campi) dopo.stato = pulisciStato(campi.stato);
			if ("fissata" in campi) dopo.fissata = pulisciFissata(campi.fissata);
			if ("contrasto" in campi && campi.contrasto !== prima.contrasto)
				dopo.contrasto = await assicuraContrasto(orgId, campi.contrasto);
			// I valori che restano: cambiando un testo si controlla la nota intera.
			// Scartare o confermare una nota non rilegge ciò che c'era già scritto.
			if ("titolo" in campi || "argomento" in campi || "testo" in campi) senzaSegreti(dopo);

			if (dopo.stato === "confermata" && prima.sostituisce !== null)
				throw errore(409, "È una proposta di aggiornamento: usa Applica");
			if (dopo.fissata && dopo.stato !== "confermata") {
				if (campi.fissata) throw errore(400, "Solo una nota confermata si può fissare");
				dopo.fissata = false;
			}
			const cambioChiave = dopo.titolo !== prima.titolo || dopo.argomento !== prima.argomento;
			if (viva(dopo) && (cambioChiave || !viva(prima)))
				await assicuraUnica(orgId, dopo, prima.id);
			if (dopo.fissata) await assicuraFissabile(orgId, dopo);

			await scrivi(orgId, [
				{
					op: "aggiorna",
					id: prima.id,
					campi: {
						titolo: dopo.titolo,
						argomento: dopo.argomento,
						testo: dopo.testo,
						tipo: dopo.tipo,
						stato: dopo.stato,
						fissata: dopo.fissata,
						contrasto: dopo.contrasto,
						modificato: Date.now(),
						modificatoDa: nomeDi(chi)
					}
				}
			]);
			cambiata(orgId);
			return prendi(orgId, prima.id);
		});
	}

	/**
	 * Applica una proposta di aggiornamento: la nota indicata prende testo e tipo
	 * della proposta (titolo, argomento, fonte, stato e fissata restano suoi) e la
	 * proposta si elimina. Se la nota non c'è più (o è scartata) la proposta
	 * diventa una nota «da rivedere» normale. Restituisce la nota che resta.
	 */
	async function applica(orgId, id, chi) {
		return inFila(orgId, async () => {
			const proposta = await prendi(orgId, id);
			if (proposta.sostituisce === null)
				throw errore(400, "Non è una proposta di aggiornamento");
			let bersaglio = await lettura.nota(db(orgId), orgId, proposta.sostituisce);
			// Una nota scartata non si aggiorna: se un'altra viva ha lo stesso titolo
			// si applica a quella, se no la proposta diventa una nota normale.
			if (bersaglio?.stato === "scartata")
				bersaglio = await lettura.trovaViva(db(orgId), orgId, proposta);
			if (!bersaglio) {
				await scrivi(orgId, [
					{ op: "aggiorna", id: proposta.id, campi: { sostituisce: null } }
				]);
				cambiata(orgId);
				return prendi(orgId, proposta.id);
			}
			const nuova = { ...bersaglio, testo: proposta.testo, tipo: proposta.tipo };
			if (nuova.fissata) await assicuraFissabile(orgId, nuova);
			await scrivi(orgId, [
				{
					op: "aggiorna",
					id: bersaglio.id,
					campi: {
						testo: nuova.testo,
						tipo: nuova.tipo,
						modificato: Date.now(),
						modificatoDa: nomeDi(chi)
					}
				},
				{ op: "rimuovi", id: proposta.id }
			]);
			cambiata(orgId);
			return prendi(orgId, bersaglio.id);
		});
	}

	/** Toglie una nota. Le sue proposte diventano note normali e i contrasti con lei si sciolgono. */
	async function elimina(orgId, id) {
		return inFila(orgId, async () => {
			const trovata = await prendi(orgId, id);
			await scrivi(orgId, await operazioniDiRimozione(orgId, trovata.id));
			cambiata(orgId);
			return { id: trovata.id };
		});
	}

	async function cerca(orgId, testo, { limite } = {}) {
		return lettura.cerca(db(orgId), orgId, testo, limite ? { limite } : {});
	}

	async function mappa(orgId) {
		return lettura.mappa(db(orgId), orgId);
	}

	async function fissate(orgId) {
		return lettura.fissate(db(orgId), orgId);
	}

	/** La nota viva con questo titolo e argomento (per chi scrive a fine giro), o null. */
	async function esistente(orgId, { titolo, argomento }) {
		return lettura.trovaViva(db(orgId), orgId, {
			titolo: inUnaRiga(titolo),
			argomento: inUnaRiga(argomento) || ARGOMENTO_PREDEFINITO
		});
	}

	/**
	 * Le note che un dipendente lascia a fine giro in work/cervello.json
	 * (`testoFile`: il testo del file, già letto). Ogni nota nasce «da rivedere»
	 * con fonte il dipendente e il task (`agente`, `task`: { id, titolo }):
	 * - lo stesso titolo e argomento di una nota «da rivedere» sua → la aggiorna;
	 * - lo stesso di una «da rivedere» di un altro, o di una confermata (o
	 *   `sostituisce`: il titolo della nota da cambiare) → una proposta di
	 *   aggiornamento (la sua, se c'è già, si aggiorna);
	 * - lo stesso di una scartata → una nota nuova;
	 * - `contrasta`: il titolo di una confermata → `contrasto`; se non c'è la
	 *   nota nasce senza, con un avviso.
	 * Una nota con la forma di un segreto si scarta, una sbagliata anche, le
	 * altre vanno: ogni scarto è un avviso. Oltre 10 note si leggono le prime 10.
	 * Non lancia per il contenuto del file: `create` sono le note create o
	 * aggiornate (ognuna una volta), `avvisi` le righe per il diario.
	 */
	async function importaDalGiro(orgId, { agente, task, testoFile }) {
		const avvisi = [];
		const toccate = new Set();
		let lista;
		try {
			lista = JSON.parse(testoFile);
		} catch {
			return {
				create: 0,
				avvisi: [`${CERVELLO_FILE} non è un JSON leggibile: nessuna nota`]
			};
		}
		if (!Array.isArray(lista))
			return {
				create: 0,
				avvisi: [`${CERVELLO_FILE} non è un elenco di note: nessuna nota`]
			};
		if (lista.length > NOTE_PER_GIRO) {
			avvisi.push(
				`${CERVELLO_FILE} ha ${lista.length} note, al più ${NOTE_PER_GIRO}: le altre non sono state lette`
			);
			lista = lista.slice(0, NOTE_PER_GIRO);
		}
		const chi = { nome: agente };
		const fonte = {
			tipo: "dipendente",
			nome: agente,
			taskId: task?.id,
			taskTitolo: task?.titolo
		};

		for (const [i, voce] of lista.entries()) {
			const nome = () =>
				typeof voce?.titolo === "string" && breve(voce.titolo)
					? `Nota ${i + 1} («${breve(voce.titolo)}»)`
					: `Nota ${i + 1}`;
			if (!voce || typeof voce !== "object" || Array.isArray(voce)) {
				avvisi.push(`Nota ${i + 1}: non valida`);
				continue;
			}
			const titolo = campoTesto(voce.titolo);
			const testo = campoTesto(voce.testo);
			const argomento = campoTesto(voce.argomento);
			const tipo = campoTesto(voce.tipo);
			if (
				titolo === null ||
				titolo === "" ||
				testo === null ||
				argomento === null ||
				tipo === null
			) {
				avvisi.push(`${nome()}: servono titolo e testo, scritti come testo`);
				continue;
			}
			if (!testo.trim()) {
				avvisi.push(`${nome()}: manca il testo`);
				continue;
			}
			if (sembraSegreto(`${titolo}\n${argomento}\n${testo}`)) {
				avvisi.push(
					`Nota ${i + 1}: sembra contenere un segreto (una chiave o una password), scartata`
				);
				continue;
			}
			try {
				const campiNota = { titolo, argomento, testo, tipo: tipo || "fatto", fonte };

				// Il contrasto: una confermata con quel titolo.
				const contrasta = campoTesto(voce.contrasta);
				if (contrasta === null)
					avvisi.push(`${nome()}: «contrasta» non è un titolo, ignorato`);
				else if (contrasta.trim()) {
					const confermate = await elenco(orgId, { stato: "confermata" });
					const trovata = perTitolo(
						confermate.filter(nota => nota.sostituisce === null),
						contrasta,
						argomento || ARGOMENTO_PREDEFINITO
					);
					if (trovata) campiNota.contrasto = trovata.id;
					else
						avvisi.push(
							`${nome()}: nessuna nota confermata «${breve(contrasta)}» da contrastare, nota creata senza contrasto`
						);
				}

				// La nota che questa riscrive: quella indicata da `sostituisce`, se no
				// quella con lo stesso titolo e argomento.
				let bersaglio = null;
				const sostituisce = campoTesto(voce.sostituisce);
				if (sostituisce === null)
					avvisi.push(`${nome()}: «sostituisce» non è un titolo, ignorato`);
				else if (sostituisce.trim()) {
					const vive = (await elenco(orgId)).filter(nota => nota.sostituisce === null);
					bersaglio = perTitolo(vive, sostituisce, argomento || ARGOMENTO_PREDEFINITO);
					if (!bersaglio)
						avvisi.push(
							`${nome()}: nessuna nota «${breve(sostituisce)}» da sostituire, nota creata come nuova`
						);
				}
				bersaglio ??= await esistente(orgId, { titolo, argomento });

				let fatta;
				if (
					bersaglio &&
					bersaglio.stato === "da-rivedere" &&
					delDipendente(bersaglio, agente)
				) {
					// Una nota sua ancora da rivedere: la riscrive (il tipo solo se il file lo dice).
					const campi = { testo: campiNota.testo, ...(tipo && { tipo }) };
					if ("contrasto" in campiNota) campi.contrasto = campiNota.contrasto;
					fatta = await modifica(orgId, bersaglio.id, campi, chi);
				} else if (bersaglio) {
					// Una confermata o di un altro: una proposta, la sua se c'è già.
					const propria = (await elenco(orgId, { stato: "da-rivedere" })).find(
						nota => nota.sostituisce === bersaglio.id && delDipendente(nota, agente)
					);
					if (propria) {
						const campi = { testo: campiNota.testo, ...(tipo && { tipo }) };
						if ("contrasto" in campiNota) campi.contrasto = campiNota.contrasto;
						fatta = await modifica(orgId, propria.id, campi, chi);
					} else {
						// Senza «tipo» nel file, la proposta tiene quello della nota che cambia.
						fatta = await crea(
							orgId,
							{
								...campiNota,
								tipo: tipo || bersaglio.tipo,
								sostituisce: bersaglio.id
							},
							chi
						);
					}
				} else {
					fatta = await crea(orgId, campiNota, chi);
				}
				toccate.add(fatta.id);
			} catch (errore) {
				avvisi.push(`${nome()}: ${errore.message ?? errore}`);
			}
		}
		return { create: toccate.size, avvisi };
	}

	return {
		argomenti,
		elenco,
		leggi,
		crea,
		modifica,
		applica,
		elimina,
		cerca,
		mappa,
		fissate,
		esistente,
		importaDalGiro
	};
}

module.exports = {
	TITOLO_MAX,
	ARGOMENTO_MAX,
	TESTO_MAX,
	TIPI,
	STATI,
	FISSATE_MAX,
	FISSATE_CARATTERI,
	NOTE_PER_GIRO,
	ARGOMENTO_PREDEFINITO,
	sembraSegreto,
	collegamenti,
	createCervello
};
