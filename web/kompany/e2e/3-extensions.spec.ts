import { expect, test } from "@playwright/test";

import { manifest } from "../tests/manifests";
import { signIn } from "./support";

test("a version is registered once, and its content cannot be changed", async ({ page }) => {
	await signIn(page);
	const register = async (text: string) => {
		await page.goto("/estensioni/nuova");
		await page.getByLabel("Testo del manifest").fill(text);
		await page.getByRole("button", { name: "Registra" }).click();
	};
	await register(JSON.stringify(manifest()));
	await expect(page.getByText("Versione registrata.")).toBeVisible();
	await expect(page.getByText("https://api.github.com")).toBeVisible();

	await register(JSON.stringify(manifest()));
	await expect(page.getByText("Questa versione era già registrata, identica.")).toBeVisible();

	await register(JSON.stringify(manifest({ limits: { timeout_seconds: 21, max_response_bytes: 262144 } })));
	await expect(page.getByRole("alert")).toContainText("già registrata con un contenuto diverso");

	await register(JSON.stringify(manifest({ name: "Not A Name" })));
	await expect(page.getByRole("alert")).toContainText("invalid_request");

	await page.getByRole("link", { name: "Estensioni" }).click();
	await expect(page.getByRole("link", { name: /github.*1\.2\.0/ })).toBeVisible();
});
