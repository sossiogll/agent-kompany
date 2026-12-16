import { useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";

interface Props {
	values: string[];
	onChange: (values: string[]) => void;
	// Il nome del campo per chi legge con lo schermo («Aggiungi un sito»).
	label: string;
	placeholder?: string;
	// Quante etichette si vedono prima di «+N»; il campo le apre tutte.
	collapseAfter?: number;
	testId?: string;
}

/**
 * Un elenco di etichette (i siti ammessi): si scrive e si preme Invio, o una
 * virgola; Backspace sul campo vuoto toglie l'ultima; la ✕ toglie la sua.
 * Il testo lasciato nel campo diventa un'etichetta quando il campo perde il
 * focus, così «Rivedi e salva» non lo perde.
 */
export default function TagInput({
	values,
	onChange,
	label,
	placeholder,
	collapseAfter = 4,
	testId
}: Props) {
	const [draft, setDraft] = useState("");
	const [expanded, setExpanded] = useState(false);
	const input = useRef<HTMLInputElement>(null);

	function add(items: string[]) {
		const next = [...values];
		for (const raw of items) {
			// In minuscolo, come le salva il server: «Esempio.it» e «esempio.it»
			// sono la stessa etichetta e la barra conta quello che cambierà.
			const item = raw.trim().toLowerCase();
			if (item && !next.includes(item)) next.push(item);
		}
		if (next.length !== values.length) onChange(next);
	}

	// Una virgola o uno spazio chiudono l'etichetta, anche in un testo incollato.
	function change(text: string) {
		const parts = text.split(/[,\s]+/);
		if (parts.length > 1) {
			add(parts.slice(0, -1));
			setDraft(parts[parts.length - 1]);
		} else setDraft(text);
	}

	function keyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Enter") {
			// Invio aggiunge l'etichetta: non manda il modulo.
			event.preventDefault();
			add([draft]);
			setDraft("");
		} else if (event.key === "Backspace" && draft === "" && values.length > 0) {
			event.preventDefault();
			onChange(values.slice(0, -1));
		}
	}

	// «+1» non risparmia nulla: si raccoglie solo da due etichette in su.
	const hidden =
		!expanded && values.length > collapseAfter + 1 ? values.length - collapseAfter : 0;
	const shown = hidden > 0 ? values.slice(0, collapseAfter) : values;

	return (
		<div
			className="tags"
			data-testid={testId}
			onClick={event => {
				if (event.target === event.currentTarget) input.current?.focus();
			}}
		>
			{shown.map(value => (
				<span key={value} className="tag" data-testid="tag">
					<span className="tag-text">{value}</span>
					<button
						type="button"
						className="tag-x"
						aria-label={`Togli ${value}`}
						onClick={() => onChange(values.filter(v => v !== value))}
					>
						<X size={12} aria-hidden="true" />
					</button>
				</span>
			))}
			{hidden > 0 ? (
				<button
					type="button"
					className="tag tag-more"
					data-testid="tag-more"
					aria-label={`Mostra altri ${hidden}`}
					onClick={() => setExpanded(true)}
				>
					{`+${hidden}`}
				</button>
			) : null}
			<input
				ref={input}
				className="tags-input"
				data-testid="tag-input"
				aria-label={label}
				placeholder={placeholder}
				value={draft}
				spellCheck={false}
				autoCapitalize="off"
				autoComplete="off"
				onChange={event => change(event.target.value)}
				onKeyDown={keyDown}
				onFocus={() => setExpanded(true)}
				onBlur={() => {
					if (draft.trim()) add([draft]);
					setDraft("");
				}}
			/>
		</div>
	);
}
