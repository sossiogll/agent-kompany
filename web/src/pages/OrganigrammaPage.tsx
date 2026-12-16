import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { Network } from "lucide-react";

import {
	agentPage,
	api,
	organigrammaUrl,
	STATE_LABELS,
	useAzienda,
	useEvents,
	valoreLabel,
	type Agent,
	type Organigramma,
	type ObiettivoVista
} from "../api";
import Avatar from "../ui/Avatar";
import { cx } from "../ui/cx";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import StatusDot from "../ui/StatusDot";
import { DipendentiTabs } from "../layout/SectionTabs";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";
const GIORNO = new Intl.DateTimeFormat("it-IT", { weekday: "short", day: "numeric", month: "short" });

/** Chi comanda per primo: gli agenti che rispondono alla direzione (o a un nome che non c'è più). */
function radici(agenti: Agent[]): Agent[] {
	const nomi = new Set(agenti.map(a => a.nome));
	return agenti.filter(a => !a.rispondeA || !nomi.has(a.rispondeA));
}

const byNome = (a: Agent, b: Agent) => a.nome.localeCompare(b.nome, "it", { sensitivity: "base" });

/** Gli obiettivi attivi di cui `agente` è responsabile, e i titoli degli altri che lo riguardano. */
function obiettiviDi(agente: Agent, obiettivi: ObiettivoVista[]) {
	const attivi = obiettivi.filter(o => o.stato === "attivo");
	return {
		responsabile: attivi.filter(o => o.responsabile === agente.nome),
		altri: attivi.filter(
			o =>
				o.responsabile !== agente.nome &&
				(o.destinatari.length === 0 || o.destinatari.includes(agente.nome))
		)
	};
}

/** La barra dell'obiettivo, con «31 / 50 · prossimo punto lun 16 nov». */
function Misura({ obiettivo }: { obiettivo: ObiettivoVista }) {
	const { traguardo, ultimo, prossimo } = obiettivo;
	const pct =
		traguardo && ultimo ? Math.max(0, Math.min(100, (ultimo.valore / traguardo) * 100)) : 0;
	const valore = ultimo
		? valoreLabel(ultimo.valore, traguardo)
		: traguardo !== null
			? `Nessuna misura · traguardo ${valoreLabel(traguardo, null)}`
			: "Nessuna misura";
	return (
		<div className="org-ob org-ob-mio" data-testid="org-obiettivo">
			<b>Responsabile di:</b> {obiettivo.titolo}
			{traguardo !== null ? (
				<div className="org-bar" aria-hidden="true">
					<i style={{ width: `${pct}%` }} />
				</div>
			) : null}
			<span className="org-ob-misura">
				{valore}
				{prossimo ? ` · prossimo punto ${GIORNO.format(Date.parse(prossimo))}` : ""}
			</span>
		</div>
	);
}

/** La scheda di un agente: chi è, se decide, e i suoi obiettivi. */
function Scheda({
	orgId,
	agente,
	obiettivi
}: {
	orgId: string;
	agente: Agent;
	obiettivi: ObiettivoVista[];
}) {
	const { responsabile, altri } = obiettiviDi(agente, obiettivi);
	return (
		<Link
			className={cx("org-card", !agente.attivo && "off")}
			to={agentPage(orgId, agente.nome)}
			data-testid="org-agente"
			data-nome={agente.nome}
		>
			<span className="org-card-row">
				<Avatar name={agente.nome} size="lg" />
				<span className="org-card-who">
					<span className="org-card-name">
						{agente.nome}
						<StatusDot state={agente.stato} />
						<span className="sr-only"> ({STATE_LABELS[agente.stato] ?? agente.stato})</span>
					</span>
					{agente.ruolo ? <span className="org-card-role">{agente.ruolo}</span> : null}
				</span>
				{agente.decide ? (
					<span className="org-tag org-tag-decide" data-testid="org-ruolo-decide">
						decide
					</span>
				) : (
					<span className="org-tag" data-testid="org-ruolo-esegue">
						esegue
					</span>
				)}
			</span>
			{agente.avviaDaSe && agente.decide ? (
				<span className="org-tag org-tag-auto" data-testid="org-avvia-da-se">
					avvia da sé
				</span>
			) : null}
			{responsabile.map(o => (
				<Misura key={o.id} obiettivo={o} />
			))}
			{altri.length > 0 ? (
				<span className="org-ob org-ob-altri">
					{altri.map(o => (
						<span key={o.id} className="org-ob-titolo">
							{o.titolo}
						</span>
					))}
				</span>
			) : null}
		</Link>
	);
}

/** Un agente e, sotto, quelli che rispondono a lui: una riga per livello. */
function Ramo({
	orgId,
	agente,
	tutti,
	obiettivi
}: {
	orgId: string;
	agente: Agent;
	tutti: Agent[];
	obiettivi: ObiettivoVista[];
}) {
	const figli = tutti.filter(a => a.rispondeA === agente.nome).sort(byNome);
	return (
		<li>
			<Scheda orgId={orgId} agente={agente} obiettivi={obiettivi} />
			{figli.length > 0 ? (
				<ul>
					{figli.map(figlio => (
						<Ramo
							key={figlio.nome}
							orgId={orgId}
							agente={figlio}
							tutti={tutti}
							obiettivi={obiettivi}
						/>
					))}
				</ul>
			) : null}
		</li>
	);
}

/**
 * L'organigramma: la direzione in cima, sotto di lei gli agenti che le
 * rispondono, poi quelli che rispondono a loro. Ogni scheda porta alla pagina
 * dell'agente; sul telefono l'albero scorre di lato.
 */
export default function OrganigrammaPage() {
	const { orgId = "" } = useParams();
	const [data, setData] = useState<Organigramma | null>(null);
	const [error, setError] = useState("");
	const { azienda } = useAzienda(orgId);
	const latest = useRef(0);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const next = await api<Organigramma>("GET", organigrammaUrl(orgId));
			if (turn !== latest.current) return;
			setData(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setData(null);
		load();
	}, [load]);

	// Chi risponde a chi cambia con gli agenti; lo stato, con i loro task.
	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		else if (event.type === "org" && event.data.id === orgId) load();
	});

	const obiettivi = azienda?.obiettivi ?? [];

	return (
		<section className="page organigramma-page" data-testid="organigramma">
			<DipendentiTabs orgId={orgId} />
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{data === null && !error ? <Loading /> : null}
			{data ? (
				<div className="organigramma-scroll">
					<ul className="org-tree">
						<li className="org-top">
							<div className="org-direzione" data-testid="org-direzione">
								<span className="org-direzione-av" aria-hidden="true">
									{data.direzione[0]?.charAt(0).toUpperCase()}
								</span>
								<span className="org-card-who">
									<span className="org-card-name">Direzione</span>
									<span className="org-card-role">{data.direzione.join(" · ")}</span>
								</span>
							</div>
							{data.agenti.length > 0 ? (
								<ul>
									{radici(data.agenti)
										.sort(byNome)
										.map(agente => (
											<Ramo
												key={agente.nome}
												orgId={orgId}
												agente={agente}
												tutti={data.agenti}
												obiettivi={obiettivi}
											/>
										))}
								</ul>
							) : null}
						</li>
					</ul>
				</div>
			) : null}
			{data && data.agenti.length === 0 ? (
				<EmptyState icon={Network} title="Nessun agente in questa organizzazione">
					Quando ci saranno agenti, compariranno qui sotto la direzione.
				</EmptyState>
			) : null}
		</section>
	);
}
