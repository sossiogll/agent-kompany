import { useId } from "react";

import { cx } from "@shared/ui/cx";

interface Props<Value extends string> {
	label: string;
	options: readonly (readonly [Value, string])[];
	/** Null while nothing is chosen. */
	value: Value | null;
	onChange: (value: Value) => void;
}

/** One value among a few, all in sight. */
export default function Choice<Value extends string>({ label, options, value, onChange }: Props<Value>) {
	const name = useId();
	return (
		<div className="obj-chips" role="radiogroup" aria-label={label}>
			{options.map(([option, text]) => (
				<label key={option} className={cx("pick-chip", option === value && "pick-on")}>
					<input type="radio" name={name} checked={option === value} onChange={() => onChange(option)} />
					{text}
				</label>
			))}
		</div>
	);
}
