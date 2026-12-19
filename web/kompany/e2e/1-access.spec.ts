import { expect, test } from "@playwright/test";

import { OWNER, setupCode, signIn } from "./support";

test("the owner is created with the printed code and only with it", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("link", { name: "Crealo" }).click();
	await page.getByLabel("Codice di avvio").fill("not-the-code");
	await page.getByLabel("Nome").fill(OWNER.name);
	await page.getByLabel("Email").fill(OWNER.email);
	await page.getByLabel("Password").fill(OWNER.password);
	const create = page.getByRole("button", { name: "Crea il proprietario" });
	await create.click();
	await expect(page.getByRole("alert")).toContainText("Questo codice non vale");
	await page.getByLabel("Codice di avvio").fill(setupCode());
	await create.click();
	await expect(page.getByText("Nessuna organizzazione")).toBeVisible();
	await expect(page.getByText(OWNER.name)).toBeVisible();
});

test("a wrong password is refused and the right one opens the page that was asked for", async ({ page }) => {
	await page.goto("/account");
	await page.getByLabel("Email").fill(OWNER.email);
	await page.getByLabel("Password").fill("wrong");
	await page.getByRole("button", { name: "Accedi" }).click();
	await expect(page.getByRole("alert")).toHaveText("Email o password non corretti.");
	await page.getByLabel("Password").fill(OWNER.password);
	await page.getByRole("button", { name: "Accedi" }).click();
	await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
	await page.reload();
	await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
});

test("closing every session ends the ones of the other browsers too", async ({ page, browser }) => {
	const other = await (await browser.newContext()).newPage();
	await signIn(other);
	await signIn(page);
	await page.goto("/account");
	await page.getByRole("button", { name: "Chiudi tutte le sessioni" }).click();
	await expect(page.getByRole("heading", { name: "Accedi" })).toBeVisible();
	await other.reload();
	await expect(other.getByRole("heading", { name: "Accedi" })).toBeVisible();
});
