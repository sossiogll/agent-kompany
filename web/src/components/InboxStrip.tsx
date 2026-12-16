import { CirclePlay, Inbox, Megaphone } from "lucide-react";
import { Link } from "react-router";

import { canaleLabel, taskPage, uscitaPage, type DaPubblicare, type Task } from "../api";

/** «Sofia», «Sofia e Marco», «Sofia, Marco e Luca». */
function names(list: string[]): string {
	if (list.length <= 1) return list.join("");
	return `${list.slice(0, -1).join(", ")} e ${list[list.length - 1]}`;
}

/**
 * La striscia «Aspetta te» (bozza direzioni.html, A): quanti task sono da
 * confermare, chi ha proposto i documenti e «Vedi» per aprire il primo. Non
 * c'è quando non c'è niente da confermare. `waiting`: i task da confermare,
 * nell'ordine della colonna.
 *
 * Sotto, una seconda riga per i task del Backlog con le attese tutte
 * soddisfatte (`ready`, vedi `readyToStart`): quanti sono, o il titolo se è uno
 * solo, e «Vedi» apre quello pronto da più tempo.
 *
 * Poi le uscite da pubblicare (`daPubblicare`, vedi `daPubblicareDi`): quante
 * sono oggi, o il titolo se è una sola, e quante in ritardo, in rosso; «Vedi»
 * apre la prima di oggi o, se oggi non ce n'è, la prima in ritardo.
 */
export default function InboxStrip({
	waiting,
	ready = [],
	daPubblicare = [],
	orgId
}: {
	waiting: Task[];
	ready?: Task[];
	daPubblicare?: DaPubblicare[];
	orgId: string;
}) {
	if (waiting.length === 0 && ready.length === 0 && daPubblicare.length === 0) return null;
	const agents = [...new Set(waiting.map(t => t.agente).filter(Boolean))];
	const count =
		waiting.length === 1 ? "1 task aspetta te" : `${waiting.length} task aspettano te`;
	const oldest = [...ready].sort((a, b) => (a.prontoDa ?? 0) - (b.prontoDa ?? 0))[0];
	const oggi = daPubblicare.filter(u => !u.inRitardo);
	const tardi = daPubblicare.filter(u => u.inRitardo);
	const prima = oggi[0] ?? tardi[0];
	// L'ora solo per quelle di oggi: una in ritardo può essere di un altro giorno.
	const titolo = (u: DaPubblicare) =>
		[u.campagna, `${canaleLabel(u.canale)} ${u.account}`, u.ora && !u.inRitardo ? `alle ${u.ora}` : ""]
			.filter(Boolean)
			.join(" · ");
	return (
		<>
			{waiting.length > 0 ? (
				<div className="inbox" data-testid="inbox" role="status">
					<Inbox size={15} className="inbox-icon" aria-hidden="true" />
					<p className="inbox-text">
						<b>{count}</b>
						{agents.length > 0
							? ` · ${names(agents)} ${agents.length === 1 ? "ha" : "hanno"} proposto i documenti, scegli quali scrivere`
							: null}
					</p>
					<Link
						className="btn secondary inbox-open"
						data-testid="inbox-open"
						to={taskPage(orgId, waiting[0].id)}
					>
						Vedi
					</Link>
				</div>
			) : null}
			{oldest ? (
				<div className="inbox inbox-ready" data-testid="inbox-pronti" role="status">
					<CirclePlay size={15} className="inbox-icon" aria-hidden="true" />
					<p className="inbox-text">
						{ready.length === 1 ? (
							<>
								<b>1 task pronto da avviare</b>
								{` · ${oldest.titolo}`}
							</>
						) : (
							<b>{ready.length} task pronti da avviare</b>
						)}
					</p>
					<Link
						className="btn secondary inbox-open"
						data-testid="inbox-pronti-open"
						to={taskPage(orgId, oldest.id)}
					>
						Vedi
					</Link>
				</div>
			) : null}
			{prima ? (
				<div className="inbox inbox-pub" data-testid="inbox-pubblicare" role="status">
					<Megaphone size={15} className="inbox-icon" aria-hidden="true" />
					<p className="inbox-text">
						{oggi.length === 1 ? (
							<>
								<b>1 uscita da pubblicare oggi</b>
								{` · ${titolo(oggi[0])}`}
							</>
						) : oggi.length > 1 ? (
							<b>{oggi.length} uscite da pubblicare oggi</b>
						) : null}
						{oggi.length && tardi.length ? " · " : null}
						{tardi.length ? (
							<b className="inbox-late" data-testid="inbox-pubblicare-ritardo">
								{tardi.length === 1 && oggi.length === 0
									? "1 uscita in ritardo"
									: tardi.length === 1
										? "1 in ritardo"
										: oggi.length === 0
											? `${tardi.length} uscite in ritardo`
											: `${tardi.length} in ritardo`}
							</b>
						) : null}
						{oggi.length === 0 && tardi.length === 1 ? ` · ${titolo(tardi[0])}` : null}
					</p>
					<Link
						className="btn secondary inbox-open"
						data-testid="inbox-pubblicare-open"
						to={uscitaPage(orgId, prima.id)}
					>
						Vedi
					</Link>
				</div>
			) : null}
		</>
	);
}
