import { useId, useState, type ReactNode } from "react";

import { cx } from "../ui/cx";
import MarkdownText from "./MarkdownText";

/**
 * Un campo di testo in markdown con le schede Scrivi e Anteprima (la
 * descrizione dei task, la missione).
 * `testId` è del campo; le schede e l'anteprima prendono `tabsId`: `-scrivi`,
 * `-anteprima`, `-preview`.
 */
export default function MarkdownField({
	label,
	value,
	onChange,
	testId,
	tabsId,
	rows = 8,
	placeholder,
	maxLength,
	hint = "In markdown: ## titoli, - elenchi, **grassetto**, [link](https://…), tabelle."
}: {
	label: string;
	value: string;
	onChange: (text: string) => void;
	testId: string;
	tabsId: string;
	rows?: number;
	placeholder?: string;
	// Con un massimo, sotto al campo compare il conteggio dei caratteri.
	maxLength?: number;
	hint?: ReactNode;
}) {
	const id = useId();
	const [preview, setPreview] = useState(false);

	return (
		<div className="tf">
			<div className="tf-head">
				<label className="tf-label" htmlFor={`${id}-testo`}>
					{label}
				</label>
				<div className="md-tabs" role="tablist" aria-label={label}>
					<button
						type="button"
						role="tab"
						aria-selected={!preview}
						className={cx("md-tab", !preview && "md-tab-on")}
						data-testid={`${tabsId}-scrivi`}
						onClick={() => setPreview(false)}
					>
						Scrivi
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={preview}
						className={cx("md-tab", preview && "md-tab-on")}
						data-testid={`${tabsId}-anteprima`}
						onClick={() => setPreview(true)}
					>
						Anteprima
					</button>
				</div>
			</div>
			{preview ? (
				value.trim() ? (
					<MarkdownText
						className="md-preview"
						testId={`${tabsId}-preview`}
						text={value}
					/>
				) : (
					<p className="hint md-preview" data-testid={`${tabsId}-preview`}>
						Niente da mostrare.
					</p>
				)
			) : (
				<textarea
					id={`${id}-testo`}
					className="field"
					data-testid={testId}
					rows={rows}
					maxLength={maxLength}
					placeholder={placeholder}
					value={value}
					onChange={event => onChange(event.target.value)}
				/>
			)}
			{maxLength ? (
				<span className="hint tf-count" aria-live="polite">
					{value.length}/{maxLength}
				</span>
			) : null}
			{hint ? <span className="hint">{hint}</span> : null}
		</div>
	);
}
