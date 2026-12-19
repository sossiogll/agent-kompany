import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "e2e",
	// One core and one owner for every test: they run in order.
	workers: 1,
	fullyParallel: false,
	reporter: "list",
	use: { baseURL: "http://localhost:5174", locale: "it-IT" }
});
