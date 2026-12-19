import { queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiFailure, call, client } from "../contract/client";
import { deploymentKey } from "../deployment/deployment";
import { organizationKey } from "../organizations/organizations";
import type { Draft, Statute } from "./document";

const path = (organization: string) => ({ path: { organization_id: organization } });

/** Everything that is read of the statute of an organization, which a save makes old. */
export const statuteKey = (organization: string) => ["statute", organization] as const;

const statuteQuery = (organization: string) =>
	queryOptions({
		queryKey: [...statuteKey(organization), "latest"],
		// An organization without a statute is an answer, not a failure.
		queryFn: async () => {
			try {
				return await call(client.GET("/api/v1/organizations/{organization_id}/statute", { params: path(organization) }));
			} catch (failure) {
				if (failure instanceof ApiFailure && failure.code === "no_statute") return null;
				throw failure;
			}
		}
	});

/** The latest approved statute, null while there is none. */
export const useStatute = (organization: string) => useQuery(statuteQuery(organization));

// A draft may miss what the contract asks: the core reads it and answers where.
const asDocument = (draft: Draft) => draft as Statute;

/** What a draft would change, as the core says; nothing is saved. */
export const usePreview = (organization: string) =>
	useMutation({
		mutationFn: (draft: Draft) =>
			call(
				client.POST("/api/v1/organizations/{organization_id}/statute/changes", {
					params: path(organization),
					body: { document: asDocument(draft) }
				})
			)
	});

export function useSaveStatute(organization: string) {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({ draft, base, reason }: { draft: Draft; base: number | null; reason: string }) =>
			call(
				client.PUT("/api/v1/organizations/{organization_id}/statute", {
					params: path(organization),
					body: { document: asDocument(draft), base_version: base, reason }
				})
			),
		onSuccess: saved => {
			queries.setQueryData(statuteQuery(organization).queryKey, saved);
			void queries.invalidateQueries({ queryKey: statuteKey(organization) });
			void queries.invalidateQueries({ queryKey: organizationKey });
			void queries.invalidateQueries({ queryKey: deploymentKey(organization) });
		}
	});
}

/** The approved versions, from the latest, a page of them at a time. */
export const useVersions = (organization: string) =>
	useInfiniteQuery({
		queryKey: [...statuteKey(organization), "versions"],
		queryFn: ({ pageParam }) =>
			call(
				client.GET("/api/v1/organizations/{organization_id}/statute/versions", {
					params: { ...path(organization), query: pageParam === null ? {} : { before: pageParam } }
				})
			),
		initialPageParam: null as number | null,
		getNextPageParam: page => page.next
	});

export const useVersion = (organization: string, version: number) =>
	useQuery({
		queryKey: [...statuteKey(organization), "version", version],
		queryFn: () =>
			call(
				client.GET("/api/v1/organizations/{organization_id}/statute/versions/{version}", {
					params: { path: { organization_id: organization, version } }
				})
			),
		// An approved version never changes.
		staleTime: Infinity
	});
