import { expect, test } from "@playwright/test";

import { signIn } from "./support";

test("an organization is created, found in the list and opened again at the next visit", async ({ page }) => {
	await signIn(page);
	await page.getByRole("link", { name: "Nuova organizzazione" }).click();
	await page.getByRole("textbox", { name: "Nome" }).fill("Officina");
	await page.getByRole("button", { name: "Crea organizzazione" }).click();
	await expect(page.getByRole("heading", { name: "Officina" })).toBeVisible();
	await page.getByRole("link", { name: "Organizzazioni" }).click();
	await expect(page.getByRole("link", { name: /Officina.*Senza statuto/ })).toBeVisible();
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Officina" })).toBeVisible();
});

test("an address of an organization that does not exist says so", async ({ page }) => {
	await signIn(page);
	for (const id of ["00000000-0000-4000-8000-000000000000", "nonsense"]) {
		await page.goto(`/o/${id}`);
		await expect(page.getByText("Questa organizzazione non esiste.")).toBeVisible();
	}
});
