// Server MCP dello strumento «cervello»: i dipendenti leggono con questo le
// note dell'azienda, i documenti dell'archivio (titolo, tag, nome del file) e i
// task aperti, spendendo token solo per quello che chiedono. Claude Code e
// Codex lo avviano fuori dal recinto, come `pagina`, con
//
//   --db <percorso di org.sqlite> --org <id dell'organizzazione>
//
// Apre il database dell'organizzazione solo in lettura (OPEN_READONLY): da qui
// non si scrive niente, le note le scrive solo il programma. La ricerca, i
// collegamenti e «citata da» sono quelli di lib/cervello-lettura, gli stessi
// che usa il resto del programma.
//
// Protocollo: JSON-RPC 2.0, un messaggio per riga su stdin e stdout.

import lettura from "./cervello-lettura.js";

const { apriSolaLettura, daSqlite3, normalizza } = lettura;

const valoreDi = nome => {
	const i = process.argv.indexOf(nome);
	return i >= 0 ? process.argv[i + 1] : undefined;
};
const DB = valoreDi("--db");
const ORG = valoreDi("--org");
if (!DB || !ORG) {
	console.error("Il server cervello ha bisogno di --db <org.sqlite> e --org <id>");
	process.exit(1);
}

const RISULTATI_MAX = 10;
const ARGOMENTI_MAX = 100;
const COLLEGATE_MAX = 20;
const DA_RIVEDERE = "(da rivedere: non confermata)";
// Le fasi dei task ancora aperti: le stesse del prompt (FASI_APERTE in lib/workflow).
const FASI_APERTE = ["backlog", "da-fare", "in-lavorazione", "da-confermare"];
const TIPI = ["note", "documenti", "task"];

const TOOLS = [
	{
		name: "cerca",
		description:
			`Cerca nel cervello dell'azienda, al più ${RISULTATI_MAX} risultati, uno per riga. ` +
			"tipo «note» (predefinito): id, titolo, argomento, stato e le prime lettere; " +
			"«documenti»: titolo, tag e nome del file dell'archivio (non il contenuto); " +
			"«task»: i task aperti con id, titolo, dipendente e fase. " +
			`Le note «da rivedere» arrivano con «${DA_RIVEDERE}» davanti: sono indizi, non regole.`,
		inputSchema: {
			type: "object",
			properties: {
				testo: { type: "string", description: "Le parole da cercare" },
				tipo: { type: "string", enum: TIPI, description: "Dove cercare (di base: note)" }
			},
			required: ["testo"],
			additionalProperties: false
		}
	},
	{
		name: "leggi",
		description:
			"Legge una nota intera dal suo id: testo, stato, fonte, le note che cita e quelle che la citano.",
		inputSchema: {
			type: "object",
			properties: { id: { type: "integer", description: "L'id della nota (da cerca)" } },
			required: ["id"],
			additionalProperties: false
		}
	},
	{
		name: "argomenti",
		description: "Gli argomenti delle note, con quante sono confermate e quante da rivedere.",
		inputSchema: { type: "object", properties: {}, additionalProperties: false }
	}
];

const text = (value, isError = false) => ({
	content: [{ type: "text", text: value }],
	...(isError ? { isError: true } : {})
});

// sqlite3 si carica alla prima richiesta e non all'avvio: se con questo node
// non si carica (il binding è di un'altra architettura, il pacchetto è
// incompleto) il server risponde lo stesso a initialize e tools/list, e a
// ogni chiamata lo strumento dice perché non funziona.
async function caricaSqlite3() {
	try {
		return (await import("sqlite3")).default;
	} catch (errore) {
		throw new Error(`sqlite3 non si carica con questo node: ${errore?.message ?? errore}`);
	}
}

// Il database si apre alla prima richiesta e, se non si apre (non c'è, o è
// illeggibile), si riprova alla prossima: lo strumento risponde con un errore,
// il server resta in piedi.
let aperto = null;
function database() {
	aperto ??= caricaSqlite3()
		.then(sqlite3 => apriSolaLettura(sqlite3, DB))
		.then(
			handle => daSqlite3(handle),
			errore => {
				aperto = null;
				throw errore;
			}
		);
	return aperto;
}

// Le righe di una tabella che l'organizzazione può non avere ancora.
async function righe(sql, params) {
	try {
		return await (await database()).all(sql, params);
	} catch (errore) {
		if (/no such table/i.test(String(errore?.message))) return [];
		throw errore;
	}
}

const data = ms =>
	Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : "";
const STATO = { confermata: "confermata", "da-rivedere": "da rivedere", scartata: "scartata" };
// Davanti a ogni riga di una nota ancora da rivedere.
const avviso = nota => (nota.stato === "da-rivedere" ? `${DA_RIVEDERE} ` : "");
const breve = nota => `${avviso(nota)}#${nota.id} ${nota.titolo}`;
const piu = anteprima => (anteprima.length >= 160 ? `${anteprima}…` : anteprima);
// Un elenco di note su una riga: al più COLLEGATE_MAX, poi «e altre N».
const elencoBreve = note =>
	[
		...note.slice(0, COLLEGATE_MAX).map(breve),
		...(note.length > COLLEGATE_MAX ? [`e altre ${note.length - COLLEGATE_MAX}`] : [])
	].join("; ");

function rigaNota(nota) {
	const parti = [
		`${avviso(nota)}#${nota.id}`,
		nota.titolo,
		nota.argomento,
		STATO[nota.stato] ?? nota.stato
	];
	if (nota.anteprima) parti.push(piu(nota.anteprima));
	return parti.join(" · ");
}

// Le parole della ricerca, come le legge la ricerca delle note.
const paroleDi = testo => normalizza(testo).match(/[\p{L}\p{N}]+/gu) ?? [];
const tutteLe = (parole, pagliaio) => parole.every(parola => pagliaio.includes(parola));

async function cercaNote(testo) {
	if (paroleDi(testo).length === 0) return text("Scrivi almeno una parola da cercare.");
	const trovate = await lettura.cerca(await database(), ORG, testo, {
		limite: RISULTATI_MAX + 1
	});
	if (trovate.length === 0) return text("Nessuna nota trovata.");
	const righeNote = trovate.slice(0, RISULTATI_MAX).map(rigaNota);
	if (trovate.length > RISULTATI_MAX)
		righeNote.push("Ce ne sono altre: precisa le parole della ricerca.");
	return text(righeNote.join("\n"));
}

function tagDi(valore) {
	try {
		const tag = JSON.parse(valore);
		return Array.isArray(tag) ? tag.map(String) : [];
	} catch {
		return [];
	}
}

async function cercaDocumenti(testo) {
	const parole = paroleDi(testo);
	const documenti = (
		await righe(
			"SELECT id, titolo, file, tag FROM documenti WHERE orgId = ? ORDER BY creato DESC, id DESC",
			[ORG]
		)
	)
		.map(d => ({ ...d, tag: tagDi(d.tag) }))
		.filter(d => tutteLe(parole, normalizza([d.titolo, d.file, ...d.tag].join(" "))));
	if (documenti.length === 0) return text("Nessun documento trovato.");
	const elenco = documenti.slice(0, RISULTATI_MAX).map(d => {
		const parti = [`documento ${d.id}`, d.titolo];
		if (d.tag.length) parti.push(`tag: ${d.tag.join(", ")}`);
		parti.push(`${d.id}/${d.file}`);
		return parti.join(" · ");
	});
	if (documenti.length > RISULTATI_MAX)
		elenco.push("Ce ne sono altri: precisa le parole della ricerca.");
	return text(elenco.join("\n"));
}

async function cercaTask(testo) {
	const parole = paroleDi(testo);
	const segnaposti = FASI_APERTE.map(() => "?").join(", ");
	const task = (
		await righe(
			`SELECT id, titolo, agente, fase FROM tasks WHERE orgId = ? AND fase IN (${segnaposti}) ORDER BY creato DESC, id DESC`,
			[ORG, ...FASI_APERTE]
		)
	).filter(t => tutteLe(parole, normalizza([t.id, t.titolo, t.agente].join(" "))));
	if (task.length === 0) return text("Nessun task aperto trovato.");
	const elenco = task
		.slice(0, RISULTATI_MAX)
		.map(t => [t.id, t.titolo, t.agente, t.fase].join(" · "));
	if (task.length > RISULTATI_MAX)
		elenco.push("Ce ne sono altri: precisa le parole della ricerca.");
	return text(elenco.join("\n"));
}

function cerca({ testo, tipo = "note" } = {}) {
	if (typeof testo !== "string") return text("Manca il testo da cercare.", true);
	if (!TIPI.includes(tipo)) return text(`Tipo non valido: scegli fra ${TIPI.join(", ")}.`, true);
	return { note: cercaNote, documenti: cercaDocumenti, task: cercaTask }[tipo](testo);
}

function fonteDi(nota) {
	const { tipo, nome, taskId, taskTitolo } = nota.fonte ?? {};
	if (!nome) return "";
	const task = taskId ? `, task ${taskId}${taskTitolo ? ` «${taskTitolo}»` : ""}` : "";
	return `Fonte: ${nome} (${tipo === "dipendente" ? "dipendente" : "persona"})${task}`;
}

async function leggiNota({ id } = {}) {
	// Un id come numero, o come testo di sole cifre («12»).
	const numero = typeof id === "string" && /^\d+$/.test(id) ? Number(id) : id;
	if (!Number.isInteger(numero) || numero < 1)
		return text("Id non valido: serve il numero di una nota (lo trovi con cerca).", true);
	const trovata = await lettura.leggi(await database(), ORG, numero);
	// Le scartate non sono più note dell'azienda: per chi legge non ci sono.
	if (!trovata || trovata.stato === "scartata") return text("Nota non trovata.", true);
	const testa = [
		`${avviso(trovata)}Nota #${trovata.id} · ${trovata.titolo}`,
		`Argomento: ${trovata.argomento} · tipo: ${trovata.tipo} · stato: ${STATO[trovata.stato] ?? trovata.stato}`
	];
	const fonte = fonteDi(trovata);
	if (fonte) testa.push(fonte);
	const quando = [
		trovata.creato ? `creata il ${data(trovata.creato)}` : "",
		trovata.modificato && trovata.modificato !== trovata.creato
			? `modificata il ${data(trovata.modificato)}${trovata.modificatoDa ? ` da ${trovata.modificatoDa}` : ""}`
			: ""
	]
		.filter(Boolean)
		.join(", ");
	if (quando) testa.push(quando.charAt(0).toUpperCase() + quando.slice(1));
	if (trovata.sostituisce)
		testa.push(`È una proposta per cambiare la nota #${trovata.sostituisce}.`);
	// Il contrasto vale finché la nota di riferimento è ancora confermata.
	if (trovata.contrasto) {
		const contrastata = await lettura.nota(await database(), ORG, trovata.contrasto);
		if (contrastata?.stato === "confermata")
			testa.push(`Contraddice la nota confermata #${trovata.contrasto}.`);
	}
	const coda = [];
	if (trovata.collegate.length) coda.push(`Collegata a: ${elencoBreve(trovata.collegate)}`);
	if (trovata.nonTrovati.length)
		coda.push(`Collegamenti senza nota: ${trovata.nonTrovati.map(t => `«${t}»`).join(", ")}`);
	if (trovata.citataDa.length) coda.push(`Citata da: ${elencoBreve(trovata.citataDa)}`);
	return text([testa.join("\n"), trovata.testo, ...coda].join("\n\n"));
}

async function elencoArgomenti() {
	const tutti = await lettura.argomenti(await database(), ORG);
	if (tutti.length === 0) return text("Il cervello è vuoto: nessuna nota.");
	const elenco = tutti
		.slice(0, ARGOMENTI_MAX)
		.map(
			a =>
				`${a.argomento}: ${a.confermate} ${a.confermate === 1 ? "confermata" : "confermate"}, ${a.daRivedere} da rivedere`
		);
	if (tutti.length > ARGOMENTI_MAX) elenco.push(`… e altri ${tutti.length - ARGOMENTI_MAX}.`);
	return text(elenco.join("\n"));
}

async function usa(nome, argomenti) {
	try {
		return await { cerca, leggi: leggiNota, argomenti: elencoArgomenti }[nome](argomenti);
	} catch (errore) {
		return text(`Il cervello non è leggibile: ${errore?.message ?? errore}`, true);
	}
}

async function handle(message) {
	const { method, params } = message;
	switch (method) {
		case "initialize":
			return {
				protocolVersion: params?.protocolVersion ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "cervello", version: "1.0.0" }
			};
		case "ping":
			return {};
		case "tools/list":
			return { tools: TOOLS };
		case "tools/call":
			if (!TOOLS.some(tool => tool.name === params?.name)) {
				throw Object.assign(new Error(`Strumento sconosciuto: ${params?.name}`), {
					code: -32602
				});
			}
			return usa(params.name, params.arguments ?? {});
		default:
			throw Object.assign(new Error(`Metodo sconosciuto: ${method}`), { code: -32601 });
	}
}

const write = message => process.stdout.write(`${JSON.stringify(message)}\n`);

async function onLine(line) {
	if (!line.trim()) return;
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return write({
			jsonrpc: "2.0",
			id: null,
			error: { code: -32700, message: "JSON non valido" }
		});
	}
	// Le notifiche (senza id) non hanno risposta, neanche di errore.
	const isRequest = message && typeof message === "object" && "id" in message;
	try {
		const result = await handle(message ?? {});
		if (isRequest) write({ jsonrpc: "2.0", id: message.id, result });
	} catch (error) {
		if (isRequest) {
			write({
				jsonrpc: "2.0",
				id: message.id,
				error: { code: error.code ?? -32603, message: error.message }
			});
		}
	}
}

// Righe divise solo da "\n", come fa il trasporto stdio di MCP (vedi mcp-pagina).
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
	pending += chunk;
	const lines = pending.split("\n");
	pending = lines.pop();
	for (const line of lines) onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
});
process.stdin.on("end", () => onLine(pending));
