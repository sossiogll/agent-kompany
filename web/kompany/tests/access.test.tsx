import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ADA, fakeCore, json, open, refused } from "./support";

const SIGNED_OUT = { "GET /api/v1/me": refused(401, "not_authenticated"), "GET /api/v1/setup": json({ owner_exists: true }) };
const NONE = json({ items: [], next: null });

beforeEach(() => localStorage.clear());
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const write = (label: string, value: string) =>
	fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("asks to sign in and then goes back to the page that was asked for", async () => {
	const calls = fakeCore({
		...SIGNED_OUT,
		"POST /api/v1/sessions": json({ account: ADA, expires_at: "2027-01-01T00:00:00Z" }, 201),
		"GET /api/v1/organizations": NONE
	});
	open("/account");
	await screen.findByRole("heading", { name: "Accedi" });
	write("Email", ADA.email);
	write("Password", "a long password");
	press("Accedi");
	await screen.findByRole("heading", { name: "Account" });
	expect(calls.find(({ method }) => method === "POST")?.body).toEqual({
		email: ADA.email,
		password: "a long password",
		transport: "cookie"
	});
});

it("says why the core refused to sign in", async () => {
	fakeCore({ ...SIGNED_OUT, "POST /api/v1/sessions": refused(429, "login_locked", "", { "Retry-After": "900" }) });
	open("/entra");
	write("Email", ADA.email);
	write("Password", "wrong");
	press("Accedi");
	expect((await screen.findByRole("alert")).textContent).toBe(
		"Troppi tentativi di accesso falliti. Riprova tra 15 minuti."
	);
});

it("does not take a core that does not answer for nobody signed in", async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
	vi.stubGlobal("fetch", async () => new Response("", { status: 502 }));
	open("/account");
	expect((await screen.findByRole("alert", {}, { timeout: 10_000 })).textContent).toContain("Il server non risponde");
	expect(screen.queryByRole("heading", { name: "Accedi" })).toBeNull();
	vi.useRealTimers();
});

it("creates the owner with the code and signs them in", async () => {
	const calls = fakeCore({
		...SIGNED_OUT,
		"GET /api/v1/setup": json({ owner_exists: false }),
		"POST /api/v1/setup": json(ADA, 201),
		"POST /api/v1/sessions": json({ account: ADA, expires_at: "2027-01-01T00:00:00Z" }, 201),
		"GET /api/v1/organizations": NONE
	});
	open("/crea-proprietario");
	await screen.findByLabelText(/^Codice/);
	write("Codice", "the-code");
	write("Nome", ADA.name);
	write("Email", ADA.email);
	write("Password", "a long password");
	press("Crea il proprietario");
	await screen.findByText("Nessuna organizzazione");
	expect(calls.filter(({ method }) => method === "POST").map(({ path }) => path)).toEqual([
		"/api/v1/setup",
		"/api/v1/sessions"
	]);
});

it("leaves nothing of the person on the page when the session ends", async () => {
	const answers: Parameters<typeof fakeCore>[0] = {
		...SIGNED_OUT,
		"GET /api/v1/me": json(ADA),
		"GET /api/v1/organizations": json({
			items: [{ id: "o1", name: "Acme", created_at: "2026-12-19T10:00:00Z", statute_version: null }],
			next: "o1"
		}),
		"GET /api/v1/organizations?after=o1": refused(401, "not_authenticated")
	};
	fakeCore(answers);
	open("/organizzazioni");
	await screen.findByText("Acme");
	press("Mostra altre");
	await screen.findByRole("heading", { name: "Accedi" });
	expect(screen.queryByText("Acme")).toBeNull();
});

it("stays signed in, and says so, when the core does not close the session", async () => {
	fakeCore({
		"GET /api/v1/me": json(ADA),
		"GET /api/v1/organizations": NONE,
		"DELETE /api/v1/sessions/current": refused(500, "internal_error")
	});
	open("/account");
	await screen.findByRole("heading", { name: "Account" });
	press("Esci");
	await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Il server ha avuto un errore interno."));
	expect(screen.getByRole("heading", { name: "Account" })).toBeDefined();
});
