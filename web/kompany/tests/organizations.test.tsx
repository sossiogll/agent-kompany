import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { lastOrganization } from "../src/organizations/organizations";
import { ADA, fakeCore, json, open, refused } from "./support";

const ACME = { id: "o1", name: "Acme", created_at: "2026-12-19T10:00:00Z", statute_version: null };
const BETA = { ...ACME, id: "o2", name: "Beta", statute_version: 3 };
const ME = { "GET /api/v1/me": json(ADA) };

beforeEach(() => localStorage.clear());
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("lists the organizations a page at a time, without hiding that there are more", async () => {
	fakeCore({
		...ME,
		"GET /api/v1/organizations": json({ items: [ACME], next: "o1" }),
		"GET /api/v1/organizations?after=o1": json({ items: [BETA], next: null })
	});
	open("/");
	await screen.findByText("Acme");
	expect(screen.queryByText("Beta")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Mostra altre" }));
	await screen.findByText("Beta");
	expect(screen.getByText("Statuto, versione 3")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Mostra altre" })).toBeNull();
});

it("creates an organization, opens it and starts from it the next time", async () => {
	const calls = fakeCore({
		...ME,
		"GET /api/v1/organizations": json({ items: [], next: null }),
		"POST /api/v1/organizations": json(ACME, 201),
		"GET /api/v1/organizations/o1": json(ACME)
	});
	open("/organizzazioni/nuova");
	fireEvent.change(await screen.findByRole("textbox", { name: "Nome" }), { target: { value: " Acme " } });
	fireEvent.click(screen.getByRole("button", { name: "Crea organizzazione" }));
	await screen.findByRole("heading", { name: "Acme" });
	expect(calls.find(({ method }) => method === "POST")?.body).toEqual({ name: "Acme" });
	expect(lastOrganization.read()).toBe("o1");
});

it("forgets an organization that is not there any more", async () => {
	lastOrganization.remember("gone");
	fakeCore({
		...ME,
		"GET /api/v1/organizations": json({ items: [], next: null }),
		"GET /api/v1/organizations/gone": refused(404, "unknown_organization")
	});
	open("/");
	await screen.findByText("Questa organizzazione non esiste.");
	expect(lastOrganization.read()).toBeNull();
});
