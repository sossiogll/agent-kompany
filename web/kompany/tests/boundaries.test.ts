import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SOURCES = join(import.meta.dirname, "../src");
const IMPORT = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

const files = readdirSync(SOURCES, { recursive: true, encoding: "utf8" })
	.filter(name => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"))
	.map(name => ({ name, text: readFileSync(join(SOURCES, name), "utf8") }));

const importsOf = (text: string) => [...text.matchAll(IMPORT)].map(([, target]) => target);

it("reads the sources and their imports", () => {
	expect(files.length).toBeGreaterThan(15);
	expect(files.flatMap(({ text }) => importsOf(text))).toContain("@shared/ui/Button");
});

it("takes from ai-company's client only its base components and styles", () => {
	const strangers = files.flatMap(({ name, text }) =>
		importsOf(text)
			.filter(target => target.startsWith("@shared/") && !/^@shared\/(ui|styles)\//.test(target))
			.map(target => `${name}: ${target}`)
	);
	expect(strangers).toEqual([]);
});

it("reaches the core only through the client of the contract", () => {
	const strangers = files.filter(({ name, text }) => name !== "contract/client.ts" && /\bfetch\(/.test(text));
	expect(strangers.map(({ name }) => name)).toEqual([]);
});
