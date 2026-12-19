import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { call, client, type Schema } from "../contract/client";

export type Deployment = Schema<"Deployment">;

/** How often to ask again while a version is on its way: the contract has no event for it. */
const ON_ITS_WAY_MS = 5_000;

const onItsWay = (deployment: Deployment | null | undefined) =>
	deployment?.state === "pending" || deployment?.state === "applying";

export const deploymentKey = (organization: string) => ["deployment", organization] as const;

/** The version the agents run and the latest approved one, asked again until the latest has arrived or was refused. */
export const useDeployments = (organization: string) =>
	useQuery({
		queryKey: [...deploymentKey(organization), "overview"],
		queryFn: () =>
			call(
				client.GET("/api/v1/organizations/{organization_id}/statute/deployment", {
					params: { path: { organization_id: organization } }
				})
			),
		refetchInterval: ({ state }) => (onItsWay(state.data?.latest) ? ON_ITS_WAY_MS : false)
	});

/** Asks again for a version that was refused. */
export function useRetryDeployment(organization: string) {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (version: number) =>
			call(
				client.POST("/api/v1/organizations/{organization_id}/statute/versions/{version}/deployment/retry", {
					params: { path: { organization_id: organization, version } }
				})
			),
		// Refused too: what was on the page was old.
		onSettled: () => queries.invalidateQueries({ queryKey: deploymentKey(organization) })
	});
}
