import { useId, type InputHTMLAttributes } from "react";

import { cx } from "@shared/ui/cx";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> {
	label: string;
	hint?: string;
	value: string;
	onChange: (value: string) => void;
}

/** A line of text with its label above and, when it helps, an explanation below. */
export default function Field({ label, hint, value, onChange, className, ...input }: Props) {
	const hintId = useId();
	return (
		<label className={cx("k-field", className)}>
			<span className="k-field-label">{label}</span>
			<input
				className="field"
				value={value}
				aria-describedby={hint ? hintId : undefined}
				onChange={event => onChange(event.target.value)}
				{...input}
			/>
			{hint ? (
				<span className="hint" id={hintId}>
					{hint}
				</span>
			) : null}
		</label>
	);
}
