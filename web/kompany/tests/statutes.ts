import type { Schema } from "../src/contract/client";
import type { Agent, Goal, Statute } from "../src/statute/document";

export const agent = (changes: Partial<Agent> = {}): Agent => ({
	id: "dev",
	name: "Sviluppatore",
	role: "Scrive il codice.",
	reports_to: null,
	model: "default",
	tools: { delivery: ["github.get_issue"] },
	...changes
});

export const goal = (changes: Partial<Goal> = {}): Goal => ({
	id: "bugs",
	title: "Meno difetti",
	description: "",
	deadline: null,
	for: ["dev"],
	responsible: "dev",
	measure: { phase: "delivery", tool: "github.get_issue" },
	target: { max: 5 },
	cadence: { every: "week", day: "mon" },
	state: "active",
	...changes
});

/** A statute whose parts refer to each other; `changes` replace whole fields. */
export const statute = (changes: Partial<Statute> = {}): Statute => ({
	schema: 1,
	mission: "Ripariamo biciclette.",
	extensions: { github: "1.2.0" },
	phases: [{ id: "delivery", name: "Consegna", plan_confirmation: false }],
	agents: [agent()],
	actions: { "github.get_issue": { class: "free", caps: [], arguments: {} } },
	budget: { currency: "EUR", monthly: 100, unknown_cost: "stop" },
	approver: "owner",
	goals: [goal()],
	...changes
});

export const approved = (version = 1, document = statute()): Schema<"StatuteVersion"> => ({
	version,
	document,
	document_hash: "d".repeat(64),
	proposal_number: version,
	reason: "",
	approved_at: "2026-12-19T10:00:00Z",
	approved_by: "00000000-0000-4000-8000-000000000001"
});
