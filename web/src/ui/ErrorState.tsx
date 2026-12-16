import type { HTMLAttributes } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";

import Button from "./Button";
import { cx } from "./cx";

interface Props extends HTMLAttributes<HTMLDivElement> {
	// Uno o più messaggi, uno per riga (i permessi li mandano così).
	message: string | string[];
	onRetry?: () => void;
	retryLabel?: string;
}

/** Qualcosa non ha funzionato: il perché, e se si può, «Riprova». */
export default function ErrorState({
	message,
	onRetry,
	retryLabel = "Riprova",
	className,
	...rest
}: Props) {
	const lines = Array.isArray(message) ? message : [message];
	return (
		<div className={cx("state", "state-error", className)} role="alert" {...rest}>
			<TriangleAlert size={18} className="state-icon" />
			<div className="state-text">
				{lines.map((line, i) => (
					<p key={i} className="error-line">
						{line}
					</p>
				))}
			</div>
			{onRetry ? (
				<Button variant="secondary" icon={RotateCw} onClick={onRetry}>
					{retryLabel}
				</Button>
			) : null}
		</div>
	);
}
