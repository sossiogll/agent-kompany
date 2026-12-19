import {
	infiniteQueryOptions,
	queryOptions,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient
} from "@tanstack/react-query";

import { call, client, type Schema } from "../contract/client";

export type Organization = Schema<"Organization">;

/** Everything that is read of the organizations. */
export const organizationKey = ["organizations"] as const;

const listQuery = infiniteQueryOptions({
	queryKey: [...organizationKey, "list"],
	queryFn: ({ pageParam }) =>
		call(client.GET("/api/v1/organizations", { params: { query: pageParam ? { after: pageParam } : {} } })),
	initialPageParam: null as string | null,
	getNextPageParam: page => page.next
});

/** The organizations, a page of them at a time. */
export const useOrganizations = () => useInfiniteQuery(listQuery);

const organizationQuery = (id: string) =>
	queryOptions({
		queryKey: [...organizationKey, "one", id],
		queryFn: () =>
			call(client.GET("/api/v1/organizations/{organization_id}", { params: { path: { organization_id: id } } }))
	});

export const useOrganization = (id: string) => useQuery(organizationQuery(id));

export function useCreateOrganization() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (name: string) => call(client.POST("/api/v1/organizations", { body: { name } })),
		onSuccess: created => {
			queries.setQueryData(organizationQuery(created.id).queryKey, created);
			return queries.invalidateQueries(listQuery);
		}
	});
}

const LAST = "kompany.last-organization";

/** The organization that was open last in this browser, where the app starts again from. */
export const lastOrganization = {
	read: () => localStorage.getItem(LAST),
	remember: (id: string) => localStorage.setItem(LAST, id),
	forget: () => localStorage.removeItem(LAST)
};
