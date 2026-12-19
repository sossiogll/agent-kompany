import createClient from "openapi-fetch";

import type { components, paths } from "./schema";

/** A model of the contract by its name: `Schema<"Organization">`. */
export type Schema<Name extends keyof components["schemas"]> = components["schemas"][Name];

/** The codes this client gives to what is not an answer of the core. */
export const UNREACHABLE = "unreachable";
export const UNEXPECTED = "unexpected_response";

/** A refusal of the core, or the lack of an answer: `code` is stable, `message` is the core's own words. */
export class ApiFailure extends Error {
	readonly code: string;
	readonly status: number | null;
	/** Where in a statute the refusal is. */
	readonly path: string | null;
	/** Seconds to wait before another attempt, when the core says so. */
	readonly retryAfter: number | null;

	constructor(
		code: string,
		message: string,
		{
			status = null,
			path = null,
			retryAfter = null
		}: { status?: number | null; path?: string | null; retryAfter?: number | null } = {}
	) {
		super(message);
		this.name = "ApiFailure";
		this.code = code;
		this.status = status;
		this.path = path;
		this.retryAfter = retryAfter;
	}
}

// `fetch` is looked up at every call, so that a test can stand in for the network.
export const client = createClient<paths>({ fetch: request => globalThis.fetch(request) });

/** The data of an answer; every other outcome is thrown as an `ApiFailure`. */
export async function call<Data>(
	request: Promise<{ data?: Data; error?: unknown; response: Response }>
): Promise<Data> {
	let answer;
	try {
		answer = await request;
	} catch (failure) {
		throw new ApiFailure(UNREACHABLE, failure instanceof Error ? failure.message : String(failure));
	}
	if (!answer.response.ok) throw refusal(answer.error, answer.response);
	return answer.data as Data;
}

function refusal(body: unknown, response: Response): ApiFailure {
	const { status } = response;
	const seconds = Number(response.headers.get("Retry-After"));
	const retryAfter = Number.isInteger(seconds) && seconds > 0 ? seconds : null;
	if (isErrorResponse(body))
		return new ApiFailure(body.error.code, body.error.message, {
			status,
			path: body.error.path ?? null,
			retryAfter
		});
	// The core always explains itself: an answer without its form comes from a proxy that did not reach it.
	const code = status >= 500 ? UNREACHABLE : UNEXPECTED;
	return new ApiFailure(code, `HTTP ${status}`, { status, retryAfter });
}

function isErrorResponse(body: unknown): body is Schema<"ErrorResponse"> {
	const error = (body as { error?: Partial<Schema<"ErrorBody">> } | null | undefined)?.error;
	return typeof error?.code === "string" && typeof error.message === "string";
}
