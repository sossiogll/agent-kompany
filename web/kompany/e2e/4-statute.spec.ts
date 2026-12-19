import { expect, test } from "@playwright/test";

import { signIn } from "./support";

// It uses the extension that 3-extensions registered.
test("a first statute is written, reviewed, approved and then changed", async ({ page }) => {
	await signIn(page);
	await page.goto("/organizzazioni/nuova");
	await page.getByRole("textbox", { name: "Nome" }).fill("Ciclofficina");
	await page.getByRole("button", { name: "Crea organizzazione" }).click();
	await page.getByRole("link", { name: "Scrivi lo statuto" }).click();
	const tab = (name: string) => page.getByLabel("Parti dello statuto").getByRole("link", { name }).click();
	const add = async (label: string, name: string) => {
		await page.getByLabel(label).fill(name);
		await page.getByRole("button", { name: "Aggiungi", exact: true }).click();
	};

	await page.getByRole("textbox", { name: "Testo della missione" }).fill("Ripariamo **biciclette**.");

	await tab("Strumenti");
	await page.getByLabel("Estensione da aggiungere").selectOption("github/1.2.0");
	await page.getByRole("button", { name: "Aggiungi l'estensione" }).click();
	const tool = page.getByRole("group", { name: "github.count_open_issues", exact: true });
	await tool.getByRole("radio", { name: "Con approvazione" }).check();
	await tool.getByText("Tetti e valori ammessi").click();
	await tool.getByRole("button", { name: "Aggiungi un tetto" }).click();
	await tool.getByRole("spinbutton").fill("10");
	await tool.getByLabel(/Valori ammessi di repository/).fill("officina/sito");

	await tab("Fasi");
	await add("Nome della nuova fase", "Consegna");
	await tab("Agenti");
	await add("Nome del nuovo agente", "Meccanico");
	await page.getByRole("textbox", { name: "Modello" }).fill("default");
	await page.getByRole("textbox", { name: "Testo delle istruzioni" }).fill("Ripara.");
	await page.getByRole("checkbox", { name: "github.count_open_issues in Consegna" }).check();

	await tab("Obiettivi");
	await add("Titolo del nuovo obiettivo", "Meno code");
	await page.getByRole("combobox", { name: "Responsabile" }).selectOption("Meccanico");
	await page.getByRole("combobox", { name: "Si misura con" }).selectOption({ index: 1 });
	await page.getByRole("spinbutton", { name: "Traguardo" }).fill("3");
	await page.getByRole("combobox", { name: "Punto della situazione" }).selectOption("mon");

	// The budget is still missing, and the core says where.
	const review = page.getByRole("button", { name: "Rivedi e salva" });
	await review.click();
	await expect(page.getByRole("alert")).toContainText("Budget");
	await tab("Generali");
	await page.getByRole("spinbutton", { name: "Importo mensile" }).fill("50");
	await page.getByRole("textbox", { name: "Valuta" }).fill("eur");
	await page.getByRole("radio", { name: "Il giro si ferma" }).check();
	await review.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("https://api.github.com");
	await dialog.getByRole("button", { name: "Approva e salva" }).click();
	await expect(page.getByText("Approvata la versione 1.")).toBeVisible();
	await expect(page.getByText("Nessuna modifica")).toBeVisible();

	await tab("Strumenti");
	await tool.getByRole("radio", { name: "Libero" }).check();
	await review.click();
	await expect(dialog).toContainText("Allarga i permessi");
	await dialog.getByLabel(/Perché/).fill("Si fida");
	await dialog.getByRole("button", { name: "Approva e salva" }).click();
	await expect(page.getByText("Approvata la versione 2.")).toBeVisible();

	// No runs process here, so the version waits for it.
	await page.getByRole("link", { name: "Segui la messa in funzione" }).click();
	await expect(page.getByRole("region", { name: "Ultima approvata" })).toContainText(/Versione 2.*In attesa/);
	await page.getByRole("link", { name: "Statuto", exact: true }).click();

	await page.getByRole("link", { name: "Versioni approvate" }).click();
	await expect(page.getByRole("link", { name: /Versione 2.*Si fida/ })).toBeVisible();
	await page.getByRole("link", { name: /Versione 1/ }).click();
	await tab("Strumenti");
	await expect(tool.getByRole("radio", { name: "Con approvazione" })).toBeChecked();
	await expect(tool.getByRole("radio", { name: "Con approvazione" })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Togli", exact: false })).toHaveCount(0);
});
