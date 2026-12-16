import { LoaderCircle } from "lucide-react";

import { cx } from "./cx";

/** «Caricamento…» con la rotellina, che sta ferma se il sistema chiede meno movimento. */
export default function Loading({
	label = "Caricamento…",
	className
}: {
	label?: string;
	className?: string;
}) {
	return (
		<p className={cx("state", "state-loading", className)} role="status">
			<LoaderCircle size={16} className="spin" />
			{label}
		</p>
	);
}
