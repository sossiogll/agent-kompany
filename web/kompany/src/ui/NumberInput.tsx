import type { InputHTMLAttributes } from "react";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "type"> {
	label: string;
	value: number | null;
	onChange: (value: number | null) => void;
}

/** A number, or null while the field is empty. */
export default function NumberInput({ label, value, onChange, step = "any", ...input }: Props) {
	return (
		<input
			type="number"
			className="field"
			aria-label={label}
			step={step}
			value={value ?? ""}
			onChange={event => onChange(Number.isNaN(event.target.valueAsNumber) ? null : event.target.valueAsNumber)}
			{...input}
		/>
	);
}
