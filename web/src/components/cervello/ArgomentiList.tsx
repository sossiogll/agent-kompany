import { Layers } from "lucide-react";

import type { ArgomentoNote } from "../../api";
import { cx } from "../../ui/cx";
import { chiave } from "./shared";

/**
 * Gli argomenti, ognuno col suo colore e i conteggi: le note (confermate e da
 * rivedere) e, a parte, quante aspettano di essere riviste. In cima «Tutte le
 * note». Sotto i 720 px le voci vanno a capo come etichette.
 */
export default function ArgomentiList({
	argomenti,
	selezionato,
	onSelect,
	colore
}: {
	argomenti: ArgomentoNote[];
	// "" per tutte le note.
	selezionato: string;
	onSelect: (argomento: string) => void;
	colore: (argomento: string) => string;
}) {
	const scelto = chiave(selezionato);
	const totale = argomenti.reduce((n, a) => n + a.confermate + a.daRivedere, 0);
	return (
		<nav className="box cv-topics" aria-label="Argomenti" data-testid="cervello-argomenti">
			<ul className="cv-topic-list">
				<li>
					<button
						type="button"
						className={cx("cv-topic", !scelto && "on")}
						aria-pressed={!scelto}
						data-testid="cervello-argomenti-tutte"
						onClick={() => onSelect("")}
					>
						<Layers size={14} aria-hidden="true" className="cv-topic-icon" />
						<span className="cv-topic-name">Tutte le note</span>
						<span className="cv-topic-count">{totale}</span>
					</button>
				</li>
				{argomenti.map(a => {
					const on = chiave(a.argomento) === scelto;
					const note = a.confermate + a.daRivedere;
					return (
						<li key={a.argomento}>
							<button
								type="button"
								className={cx("cv-topic", on && "on")}
								aria-pressed={on}
								data-testid="cervello-argomento"
								data-nome={a.argomento}
								onClick={() => onSelect(a.argomento)}
							>
								<span className={cx("cv-dot", colore(a.argomento))} aria-hidden="true" />
								<span className="cv-topic-name">{a.argomento}</span>
								<span className="cv-topic-count">
									{note}
									<span className="sr-only">{note === 1 ? " nota" : " note"}</span>
								</span>
								{a.daRivedere ? (
									<span className="cv-topic-review" title="Da rivedere">
										<span className="cv-dot cv-dot-vuoto cv-dot-warn" aria-hidden="true" />
										{a.daRivedere}
										<span className="sr-only"> da rivedere</span>
									</span>
								) : null}
							</button>
						</li>
					);
				})}
			</ul>
		</nav>
	);
}
