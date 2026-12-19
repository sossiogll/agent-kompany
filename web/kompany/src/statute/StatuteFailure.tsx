import { ApiFailure } from "../contract/client";
import FailureAlert from "../ui/FailureAlert";
import type { Draft } from "./document";
import { describePath } from "./paths";

/** Why the core refused a statute: where, in the words of the pages, and then its reason. */
export default function StatuteFailure({ failure, documents }: { failure: unknown; documents: Draft[] }) {
	if (!(failure instanceof ApiFailure) || !failure.path) return <FailureAlert failure={failure} />;
	return (
		<p className="alert form-alert" role="alert">
			<strong>{describePath(failure.path, documents)}</strong>: {failure.message} ({failure.code})
		</p>
	);
}
