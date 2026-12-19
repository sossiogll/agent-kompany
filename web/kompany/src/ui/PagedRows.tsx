import type { ReactNode } from "react";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";

import Button from "@shared/ui/Button";

interface Props<Item> {
	query: UseInfiniteQueryResult<InfiniteData<{ items: Item[] }>>;
	keyOf: (item: Item) => string;
	row: (item: Item) => ReactNode;
}

/** The rows read so far, and the button for the next ones while there are more: a list never ends in silence. */
export default function PagedRows<Item>({ query, keyOf, row }: Props<Item>) {
	return (
		<>
			<ul className="k-rows">
				{query.data?.pages
					.flatMap(page => page.items)
					.map(item => <li key={keyOf(item)}>{row(item)}</li>)}
			</ul>
			{query.hasNextPage ? (
				<Button variant="secondary" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
					Mostra altre
				</Button>
			) : null}
		</>
	);
}
