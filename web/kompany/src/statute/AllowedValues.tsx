import { useId, useState } from "react";

import type { Schema } from "../contract/client";

interface Props {
	tool: string;
	parameter: string;
	/** The JSON Schema the manifest gives for the parameter. */
	schema: unknown;
	rule: Schema<"ArgumentRule"> | undefined;
	onChange: (rule: Schema<"ArgumentRule"> | null) => void;
}

const isText = (schema: unknown) => (schema as { type?: unknown } | null)?.type === "string";

/**
 * The only values an argument may have, one per line; none written means any. A parameter that is a text takes the
 * line as it is, any other takes a JSON value: `12` and `"12"` are not the same, and a wrong one would block every call.
 */
export default function AllowedValues({ tool, parameter, schema, rule, onChange }: Props) {
	const hint = useId();
	const text = isText(schema);
	const [lines, setLines] = useState(() =>
		(rule?.one_of ?? []).map(value => (text && typeof value === "string" ? value : JSON.stringify(value))).join("\n")
	);
	const [unreadable, setUnreadable] = useState<string | null>(null);

	function write(next: string) {
		setLines(next);
		const written = next.split("\n").filter(line => line.trim());
		try {
			const values = written.map(line => {
				if (text) return line.trim();
				try {
					return JSON.parse(line) as unknown;
				} catch {
					throw new SyntaxError(line);
				}
			});
			setUnreadable(null);
			onChange(values.length > 0 ? { one_of: values } : null);
		} catch (failure) {
			setUnreadable((failure as SyntaxError).message);
		}
	}

	return (
		<label className="obj-field">
			<span className="obj-label">
				Valori ammessi di <span className="mono">{parameter}</span>
			</span>
			<textarea
				ref={field => field?.setCustomValidity(unreadable === null ? "" : "Un valore non è JSON valido.")}
				className="field mono"
				aria-label={`Valori ammessi di ${parameter} per ${tool}`}
				aria-describedby={hint}
				rows={2}
				spellCheck={false}
				value={lines}
				onChange={event => write(event.target.value)}
			/>
			<span className="hint" id={hint} role={unreadable === null ? undefined : "alert"}>
				{unreadable === null
					? `Uno per riga${text ? "" : ", in JSON"}; vuoto vuol dire qualsiasi.`
					: `«${unreadable}» non è JSON: finché non lo correggi valgono i valori di prima.`}
			</span>
		</label>
	);
}
