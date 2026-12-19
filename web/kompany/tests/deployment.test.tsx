import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { Deployment } from "../src/deployment/deployment";
import { approved } from "./statutes";
import { ADA, fakeCore, json, open, refused } from "./support";

const ID = "00000000-0000-4000-8000-00000000000a";
const API = `/api/v1/organizations/${ID}`;
const CORE = {
	"GET /api/v1/me": json(ADA),
	[`GET ${API}`]: json({ id: ID, name: "Officina", created_at: "2026-12-19T10:00:00Z", statute_version: 2 }),
	[`GET ${API}/statute/versions/1`]: json(approved(1)),
	[`GET ${API}/statute/versions/2`]: json(approved(2))
};
const deployment = (changes: Partial<Deployment>): Deployment => ({
	version: 2,
	state: "pending",
	error_code: null,
	error_message: null,
	attempts: 0,
	updated_at: "2026-12-19T10:00:00Z",
	next_attempt_at: null,
	in_force_at: null,
	agents: [],
	...changes
});
const IN_FORCE = deployment({
	version: 1,
	state: "in_force",
	in_force_at: "2026-12-19T09:00:00Z",
	agents: [
		{
			agent_id: "dev",
			phase_id: "delivery",
			kagent_name: "k-dev-delivery",
			revision: "r1",
			tools: { free: ["github.get_issue"], approval: [] }
		}
	]
});
const REJECTED = deployment({ state: "rejected", error_code: "model_not_found", error_message: "no such model", attempts: 1 });

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("shows why a version was refused beside the one the agents still run, and asks for it again", async () => {
	const answers: Record<string, Response> = {
		...CORE,
		[`GET ${API}/statute/deployment`]: json({ latest: REJECTED, in_force: IN_FORCE }),
		[`POST ${API}/statute/versions/2/deployment/retry`]: json(deployment({}))
	};
	const calls = fakeCore(answers);
	open(`/o/${ID}/in-funzione`);
	const latest = within(await screen.findByRole("region", { name: "Ultima approvata" }));
	expect(latest.getByText("no such model (model_not_found)")).toBeDefined();
	const running = within(screen.getByRole("region", { name: "Ciò che gli agenti eseguono" }));
	await running.findByText("Sviluppatore");
	expect(running.queryByRole("button", { name: "Riprova" })).toBeNull();

	answers[`GET ${API}/statute/deployment`] = json({ latest: deployment({}), in_force: IN_FORCE });
	fireEvent.click(latest.getByRole("button", { name: "Riprova" }));
	await latest.findByText("In attesa");
	expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
});

it("reads again what is true when the retry is refused", async () => {
	const answers: Record<string, Response> = {
		...CORE,
		[`GET ${API}/statute/deployment`]: json({ latest: REJECTED, in_force: null }),
		[`POST ${API}/statute/versions/2/deployment/retry`]: refused(409, "not_rejected")
	};
	fakeCore(answers);
	open(`/o/${ID}/in-funzione`);
	const retry = await screen.findByRole("button", { name: "Riprova" });
	answers[`GET ${API}/statute/deployment`] = json({ latest: deployment({ state: "applying" }), in_force: null });
	fireEvent.click(retry);
	await screen.findByText("In preparazione");
	expect(screen.getByRole("alert").textContent).toContain("non è rifiutata");
});

it("asks again only while the latest version is on its way", async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const answers: Record<string, Response> = {
		...CORE,
		[`GET ${API}/statute/deployment`]: json({ latest: deployment({}), in_force: null })
	};
	const calls = fakeCore(answers);
	const asked = () => calls.filter(({ path }) => path.endsWith("/statute/deployment")).length;
	open(`/o/${ID}/in-funzione`);
	await screen.findByText("In attesa");
	answers[`GET ${API}/statute/deployment`] = json({ latest: IN_FORCE, in_force: IN_FORCE });
	await vi.advanceTimersByTimeAsync(5_100);
	await waitFor(() => expect(screen.queryByText("In attesa")).toBeNull());
	const then = asked();
	expect(then).toBe(2);
	await vi.advanceTimersByTimeAsync(30_000);
	expect(asked()).toBe(then);
});

it("says so when there is nothing to run", async () => {
	fakeCore({ ...CORE, [`GET ${API}/statute/deployment`]: json({ latest: null, in_force: null }) });
	open(`/o/${ID}/in-funzione`);
	await screen.findByText("Nessuno statuto approvato");
});
