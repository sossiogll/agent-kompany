import { expect, it } from "vitest";

import {
	below,
	idFrom,
	sameDocument,
	settledGoal,
	usesOfAgent,
	usesOfExtension,
	usesOfPhase,
	withoutExtension,
	withTool
} from "../src/statute/document";
import { describePath, describeValue } from "../src/statute/paths";
import { agent, goal, statute } from "./statutes";

it("makes ids in the form of the contract, and never one that is taken", () => {
	const form = /^[a-z][a-z0-9-]{0,30}$/;
	const long = "Responsabile della qualità e delle consegne";
	const taken: string[] = [];
	for (const name of ["Perché no?", "42 gradi", "!!!", "研究", long, long, long]) {
		const id = idFrom(name, taken);
		expect(id).toMatch(form);
		expect(taken).not.toContain(id);
		taken.push(id);
	}
	expect(taken.slice(0, 2)).toEqual(["perche-no", "gradi"]);
});

it("tells two documents apart by their values and not by the order of their keys", () => {
	const { mission, ...rest } = statute();
	expect(sameDocument(statute(), { ...rest, mission })).toBe(true);
	expect(sameDocument(statute(), statute({ mission: "Altro" }))).toBe(false);
});

it("leaves no phase without tools in an agent", () => {
	const without = withTool(agent(), "delivery", "github.get_issue");
	expect(without.tools).toEqual({});
	expect(withTool(without, "delivery", "github.get_issue")).toEqual(agent());
});

it("finds who is below an agent at any level, and ends on a cycle", () => {
	const chain = [
		agent({ id: "a", reports_to: "c" }),
		agent({ id: "b", reports_to: "a" }),
		agent({ id: "c", reports_to: "b" }),
		agent({ id: "d" })
	];
	expect([...below(chain, "a")].sort()).toEqual(["a", "b", "c"]);
});

it("takes away from a goal what only its person in charge could do", () => {
	const agents = [agent(), agent({ id: "qa", tools: {} })];
	expect(settledGoal(goal(), agents)).toEqual(goal());
	const bare = { measure: null, target: null };
	expect(settledGoal(goal({ responsible: "qa", for: "all" }), agents)).toEqual(
		goal({ responsible: "qa", for: "all", ...bare })
	);
	expect(settledGoal(goal({ for: ["qa"] }), agents)).toEqual(
		goal({ for: ["qa"], responsible: null, cadence: { every: "manual" }, ...bare })
	);
});

it("names every use of what is about to be taken away", () => {
	const draft = statute({ agents: [agent(), agent({ id: "qa", name: "Collaudo", reports_to: "dev", tools: {} })] });
	expect(usesOfAgent(draft, "dev")).toEqual([
		"Collaudo risponde a questo agente",
		"l'obiettivo «Meno difetti» lo riguarda"
	]);
	expect(usesOfAgent(draft, "qa")).toEqual([]);
	expect(usesOfPhase(draft, "delivery")).toHaveLength(2);
	expect(usesOfExtension(draft, "github")).toHaveLength(2);
	expect(usesOfExtension(draft, "git")).toEqual([]);
});

it("takes an extension away with the rules of its tools and no others", () => {
	const rule = statute().actions["github.get_issue"];
	const draft = statute({
		extensions: { github: "1.2.0", git: "1.0.0" },
		actions: { "github.get_issue": rule, "git.log": rule }
	});
	const left = withoutExtension(draft, "git");
	expect(left.extensions).toEqual({ github: "1.2.0" });
	expect(Object.keys(left.actions)).toEqual(["github.get_issue"]);
});

it.each([
	["agents[dev].tools[delivery]", "Agente Sviluppatore › strumenti in Consegna"],
	["actions[github.get_issue].caps[day]", "Strumento github.get_issue › tetto al giorno"],
	["budget.monthly", "Budget › importo mensile"],
	["phases", "Ordine delle fasi"],
	["goals[0].title", "Obiettivo Meno difetti › titolo"],
	["agents[gone].model", "Agente gone › modello"],
	["something.new", "something › new"]
])("says where %s is", (path, words) => {
	expect(describePath(path, [statute()])).toBe(words);
});

it.each([
	["actions[github.get_issue].class", "approval", "Con approvazione"],
	["agents[qa].reports_to", "dev", "Sviluppatore"],
	["agents[qa].reports_to", null, "La direzione"],
	["mission", "free", "free"],
	["budget.monthly", 100, 100]
])("says the value of %s in the words of the pages", (path, value, words) => {
	expect(describeValue(path, value, [statute()])).toBe(words);
});
