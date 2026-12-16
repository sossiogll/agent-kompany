import { Link } from "react-router";

import { uscitaPage, type Uscita } from "../../api";
import { CanaleIcon, Miniatura, quandoBreve, rigaTitolo } from "./shared";
import StatoChip from "./StatoChip";

/**
 * Una riga dell'elenco per campagna: miniatura, canale, account o formato,
 * inizio del testo, data e ora, stato. Un clic apre la scheda. Sul telefono va
 * a capo: miniatura e stato restano in vista.
 */
export default function UscitaRow({ orgId, uscita }: { orgId: string; uscita: Uscita }) {
	const inizio = uscita.testo.replace(/\s+/g, " ").trim();
	return (
		<li>
			<Link
				className="pub-row"
				to={uscitaPage(orgId, uscita.id)}
				data-testid="pub-row"
				data-id={uscita.id}
				data-stato={uscita.stato}
			>
				<Miniatura orgId={orgId} grafiche={uscita.grafiche} />
				<span className="pub-row-main">
					<span className="pub-row-title">
						<CanaleIcon canale={uscita.canale} />
						<b className="pub-row-account">{rigaTitolo(uscita)}</b>
					</span>
					{inizio ? <span className="pub-row-text">{inizio}</span> : null}
				</span>
				<span className="pub-row-when" data-testid="pub-row-quando">
					{quandoBreve(uscita)}
				</span>
				<span className="pub-row-stato">
					<StatoChip uscita={uscita} senzaData={false} />
				</span>
			</Link>
		</li>
	);
}
