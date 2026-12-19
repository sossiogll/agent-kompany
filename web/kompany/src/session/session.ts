import {
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
	type QueryClient
} from "@tanstack/react-query";

import { ApiFailure, call, client, type Schema } from "../contract/client";

export type Account = Schema<"AccountOut">;

const accountQuery = queryOptions({
	queryKey: ["account"],
	// Nobody signed in is an answer, not a failure.
	queryFn: async (): Promise<Account | null> => {
		try {
			return await call(client.GET("/api/v1/me"));
		} catch (failure) {
			if (failure instanceof ApiFailure && failure.code === "not_authenticated") return null;
			throw failure;
		}
	},
	staleTime: Infinity
});

/** Who is signed in: null when nobody is. */
export const useAccount = () => useQuery(accountQuery);

/** Nobody is signed in any more: what the last person read leaves the page with them. */
export function signedOut(queries: QueryClient) {
	queries.setQueryData(accountQuery.queryKey, null);
	queries.removeQueries({ predicate: query => query.queryKey[0] !== accountQuery.queryKey[0] });
}

const setupQuery = queryOptions({
	queryKey: ["setup"],
	queryFn: () => call(client.GET("/api/v1/setup"))
});

/** Whether the installation already has its owner. */
export const useSetupState = () => useQuery(setupQuery);

interface Credentials {
	email: string;
	password: string;
}

const signIn = async ({ email, password }: Credentials) =>
	call(client.POST("/api/v1/sessions", { body: { email, password, transport: "cookie" } }));

export function useSignIn() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: signIn,
		onSuccess: session => queries.setQueryData(accountQuery.queryKey, session.account)
	});
}

export function useCreateOwner() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (body: Schema<"SetupRequest">) => call(client.POST("/api/v1/setup", { body })),
		onSettled: () => queries.invalidateQueries(setupQuery)
	});
}

/** Closes this session, or with `everywhere` all those of the account. */
export function useSignOut() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({ everywhere }: { everywhere: boolean }) =>
			call(everywhere ? client.DELETE("/api/v1/sessions") : client.DELETE("/api/v1/sessions/current")),
		onSuccess: () => signedOut(queries)
	});
}
