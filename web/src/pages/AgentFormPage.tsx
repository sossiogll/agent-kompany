import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { agentPage, agentsUrl, api, type AgentDetail } from "../api";
import AgentForm from "../components/AgentForm";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/**
 * La pagina del modulo di un agente (bozza dettagli-A.html, §4): «Dipendenti ›
 * Sofia › Modifica», oppure «Dipendenti › Nuovo dipendente» senza `nome`.
 */
export default function AgentFormPage() {
	const { orgId = "", nome } = useParams();
	const navigate = useNavigate();
	const [agent, setAgent] = useState<AgentDetail | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);
	const list = `/o/${encodeURIComponent(orgId)}/agents`;

	const load = useCallback(async () => {
		if (!nome) return;
		const turn = ++latest.current;
		try {
			const next = await api<AgentDetail>("GET", agentsUrl(orgId, nome));
			if (turn !== latest.current) return;
			setAgent(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId, nome]);

	useEffect(() => {
		setAgent(null);
		setError("");
		load();
	}, [load]);

	const title = nome ? `Modifica ${nome}` : "Nuovo dipendente";

	return (
		<section className="page form-page">
			<nav className="crumb" aria-label="Percorso" data-testid="crumb">
				<Link to={list}>Dipendenti</Link>
				<span aria-hidden="true">›</span>
				{nome ? (
					<>
						<Link to={agentPage(orgId, nome)}>{nome}</Link>
						<span aria-hidden="true">›</span>
						<span className="crumb-here" aria-current="page">
							Modifica
						</span>
					</>
				) : (
					<span className="crumb-here" aria-current="page">
						Nuovo dipendente
					</span>
				)}
			</nav>
			<h1 className="sr-only">{title}</h1>
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{nome && !agent && !error ? <Loading /> : null}
			{!nome || agent ? (
				<AgentForm
					key={agent?.nome ?? ""}
					orgId={orgId}
					agent={agent ?? undefined}
					onSaved={saved => navigate(nome ? agentPage(orgId, saved) : list)}
					onCancel={() => navigate(nome ? agentPage(orgId, nome) : list)}
					onDeleted={nome ? () => navigate(list) : undefined}
				/>
			) : null}
		</section>
	);
}
