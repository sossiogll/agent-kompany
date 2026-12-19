import type { Schema } from "../contract/client";

export type Statute = Schema<"Statute">;
export type Agent = Schema<"Agent">;
export type Phase = Schema<"Phase">;
export type Goal = Schema<"Goal">;
export type Action = Schema<"Action">;
export type Cap = Schema<"Cap">;

type Unset<Model, Keys extends keyof Model> = Omit<Model, Keys> & { [Key in Keys]: Model[Key] | null };

export type DraftCap = Unset<Cap, "max">;
export type DraftAction = Omit<Action, "caps"> & { caps: DraftCap[] };

/**
 * A statute while it is being written: the same document, where a number or a choice nobody has made yet is null. It is
 * sent as it is: the core says what is missing.
 */
export type Draft = Omit<Statute, "budget" | "actions"> & {
	budget: Unset<Schema<"Budget">, "monthly" | "unknown_cost">;
	actions: Record<string, DraftAction>;
};

/** Where the first statute of an organization starts from: nothing is chosen for whoever writes it. */
export const EMPTY: Draft = {
	schema: 1,
	mission: "",
	extensions: {},
	phases: [],
	agents: [],
	actions: {},
	budget: { currency: "", monthly: null, unknown_cost: null },
	approver: "owner",
	goals: []
};

/** One text for equal JSON values, whatever the order of their keys. */
const canonical = (value: unknown): string =>
	JSON.stringify(value, (_, part) =>
		part && typeof part === "object" && !Array.isArray(part)
			? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
			: part
	);

export const sameDocument = (a: Draft, b: Draft) => canonical(a) === canonical(b);

const MAX_ID = 31;

/** An id for something new, from its name: the form the contract asks, and not one of `taken`. */
export function idFrom(name: string, taken: readonly string[]): string {
	const words = name
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+|-+$/g, "");
	const stem = (words || "x").slice(0, MAX_ID).replace(/-+$/, "");
	for (let n = 1; ; n++) {
		const suffix = n === 1 ? "" : `-${n}`;
		const id = stem.slice(0, MAX_ID - suffix.length) + suffix;
		if (!taken.includes(id)) return id;
	}
}

/** A list without order with `item` put in or taken out; sorted, so that the same choices are the same document. */
export const toggled = (list: readonly string[], item: string) =>
	list.includes(item) ? list.filter(other => other !== item) : [...list, item].sort();

export const replaced = <Item extends { id: string }>(list: readonly Item[], next: Item) =>
	list.map(item => (item.id === next.id ? next : item));

export const without = <Value>(record: Record<string, Value>, key: string): Record<string, Value> =>
	Object.fromEntries(Object.entries(record).filter(([other]) => other !== key));

export const toolName = (extension: string, tool: string) => `${extension}.${tool}`;

/** The extension of a tool as a statute names it: the name of an extension holds no dot. */
export const extensionOf = (tool: string) => tool.slice(0, tool.indexOf("."));

/** The agent with a tool put in or taken out of a phase; a phase without tools is not in the document. */
export function withTool(agent: Agent, phase: string, tool: string): Agent {
	const tools = toggled(agent.tools[phase] ?? [], tool);
	return { ...agent, tools: tools.length > 0 ? { ...agent.tools, [phase]: tools } : without(agent.tools, phase) };
}

export const toolsOf = (agent: Agent) => new Set(Object.values(agent.tools).flat());

/** The agents below one in the org chart, at any level. */
export function below(agents: readonly Agent[], id: string): Set<string> {
	const found = new Set<string>();
	const queue = [id];
	while (queue.length > 0) {
		const boss = queue.pop();
		for (const agent of agents)
			if (agent.reports_to === boss && !found.has(agent.id)) {
				found.add(agent.id);
				queue.push(agent.id);
			}
	}
	return found;
}

/**
 * A goal whose parts agree after its person in charge or its audience changed. Only who is in charge measures and is
 * called every week, so without them, or with somebody who does not have the tool, those parts go.
 */
export function settledGoal(goal: Goal, agents: readonly Agent[]): Goal {
	const inAudience = goal.for === "all" || goal.for.includes(goal.responsible ?? "");
	const responsible = agents.find(agent => inAudience && agent.id === goal.responsible);
	const { measure } = goal;
	const measures = measure && responsible?.tools[measure.phase]?.includes(measure.tool);
	return {
		...goal,
		responsible: responsible?.id ?? null,
		measure: measures ? measure : null,
		target: measures ? goal.target : null,
		cadence: responsible ? goal.cadence : { every: "manual" }
	};
}

// Who refers to what: something in use is taken away only after its uses, so nothing else changes in silence.

export const usesOfAgent = (draft: Draft, id: string) => [
	...draft.agents.filter(agent => agent.reports_to === id).map(agent => `${agent.name} risponde a questo agente`),
	...draft.goals
		.filter(goal => goal.responsible === id || (goal.for !== "all" && goal.for.includes(id)))
		.map(goal => `l'obiettivo «${goal.title}» lo riguarda`)
];

export const usesOfPhase = (draft: Draft, id: string) => [
	...draft.agents.filter(agent => agent.tools[id]).map(agent => `${agent.name} ha strumenti in questa fase`),
	...draft.goals.filter(goal => goal.measure?.phase === id).map(goal => `l'obiettivo «${goal.title}» si misura qui`)
];

const usesOfTools = (draft: Draft, used: (tool: string) => boolean) => [
	...draft.agents.filter(agent => [...toolsOf(agent)].some(used)).map(agent => `lo usa ${agent.name}`),
	...draft.goals
		.filter(goal => goal.measure && used(goal.measure.tool))
		.map(goal => `misura l'obiettivo «${goal.title}»`)
];

export const usesOfTool = (draft: Draft, tool: string) => usesOfTools(draft, other => other === tool);

export const usesOfExtension = (draft: Draft, extension: string) =>
	usesOfTools(draft, tool => extensionOf(tool) === extension);

/** The draft without an extension and the rules of its tools. */
export const withoutExtension = (draft: Draft, extension: string): Draft => ({
	...draft,
	extensions: without(draft.extensions, extension),
	actions: Object.fromEntries(Object.entries(draft.actions).filter(([tool]) => extensionOf(tool) !== extension))
});
