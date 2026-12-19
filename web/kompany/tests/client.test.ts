import { afterEach, expect, it, vi } from "vitest";

import { ApiFailure, call, client } from "../src/contract/client";
import { messageOf } from "../src/contract/messages";
import { ADA, json, refused } from "./support";

afterEach(() => vi.unstubAllGlobals());

const failureOf = async (answer: () => Promise<Response>) => {
	vi.stubGlobal("fetch", answer);
	return call(client.GET("/api/v1/me")).then(
		() => {
			throw new Error("the call went through");
		},
		(failure: ApiFailure) => failure
	);
};

it("gives the data of an answer", async () => {
	vi.stubGlobal("fetch", async () => json(ADA));
	expect(await call(client.GET("/api/v1/me"))).toEqual(ADA);
});

it("gives a refusal its code, its path and how long to wait", async () => {
	const body = { error: { code: "invalid_value", message: "too long", path: "agents[dev].name" } };
	const failure = await failureOf(async () => json(body, 422, { "Retry-After": "90" }));
	expect(failure).toMatchObject({ ...body.error, status: 422, retryAfter: 90 });
});

it("tells a core that does not answer from one that refuses", async () => {
	const offline = async () => {
		throw new TypeError("Failed to fetch");
	};
	expect(await failureOf(offline)).toMatchObject({ code: "unreachable", status: null });
	const proxy = async () => new Response("<h1>Bad Gateway</h1>", { status: 502 });
	expect(await failureOf(proxy)).toMatchObject({ code: "unreachable", status: 502 });
	const stranger = async () => new Response("no", { status: 404 });
	expect(await failureOf(stranger)).toMatchObject({ code: "unexpected_response", status: 404 });
});

it("says the core's own words and the code for a refusal it has no text for", async () => {
	const failure = await failureOf(async () => refused(409, "brand_new", "something new"));
	expect(messageOf(failure)).toBe("something new (brand_new)");
});

it.each([
	["1", "1 secondo"],
	["59", "59 secondi"],
	["60", "1 minuto"],
	["61", "2 minuti"]
])("says how long to wait after %s seconds", async (seconds, words) => {
	const failure = await failureOf(async () => refused(429, "login_locked", "", { "Retry-After": seconds }));
	expect(messageOf(failure)).toBe(`Troppi tentativi di accesso falliti. Riprova tra ${words}.`);
});
