"use strict";

const path = require("node:path");

const MAX_TEXT = 200;
const FILE_VERBS = { Read: "Legge", Write: "Scrive", Edit: "Modifica" };
const DENIED = /Permission to use|denied/;

function oneLine(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim();
}

// In battute, non in unità UTF-16: un'emoji non si spezza a metà.
function clip(text, max) {
	const chars = Array.from(text);
	return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function contentOf(event) {
	const content = event?.message?.content;
	return Array.isArray(content) ? content : [];
}

function inside(dir, file) {
	const relative = path.relative(dir, file);
	const outside =
		relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
	return relative && !outside ? relative : null;
}

// Gli appunti dell'agente (work/) con il loro prefisso, i file del sito rispetto
// alla cartella letta più vicina; il resto, compresi i percorsi fuori da ogni
// cartella nota, solo con il nome.
function shortPath(file, { work, readDirs = [] }) {
	const absolute = path.resolve(work, String(file ?? ""));
	const notes = inside(work, absolute);
	if (notes) return `appunti/${notes}`;
	const nearest = readDirs
		.map(dir => inside(dir, absolute))
		.filter(Boolean)
		.sort((a, b) => a.length - b.length)[0];
	return nearest ?? path.basename(absolute);
}

// Una query può portare una chiave: dell'indirizzo restano origine e percorso.
function shortUrl(url) {
	const text = String(url ?? "");
	try {
		const parsed = new URL(text);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		return text.split(/[?#]/)[0];
	}
}

// Mai il comando di Bash: può contenere un segreto. Solo la descrizione, che
// l'agente scrive per chi legge.
function describeTool({ name, input = {} }, ctx) {
	if (name === "Bash") return oneLine(input.description) || "Esegue un comando";
	if (name === "WebFetch") return `Visita ${shortUrl(input.url)}`;
	if (name === "WebSearch") return `Cerca «${oneLine(input.query)}»`;
	if (FILE_VERBS[name]) return `${FILE_VERBS[name]} ${shortPath(input.file_path, ctx)}`;
	if (name === "Agent") return `Avvia un sottoagente: ${oneLine(input.description)}`;
	if (name === "Skill") return `Usa la skill ${oneLine(input.skill)}`;
	return `Usa ${oneLine(name)}`;
}

function resultText(content) {
	if (Array.isArray(content)) {
		return content
			.filter(item => item?.type === "text")
			.map(item => item.text)
			.join(" ");
	}
	return String(content ?? "");
}

// Del tool fallito si mostra solo il nome: il messaggio di un permesso negato
// riporta il comando chiesto, l'uscita di un comando può contenere un segreto.
// Il contenuto si legge solo per distinguere i permessi negati.
function describeFailure(item, ctx) {
	const text = oneLine(resultText(item.content));
	const known = ctx.tools?.get(item.tool_use_id)?.name;
	if (DENIED.test(text)) {
		const tool = known ?? text.match(/Permission to use (\w+)/)?.[1] ?? "tool";
		return { kind: "denied", text: `Permesso negato: ${tool}` };
	}
	return { kind: "error", text: known ? `Errore in ${known}` : "Errore di uno strumento" };
}

// La fine di un sottoagente: la descrizione data all'avvio, mai il risultato,
// che può riportare quello che il sottoagente ha letto.
function describeResult(item, ctx) {
	const known = ctx.tools?.get(item.tool_use_id);
	const failed = item.is_error === true;
	// Un sottoagente negato è un permesso negato come gli altri.
	const denied = failed && DENIED.test(oneLine(resultText(item.content)));
	if (known?.name === "Agent" && !denied) {
		return failed
			? { kind: "error", text: `Sottoagente finito con errore: ${known.description}` }
			: { kind: "tool", text: `Sottoagente finito: ${known.description}` };
	}
	return failed ? describeFailure(item, ctx) : null;
}

const COST = new Intl.NumberFormat("it-IT", {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

function describeEnd(event) {
	const ok = event.subtype === "success" && !event.is_error;
	const text = ok ? "Giro finito" : "Giro finito con errore";
	const cost = event.total_cost_usd;
	return typeof cost === "number" && Number.isFinite(cost)
		? `${text} · ${COST.format(cost)} $`
		: text;
}

/**
 * Le voci del diario per una riga di `stream-json` di Claude Code: una per tool
 * chiamato, per errore di un tool, per fine di un sottoagente, per fine del
 * giro con esito e costo. Gli eventi dei sottoagenti valgono come gli altri.
 * `ctx.tools`, se c'è, porta nome e descrizione dei tool chiamati finora per
 * id (vedi rememberTools).
 */
function describeEvent(event, ctx) {
	if (!event || typeof event !== "object") return [];
	let voci = [];
	if (event.type === "assistant") {
		voci = contentOf(event)
			.filter(item => item?.type === "tool_use")
			.map(item => ({ kind: "tool", text: describeTool(item, ctx) }));
	} else if (event.type === "user") {
		voci = contentOf(event)
			.filter(item => item?.type === "tool_result")
			.map(item => describeResult(item, ctx))
			.filter(Boolean);
	} else if (event.type === "result") {
		voci = [{ kind: "end", text: describeEnd(event) }];
	}
	return voci.map(({ kind, text }) => ({ kind, text: clip(text.trim(), MAX_TEXT) }));
}

/**
 * Annota nome e descrizione di ogni tool chiamato: il nome per dire quale si è
 * visto negare, la descrizione per dire quale sottoagente è finito.
 */
function rememberTools(event, tools) {
	if (event?.type !== "assistant") return;
	for (const item of contentOf(event)) {
		if (item?.type === "tool_use") {
			tools.set(item.id, {
				name: String(item.name),
				description: oneLine(item.input?.description)
			});
		}
	}
}

// shortPath, clip e oneLine servono anche agli altri fornitori (lib/fornitori/codex).
module.exports = { MAX_TEXT, clip, describeEvent, oneLine, rememberTools, shortPath };
