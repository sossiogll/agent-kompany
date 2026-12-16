import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Bot, Plus } from "lucide-react";

import {
	agentPage,
	agentsUrl,
	api,
	canDo,
	formatCost,
	taskPage,
	useEvents,
	useRole,
	type Agent
} from "../api";
import AgentStatus from "../components/AgentStatus";
import Avatar from "../ui/Avatar";
import Button from "../ui/Button";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import { DipendentiTabs } from "../layout/SectionTabs";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/**
 * Gli agenti dell'organizzazione a schede: avatar con lo stato, nome e ruolo,
 * lo stato a parole con il lavoro attuale, lo speso del mese.
 */
export default function AgentsPage() {
	const { orgId = "" } = useParams();
	// Agenti nuovi e modifiche: solo gli amministratori.
	const admin = canDo(useRole(orgId), "amministratore");
	const [agents, setAgents] = useState<Agent[] | null>(null);
	const [error, setError] = useState("");
	const navigate = useNavigate();
	const latest = useRef(0);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const list = await api<Agent[]>("GET", agentsUrl(orgId));
			if (turn !== latest.current) return;
			setAgents(list);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setAgents(null);
		load();
	}, [load]);

	// Lo stato di un agente cambia con i suoi task: un giro che parte o finisce
	// salva il task, e l'evento `task` arriva.
	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		// La pausa dell'azienda cambia lo stato di tutti e manda solo questo.
		else if (event.type === "org" && event.data.id === orgId) load();
	});

	const newAgent = (
		<Button
			icon={Plus}
			data-testid="new-agent"
			onClick={() => navigate(`/o/${encodeURIComponent(orgId)}/new-agent`)}
		>
			Nuovo dipendente
		</Button>
	);

	return (
		<section className="page agents-page" data-testid="agents-page">
			<DipendentiTabs orgId={orgId} action={admin ? newAgent : null} />
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{agents === null && !error ? <Loading /> : null}
			{agents && agents.length === 0 ? (
				<EmptyState icon={Bot} title="Nessun dipendente in questa organizzazione">
					{admin
						? "Un dipendente lavora sui task in cui lo tagghi con @: crealo con «Nuovo dipendente»."
						: "I dipendenti li crea chi amministra l'organizzazione."}
				</EmptyState>
			) : null}
			{agents && agents.length > 0 ? (
				<ul className="agent-cards">
					{agents.map(agent => (
						<li key={agent.nome} className="box agent-row" data-testid="agent-row">
							<div className="agent-row-head">
								<Avatar name={agent.nome} size="lg" state={agent.stato} />
								<div className="agent-row-who">
									<Link
										className="agent-row-name"
										data-testid="agent-link"
										to={agentPage(orgId, agent.nome)}
									>
										{agent.nome}
									</Link>
									{agent.ruolo ? (
										<span className="agent-row-role">{agent.ruolo}</span>
									) : null}
								</div>
							</div>
							<div className="agent-row-state">
								<AgentStatus agent={agent} />
								{agent.lavoro ? (
									<span className="agent-row-work">
										{"su "}
										<Link
											data-testid="agent-task-link"
											to={taskPage(orgId, agent.lavoro.taskId)}
										>
											{agent.lavoro.titolo || agent.lavoro.taskId}
										</Link>
									</span>
								) : null}
							</div>
							<div className="agent-row-spent">
								<span>Speso questo mese</span>
								<b data-testid="agent-spent">{formatCost(agent.spesoMese ?? 0)}</b>
							</div>
						</li>
					))}
				</ul>
			) : null}
		</section>
	);
}
