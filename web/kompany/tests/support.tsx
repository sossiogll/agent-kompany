import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";

import App from "../src/App";
import { createQueryClient } from "../src/contract/queries";
import { signedOut } from "../src/session/session";

export interface Call {
	method: string;
	path: string;
	body: unknown;
}

type Answer = Response | ((call: Call) => Response);

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export const refused = (status: number, code: string, message = code, headers = {}) =>
	json({ error: { code, message } }, status, headers);

export const ADA = { id: "a1", name: "Ada", email: "ada@example.com", role: "owner" };

/**
 * A core that answers by `"METHOD /path"`, query included. What is not listed fails the call, so a test names every
 * question the page asks. The answers can be changed while the test runs; the calls are returned in order.
 */
export function fakeCore(answers: Record<string, Answer>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal("fetch", async (request: Request) => {
		const { pathname, search } = new URL(request.url);
		const text = await request.text();
		const made = { method: request.method, path: pathname + search, body: text ? JSON.parse(text) : undefined };
		calls.push(made);
		const answer = answers[`${made.method} ${made.path}`];
		if (!answer) return refused(418, "not_expected", `${made.method} ${made.path}`);
		return typeof answer === "function" ? answer(made) : answer.clone();
	});
	return calls;
}

/** The whole app at an address. */
export function open(path: string) {
	return render(
		<QueryClientProvider client={createQueryClient(signedOut)}>
			<MemoryRouter initialEntries={[path]}>
				<App />
			</MemoryRouter>
		</QueryClientProvider>
	);
}
