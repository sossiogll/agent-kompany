import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { registered } from "./manifests";
import { agent, approved, goal, statute } from "./statutes";
import { ADA, fakeCore, json, open, refused } from "./support";

const ID = "00000000-0000-4000-8000-00000000000a";
const API = `/api/v1/organizations/${ID}`;
const ORGANIZATION = { id: ID, name: "Officina", created_at: "2026-12-19T10:00:00Z", statute_version: 1 };
const CORE = {
	"GET /api/v1/me": json(ADA),
	"GET /api/v1/organizations": json({ items: [ORGANIZATION], next: null }),
	[`GET ${API}`]: json(ORGANIZATION),
	[`GET ${API}/statute`]: json(approved()),
	"GET /api/v1/extensions": json({ items: [], next: null }),
	"GET /api/v1/extensions/github/versions/1.2.0": json(registered())
};
const CHANGED = { path: "mission", kind: "changed", before: "Ripariamo biciclette.", after: "Nuova", widens: false };
const CHANGES = {
	base_version: 1,
	changes: [CHANGED, { path: "actions[github.get_issue].class", kind: "changed", before: "approval", after: "free", widens: true }],
	extensions: []
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

async function writeMission(text: string) {
	open(`/o/${ID}/statuto`);
	fireEvent.change(await screen.findByRole("textbox", { name: "Testo della missione" }), { target: { value: text } });
}

const review = () => fireEvent.click(screen.getByRole("button", { name: "Rivedi e salva" }));

it("saves only after showing what the core says would change, from the version that was read", async () => {
	const calls = fakeCore({
		...CORE,
		[`POST ${API}/statute/changes`]: json(CHANGES),
		[`PUT ${API}/statute`]: json(approved(2, statute({ mission: "Nuova" })))
	});
	await writeMission("Nuova");
	review();
	const dialog = within(await screen.findByRole("dialog"));
	const rows = dialog.getAllByRole("listitem");
	expect(rows[0].textContent).toContain("Allarga i permessi");
	expect(rows[1].textContent).toContain("Missione");
	expect(calls.some(({ method }) => method === "PUT")).toBe(false);

	fireEvent.change(dialog.getByLabelText(/Perché/), { target: { value: "Si cambia" } });
	fireEvent.click(dialog.getByRole("button", { name: "Approva e salva" }));
	await screen.findByText(/Approvata la versione 2\./);
	expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({
		document: statute({ mission: "Nuova" }),
		base_version: 1,
		reason: "Si cambia"
	});
});

it("keeps one draft while the person goes from a part to another", async () => {
	fakeCore(CORE);
	await writeMission("Nuova");
	fireEvent.click(screen.getByRole("link", { name: "Fasi" }));
	await screen.findByDisplayValue("Consegna");
	fireEvent.click(screen.getByRole("link", { name: "Organizzazioni" }));
	fireEvent.click(await screen.findByRole("link", { name: /Officina/ }));
	fireEvent.click(await screen.findByRole("link", { name: "Statuto" }));
	await screen.findByDisplayValue("Nuova");
	fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
	await screen.findByDisplayValue("Ripariamo biciclette.");
});

it("says where a document was refused, in the words of the page", async () => {
	fakeCore({
		...CORE,
		[`POST ${API}/statute/changes`]: json(
			{ error: { code: "invalid_document", message: "agents[0].model is empty", path: "agents[0].model" } },
			422
		)
	});
	await writeMission("Nuova");
	review();
	expect((await screen.findByRole("alert")).textContent).toContain("Agente Sviluppatore › modello");
});

it("keeps the draft when another version was approved in the meantime", async () => {
	fakeCore({
		...CORE,
		[`POST ${API}/statute/changes`]: json(CHANGES),
		[`PUT ${API}/statute`]: refused(409, "stale_proposal")
	});
	await writeMission("Nuova");
	review();
	const dialog = within(await screen.findByRole("dialog"));
	fireEvent.click(dialog.getByRole("button", { name: "Approva e salva" }));
	expect((await dialog.findByRole("alert")).textContent).toContain("è stata approvata un'altra versione");
	fireEvent.click(dialog.getByRole("button", { name: "Torna a modificare" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByDisplayValue("Nuova")).toBeDefined();
});

it("starts an organization without a statute from a document where nothing is chosen", async () => {
	const calls = fakeCore({
		...CORE,
		[`GET ${API}/statute`]: refused(404, "no_statute"),
		[`POST ${API}/statute/changes`]: refused(422, "invalid_document")
	});
	open(`/o/${ID}/statuto/fasi`);
	fireEvent.change(await screen.findByLabelText("Nome della nuova fase"), { target: { value: "Analisi" } });
	fireEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
	review();
	await screen.findByRole("alert");
	const sent = calls.find(({ method }) => method === "POST")?.body as { document: unknown };
	expect(sent.document).toMatchObject({
		phases: [{ id: "analisi", name: "Analisi", plan_confirmation: false }],
		budget: { currency: "", monthly: null, unknown_cost: null },
		agents: []
	});
});

it("does not take away what is still in use", async () => {
	fakeCore(CORE);
	open(`/o/${ID}/statuto/fasi`);
	const remove = await screen.findByRole<HTMLButtonElement>("button", { name: "Togli la fase Consegna" });
	expect(remove.disabled).toBe(true);
	expect(screen.getByText(/Sviluppatore ha strumenti in questa fase/)).toBeDefined();
});

it("keeps the type of the values an argument may have", async () => {
	const calls = fakeCore({ ...CORE, [`POST ${API}/statute/changes`]: json(CHANGES) });
	open(`/o/${ID}/statuto/strumenti`);
	const values = async (parameter: string, text: string) =>
		fireEvent.change(await screen.findByLabelText(`Valori ammessi di ${parameter} per github.get_issue`), {
			target: { value: text }
		});
	await values("repository", "officina/sito\n42");
	await values("number", "7\n{");
	expect(screen.getByText(/non è JSON/)).toBeDefined();
	await values("number", "7\n8");
	review();
	await screen.findByRole("dialog");
	const sent = calls.find(({ method }) => method === "POST")?.body as { document: ReturnType<typeof statute> };
	expect(sent.document.actions["github.get_issue"].arguments).toEqual({
		repository: { one_of: ["officina/sito", "42"] },
		number: { one_of: [7, 8] }
	});
});

it("shows an approved version with nothing that can change it", async () => {
	fakeCore({ ...CORE, [`GET ${API}/statute/versions/1`]: json(approved()) });
	open(`/o/${ID}/statuto/versioni/1/agenti/dev`);
	const name = await screen.findByLabelText("Nome dell'agente");
	expect(name.matches(":disabled") || name.closest("fieldset")?.disabled).toBe(true);
	expect(screen.queryByRole("button", { name: "Rivedi e salva" })).toBeNull();
	expect(screen.getByText("Scrive il codice.").tagName).toBe("P");
});

it("shows who an agent decides for, and the goals of each in the org chart", async () => {
	const agents = [agent(), agent({ id: "qa", name: "Collaudo", reports_to: "dev", tools: {} })];
	fakeCore({ ...CORE, [`GET ${API}/statute`]: json(approved(1, statute({ agents, goals: [goal({ for: "all" })] }))) });
	open(`/o/${ID}/statuto/agenti`);
	const chart = within(await screen.findByRole("region", { name: "Organigramma" }));
	const boss = chart.getByRole("link", { name: /Sviluppatore/ });
	expect(boss.textContent).toContain("Responsabile di: Meno difettial più 5 · ogni lunedì");
	const report = chart.getByRole("link", { name: /Collaudo/ });
	expect(report.textContent).toContain("Meno difetti");
	expect(report.textContent).not.toContain("Responsabile di");
	fireEvent.click(boss);
	const decides = await screen.findByText(/Decide per:/);
	expect(within(decides).getByRole("link", { name: "Collaudo" })).toBeDefined();
});
