import { useId } from "react";

import MarkdownField from "@shared/ui/MarkdownField";
import MarkdownText from "@shared/ui/MarkdownText";

interface Props {
	label: string;
	rows: number;
	maxLength: number;
	value: string;
	onChange: (value: string) => void;
	/** Shows the text as it reads, with nothing to write in. */
	readOnly?: boolean;
}

/** A text in markdown, to write with its preview or only to read. */
export default function LongText({ label, rows, maxLength, value, onChange, readOnly = false }: Props) {
	const id = useId();
	if (readOnly) return value ? <MarkdownText text={value} /> : <span className="hint">Non scritto.</span>;
	return (
		<MarkdownField
			label={label}
			testId={id}
			tabsId={id}
			rows={rows}
			maxLength={maxLength}
			value={value}
			onChange={onChange}
		/>
	);
}
