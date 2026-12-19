import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

import ErrorState from "@shared/ui/ErrorState";
import Loading from "@shared/ui/Loading";

import { messageOf } from "../contract/messages";

interface Props<Data> {
	query: UseQueryResult<Data>;
	children: (data: Data) => ReactNode;
}

/**
 * What a question to the core came to: waiting, the reason it failed with a way to ask again, or the data. Data already
 * read stays on the page when a later reading fails, with the reason above it.
 */
export default function QueryView<Data>({ query, children }: Props<Data>) {
	if (query.isPending) return <Loading />;
	return (
		<>
			{query.error ? (
				<ErrorState message={messageOf(query.error)} onRetry={() => query.refetch()} />
			) : null}
			{query.data === undefined ? null : children(query.data)}
		</>
	);
}
