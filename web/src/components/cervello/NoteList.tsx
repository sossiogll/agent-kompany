import { Pin } from "lucide-react";
import { Link } from "react-router";

import { notaPage, tipoNotaLabel, type NotaBreve } from "../../api";
import { dateTime, shortDate } from "../taskviews/shared";
import { PuntoNota } from "./shared";

/** Lo stato di una nota non confermata, con chi l'ha scritta: «da rivedere · Sofia». */
function statoBreve(nota: NotaBreve): string {
	if (nota.stato === "confermata") return "";
	const chi = nota.fonte?.nome ? ` · ${nota.fonte.nome}` : "";
	if (nota.stato === "scartata") return `scartata${chi}`;
	return `${nota.sostituisce !== null ? "proposta di aggiornamento" : "da rivedere"}${chi}`;
}

/**
 * Le note in elenco: il pallino (pieno se confermata, vuoto se da rivedere)
 * del colore dell'argomento, il titolo che porta alla nota, il tipo e, per le
 * non confermate, lo stato e chi l'ha scritta.
 */
export default function NoteList({
	orgId,
	note,
	colore,
	conArgomento
}: {
	orgId: string;
	note: NotaBreve[];
	colore: (argomento: string) => string;
	// Con note di più argomenti: l'argomento di ognuna.
	conArgomento: boolean;
}) {
	return (
		<ul className="box cv-notes" data-testid="cervello-note">
			{note.map(nota => {
				const stato = statoBreve(nota);
				return (
					<li
						key={nota.id}
						className="cv-note-row"
						data-testid="cervello-nota-riga"
						data-id={nota.id}
						data-stato={nota.stato}
					>
						<PuntoNota stato={nota.stato} colore={colore(nota.argomento)} />
						<div className="cv-note-main">
							<Link className="cv-note-title" to={notaPage(orgId, nota.id)}>
								{nota.titolo}
							</Link>
							{conArgomento ? <span className="cv-note-topic">{nota.argomento}</span> : null}
						</div>
						<div className="cv-note-meta">
							{nota.fissata ? (
								<span className="cv-pinned" title="Sempre nel prompt dei dipendenti">
									<Pin size={12} aria-hidden="true" />
									nel prompt
								</span>
							) : null}
							{stato ? <span className="cv-note-state">{stato}</span> : null}
							<span>{tipoNotaLabel(nota.tipo).toLowerCase()}</span>
							{nota.modificato ? (
								<span className="cv-note-date" title={dateTime(nota.modificato)}>
									{shortDate(nota.modificato)}
								</span>
							) : null}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
