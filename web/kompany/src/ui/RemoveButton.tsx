import { useId } from "react";
import { Trash2 } from "lucide-react";

import Button from "@shared/ui/Button";

interface Props {
	/** What is taken away, for who reads the page with a screen reader: «la fase Analisi». */
	what: string;
	/** What still refers to it: while there is something it stays, and the reasons are in sight. */
	uses?: string[];
	onRemove: () => void;
}

export default function RemoveButton({ what, uses = [], onRemove }: Props) {
	const reasons = useId();
	return (
		<div className="k-remove k-edit">
			<Button
				variant="ghost"
				icon={Trash2}
				aria-label={`Togli ${what}`}
				aria-describedby={uses.length > 0 ? reasons : undefined}
				disabled={uses.length > 0}
				onClick={onRemove}
			>
				Togli
			</Button>
			{uses.length > 0 ? (
				<span className="hint" id={reasons}>
					Non si può togliere: {uses.join("; ")}.
				</span>
			) : null}
		</div>
	);
}
