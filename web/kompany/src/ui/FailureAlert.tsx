import { cx } from "@shared/ui/cx";

import { messageOf } from "../contract/messages";

/** Why something did not go through; nothing while there is no failure. */
export default function FailureAlert({ failure, className }: { failure: unknown; className?: string }) {
	if (!failure) return null;
	return (
		<p className={cx("alert", "form-alert", className)} role="alert">
			{messageOf(failure)}
		</p>
	);
}
