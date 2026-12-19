import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { manifest, registered } from "./manifests";
import { ADA, fakeCore, json, open, refused } from "./support";

const CORE = {
	"GET /api/v1/me": json(ADA),
	"GET /api/v1/extensions": json({ items: [], next: null })
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

async function register(text: string) {
	open("/estensioni/nuova");
	fireEvent.change(await screen.findByLabelText("Testo del manifest"), { target: { value: text } });
	fireEvent.click(screen.getByRole("button", { name: "Registra" }));
}

it("sends the manifest as it is written and shows what the version can do", async () => {
	const calls = fakeCore({ ...CORE, "POST /api/v1/extensions": json(registered(), 201) });
	await register(JSON.stringify(manifest()));
	await screen.findByText("Versione registrata.");
	expect(calls.find(({ method }) => method === "POST")?.body).toEqual(manifest());
	for (const shown of ["get_issue", "count_open_issues", "https://api.github.com", "token"])
		expect(screen.getByText(shown)).toBeDefined();
});

it("tells a version that was already there from a new one", async () => {
	fakeCore({ ...CORE, "POST /api/v1/extensions": json(registered(), 200) });
	await register(JSON.stringify(manifest()));
	await screen.findByText("Questa versione era già registrata, identica.");
});

it("does not send a text that is not JSON", async () => {
	const calls = fakeCore(CORE);
	await register("{ not json");
	expect((await screen.findByRole("alert")).textContent).toContain("Il testo non è JSON");
	expect(calls.some(({ method }) => method === "POST")).toBe(false);
});

it("leaves the judgement of the manifest to the core", async () => {
	fakeCore({ ...CORE, "POST /api/v1/extensions": refused(422, "invalid_origin", "the origin is not valid") });
	await register("{}");
	expect((await screen.findByRole("alert")).textContent).toBe("the origin is not valid (invalid_origin)");
});

it("goes through the pages of the catalog from the last version read", async () => {
	const row = (version: string) => ({
		name: "github",
		version,
		content_hash: "f".repeat(64),
		registered_at: "2026-12-19T10:00:00Z"
	});
	fakeCore({
		...CORE,
		"GET /api/v1/extensions": json({ items: [row("1.1.0")], next: "github/1.1.0" }),
		"GET /api/v1/extensions?after=github%2F1.1.0": json({ items: [row("1.2.0")], next: null })
	});
	open("/estensioni");
	await screen.findByText("1.1.0");
	fireEvent.click(screen.getByRole("button", { name: "Mostra altre" }));
	await screen.findByText("1.2.0");
});
