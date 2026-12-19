import {
	infiniteQueryOptions,
	queryOptions,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient
} from "@tanstack/react-query";

import { call, client, type Schema } from "../contract/client";

export type ExtensionVersion = Schema<"ExtensionVersionSummary">;
export type RegisteredExtension = Schema<"RegisteredExtension">;
export type Manifest = Schema<"ExtensionManifest">;

const EXTENSIONS = "extensions";

const catalogQuery = infiniteQueryOptions({
	queryKey: [EXTENSIONS, "list"],
	queryFn: ({ pageParam }) =>
		call(client.GET("/api/v1/extensions", { params: { query: pageParam ? { after: pageParam } : {} } })),
	initialPageParam: null as string | null,
	getNextPageParam: page => page.next
});

/** The registered versions, a page of them at a time, ordered by extension. */
export const useCatalog = () => useInfiniteQuery(catalogQuery);

export const extensionQuery = (extension: string, version: string) =>
	queryOptions({
		queryKey: [EXTENSIONS, "one", extension, version],
		queryFn: () =>
			call(
				client.GET("/api/v1/extensions/{extension}/versions/{version}", {
					params: { path: { extension, version } }
				})
			),
		// A registered version never changes.
		staleTime: Infinity
	});

export const useExtension = (extension: string, version: string) => useQuery(extensionQuery(extension, version));

/** Registers a manifest; `created` is false when the same one was already there. */
export function useRegisterExtension() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: async (manifest: Manifest) => {
			const answer = client.POST("/api/v1/extensions", { body: manifest });
			const registered = await call(answer);
			return { registered, created: (await answer).response.status === 201 };
		},
		onSuccess: ({ registered }) => {
			const { name, version } = registered.manifest;
			queries.setQueryData(extensionQuery(name, version).queryKey, registered);
			return queries.invalidateQueries(catalogQuery);
		}
	});
}
