interface Props {
	label: string;
	options: readonly (readonly [string, string])[];
	/** Null is the choice of nothing, which `none` names. */
	value: string | null;
	none?: string;
	disabled?: boolean;
	onChange: (value: string | null) => void;
}

/** One value among many, or none when `none` says how that reads. A value that is not listed is shown as it is. */
export default function Select({ label, options, value, none, disabled, onChange }: Props) {
	const listed = value === null || options.some(([option]) => option === value);
	return (
		<select
			className="field"
			aria-label={label}
			disabled={disabled}
			value={value ?? ""}
			onChange={event => onChange(event.target.value || null)}
		>
			{none !== undefined || value === null ? <option value="">{none ?? "Scegli…"}</option> : null}
			{listed ? null : <option value={value}>{value}</option>}
			{options.map(([option, text]) => (
				<option key={option} value={option}>
					{text}
				</option>
			))}
		</select>
	);
}
