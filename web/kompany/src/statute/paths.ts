import type { Draft } from "./document";
import { CLASSES, GOAL_STATES, labelOf, PERIODS, UNKNOWN_COSTS } from "./labels";

const SECTIONS: Record<string, { one: string; all: string }> = {
	agents: { one: "Agente", all: "Agenti" },
	phases: { one: "Fase", all: "Ordine delle fasi" },
	goals: { one: "Obiettivo", all: "Ordine degli obiettivi" },
	actions: { one: "Strumento", all: "Strumenti" },
	extensions: { one: "Estensione", all: "Estensioni" }
};

const FIELDS: Record<string, string> = {
	mission: "Missione",
	budget: "Budget",
	monthly: "importo mensile",
	currency: "valuta",
	unknown_cost: "costo sconosciuto",
	approver: "Chi approva",
	name: "nome",
	role: "istruzioni",
	model: "modello",
	reports_to: "risponde a",
	tools: "strumenti",
	plan_confirmation: "conferma del piano",
	class: "permesso",
	caps: "tetti",
	arguments: "argomenti",
	one_of: "valori ammessi",
	title: "titolo",
	description: "descrizione",
	deadline: "scadenza",
	target: "traguardo",
	measure: "misura",
	responsible: "responsabile",
	for: "per chi",
	cadence: "cadenza",
	state: "stato"
};

const STEP = /([^.[\]]+)|\[([^\]]+)\]/g;

/**
 * A place in a statute in the words of the pages: `agents[dev].tools[delivery]` is «Agente Sviluppatore › strumenti in
 * Consegna». An element is named by its id, or by its position as the refusals do, and looked up in `documents`. What
 * has no words here keeps the name the core gave it.
 */
export function describePath(path: string, documents: readonly Draft[]): string {
	const steps = [...path.matchAll(STEP)].map(([, field, key]) => ({ field, key }));
	const words: string[] = [];
	for (let n = 0; n < steps.length; n++) {
		const { field, key } = steps[n];
		if (field === undefined) {
			words.push(key);
			continue;
		}
		const next = steps[n + 1]?.key;
		const section = n === 0 ? SECTIONS[field] : undefined;
		if (section) words.push(next === undefined ? section.all : `${section.one} ${nameOf(field, next, documents)}`);
		else if (next !== undefined && field === "tools") words.push(`strumenti in ${nameOf("phases", next, documents)}`);
		else if (next !== undefined && field === "caps") words.push(`tetto ${labelOf(PERIODS, next)}`);
		else if (next !== undefined && field === "arguments") words.push(`argomento ${next}`);
		else {
			words.push(FIELDS[field] ?? field);
			continue;
		}
		if (next !== undefined) n++;
	}
	return words.join(" › ");
}

function nameOf(section: string, key: string, documents: readonly Draft[]): string {
	for (const document of documents) {
		const elements: { id: string; name?: string; title?: string }[] =
			section === "agents" || section === "phases" || section === "goals" ? document[section] : [];
		const found = elements.find(({ id }) => id === key) ?? (/^\d+$/.test(key) ? elements[Number(key)] : undefined);
		if (found) return found.name || found.title || found.id;
	}
	return key;
}

const VALUES: Record<string, readonly (readonly [string, string])[]> = {
	class: CLASSES,
	unknown_cost: UNKNOWN_COSTS,
	state: GOAL_STATES
};

/** The value at a place in a statute, in the words of the pages when they have some for it. */
export function describeValue(path: string, value: unknown, documents: readonly Draft[]): unknown {
	const field = path.slice(path.lastIndexOf(".") + 1);
	if (field === "reports_to") return value === null ? "La direzione" : nameOf("agents", String(value), documents);
	if (field === "responsible" && value !== null) return nameOf("agents", String(value), documents);
	return typeof value === "string" && field in VALUES ? labelOf(VALUES[field], value) : value;
}
