import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

export const OWNER = { name: "Ada Rossi", email: "ada@example.com", password: "only-for-these-tests" };

/** The code the core printed at its start, as whoever installs it reads it. */
export function setupCode(): string {
	const found = /setup with code (\S+)/.exec(readFileSync("/output/api.log", "utf8"));
	if (!found) throw new Error("the core printed no setup code");
	return found[1];
}

export async function signIn(page: Page) {
	await page.goto("/entra");
	await page.getByLabel("Email").fill(OWNER.email);
	await page.getByLabel("Password").fill(OWNER.password);
	await page.getByRole("button", { name: "Accedi" }).click();
	await expect(page.getByRole("heading", { name: "Accedi" })).toBeHidden();
}
