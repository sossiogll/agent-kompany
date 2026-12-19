import { Fragment } from "react";
import { ArrowLeft } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";

import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";
import Section from "@shared/ui/Section";

import { LIMITS } from "../contract/limits";
import LongText from "../ui/LongText";
import RemoveButton from "../ui/RemoveButton";
import Select from "../ui/Select";
import { below, replaced, usesOfAgent, type Agent } from "./document";
import { useOpenStatute } from "./drafts";
import ToolGrid from "./ToolGrid";

export default function AgentPage() {
	const { agentId } = useParams();
	const { document, paths, readOnly, update } = useOpenStatute();
	const navigate = useNavigate();
	const { agents } = document;
	const agent = agents.find(({ id }) => id === agentId);

	if (!agent)
		return <EmptyState title="Questo agente non c'è" action={<Link to={paths.agents}>Tutti gli agenti</Link>} />;

	const set = (change: Partial<Agent>) =>
		update(now => ({ ...now, agents: replaced(now.agents, { ...agent, ...change }) }));
	const team = below(agents, agent.id);
	const reports = agents.filter(({ reports_to }) => reports_to === agent.id);
	const bosses = agents.filter(({ id }) => id !== agent.id && !team.has(id));

	return (
		<>
			<p className="k-back">
				<ArrowLeft size={14} /> <Link to={paths.agents}>Agenti</Link>
			</p>
			<Card className="sections">
				<Section title="Nome" hint={`Identificativo: ${agent.id} (non cambia)`}>
					<input
						className="field"
						aria-label="Nome dell'agente"
						required
						value={agent.name}
						onChange={event => set({ name: event.target.value })}
					/>
				</Section>
				<Section title="Istruzioni" hint="Chi è e come lavora.">
					<LongText
						label="Testo delle istruzioni"
						rows={12}
						maxLength={LIMITS.role}
						readOnly={readOnly}
						value={agent.role}
						onChange={role => set({ role })}
					/>
				</Section>
				<Section title="Modello" hint="Il nome della configurazione del modello in kagent.">
					<input
						className="field mono"
						aria-label="Modello"
						required
						spellCheck={false}
						autoCapitalize="off"
						value={agent.model}
						onChange={event => set({ model: event.target.value.trim() })}
					/>
				</Section>
				<Section
					title="Risponde a"
					hint="Chi decide sul suo lavoro: la direzione o un altro agente che non risponda a questo."
				>
					<Select
						label="Risponde a"
						none="La direzione"
						options={bosses.map(({ id, name }) => [id, name])}
						value={agent.reports_to}
						onChange={reports_to => set({ reports_to })}
					/>
					{reports.length > 0 ? (
						<p className="hint">
							Decide per:{" "}
							{reports.map(({ id, name }, n) => (
								<Fragment key={id}>
									{n > 0 ? ", " : null}
									<Link to={paths.agent(id)}>{name}</Link>
								</Fragment>
							))}
						</p>
					) : null}
				</Section>
				<Section
					title="Strumenti"
					hint="Quali ha in ogni fase. Se sono liberi o chiedono un'approvazione si decide in «Strumenti», uguale per tutti."
				>
					<ToolGrid agent={agent} onChange={set} />
				</Section>
				<Section title="Togli l'agente" className="k-edit">
					<RemoveButton
						what={`l'agente ${agent.name}`}
						uses={usesOfAgent(document, agent.id)}
						onRemove={() => {
							update(now => ({ ...now, agents: now.agents.filter(({ id }) => id !== agent.id) }));
							navigate(paths.agents);
						}}
					/>
				</Section>
			</Card>
		</>
	);
}
