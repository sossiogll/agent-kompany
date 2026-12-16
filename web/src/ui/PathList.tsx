import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { X, type LucideIcon } from "lucide-react";

import Button from "./Button";

interface Props {
	rows: string[];
	onChange: (rows: string[]) => void;
	// L'icona davanti a ogni percorso: cartella, lucchetto.
	icon: LucideIcon;
	// Il nome di una riga per chi legge con lo schermo («Cartella da leggere»).
	label: string;
	// «+ Aggiungi cartella»
	addLabel: string;
	placeholder?: string;
	testId: string;
	addTestId: string;
}

interface FieldProps {
	value: string;
	label: string;
	placeholder?: string;
	autoFocus: boolean;
	onChange: (value: string) => void;
}

/**
 * Un percorso: un campo che va a capo, così anche sul telefono il percorso si
 * legge intero. Resta una riga sola: Invio manda il modulo come in un campo di
 * testo, gli a capo incollati si tolgono, l'altezza segue il testo.
 */
function PathField({ value, label, placeholder, autoFocus, onChange }: FieldProps) {
	const field = useRef<HTMLTextAreaElement>(null);

	useLayoutEffect(() => {
		const box = field.current;
		if (!box) return;
		const fit = () => {
			box.style.height = "auto";
			box.style.height = `${box.scrollHeight}px`;
		};
		fit();
		window.addEventListener("resize", fit);
		return () => window.removeEventListener("resize", fit);
	}, [value]);

	function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key !== "Enter") return;
		event.preventDefault();
		event.currentTarget.form?.requestSubmit();
	}

	return (
		<textarea
			ref={field}
			className="path-input"
			rows={1}
			aria-label={label}
			placeholder={placeholder}
			spellCheck={false}
			autoCapitalize="off"
			autoComplete="off"
			autoFocus={autoFocus}
			value={value}
			onKeyDown={keyDown}
			onChange={event => onChange(event.target.value.replace(/[\r\n]+/g, ""))}
		/>
	);
}

/**
 * Un elenco di percorsi (cartelle, credenziali): righe con l'icona, il
 * percorso in monospazio e la ✕ per toglierlo; in fondo «+ Aggiungi …» apre
 * una riga vuota col cursore dentro.
 */
export default function PathList({
	rows,
	onChange,
	icon: Icon,
	label,
	addLabel,
	placeholder,
	testId,
	addTestId
}: Props) {
	const [focusLast, setFocusLast] = useState(false);

	return (
		<div className="path-list">
			<div className="path-rows" data-testid={testId}>
				{rows.map((row, index) => (
					<div key={index} className="path" data-testid="path-row">
						<Icon size={15} className="path-icon" aria-hidden="true" />
						<PathField
							label={`${label}, riga ${index + 1}`}
							placeholder={placeholder}
							autoFocus={focusLast && index === rows.length - 1}
							value={row}
							onChange={value =>
								onChange(rows.map((r, i) => (i === index ? value : r)))
							}
						/>
						<button
							type="button"
							className="path-x"
							aria-label={`Togli ${row || "la riga"}`}
							onClick={() => onChange(rows.filter((_, i) => i !== index))}
						>
							<X size={14} aria-hidden="true" />
						</button>
					</div>
				))}
			</div>
			<Button
				variant="secondary"
				className="path-add"
				data-testid={addTestId}
				onClick={() => {
					setFocusLast(true);
					onChange([...rows, ""]);
				}}
			>
				{addLabel}
			</Button>
		</div>
	);
}
