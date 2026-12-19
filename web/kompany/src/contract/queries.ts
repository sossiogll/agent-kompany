import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import { ApiFailure, UNREACHABLE } from "./client";

const MAX_RETRIES = 2;

/** The cache of what the core answered. `onSignedOut` is called whenever an answer says the session is over. */
export function createQueryClient(onSignedOut: (queries: QueryClient) => void): QueryClient {
	const onError = (failure: unknown) => {
		if (failure instanceof ApiFailure && failure.code === "not_authenticated") onSignedOut(queries);
	};
	const queries = new QueryClient({
		queryCache: new QueryCache({ onError }),
		mutationCache: new MutationCache({ onError }),
		defaultOptions: {
			queries: {
				// A refusal does not change by asking again; a server that does not answer may be back.
				retry: (count, failure) =>
					count < MAX_RETRIES && failure instanceof ApiFailure && failure.code === UNREACHABLE
			}
		}
	});
	return queries;
}
