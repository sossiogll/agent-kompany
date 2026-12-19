import { Users } from "lucide-react";
import { Link, useNavigate } from "react-router";

import Avatar from "@shared/ui/Avatar";
import Card from "@shared/ui/Card";
import Chip from "@shared/ui/Chip";
import EmptyState from "@shared/ui/EmptyState";

import AddByName from "../ui/AddByName";
import { idFrom, toolsOf, type Agent } from "./document";
import { useOpenStatute } from "./drafts";
import OrgChart from "./OrgChart";

const toolCount = (count: number) =>
	count === 0 ? "Nessuno strumento" : count === 1 ? "1 strumento" : `${count} strumenti`;

function Row({ agent, boss, to }: { agent: Agent; boss: string; to: string }) {
	return (
		<Link className="k-row" to={to}>
			<Avatar name={agent.name} size="lg" />
			<span className="k-row-main">
				<span className="k-row-title">{agent.name}</span>
				<span className="hint">Risponde a: {boss}</span>
			</span>
			<Chip>{toolCount(toolsOf(agent).size)}</Chip>
		</Link>
	);
}

export default function AgentsPage() {
	const { document, paths, update } = useOpenStatute();
	const navigate = useNavigate();
	const { agents, goals } = document;

	function add(name: string) {
		const id = idFrom(
			name,
			agents.map(agent => agent.id)
		);
		const agent: Agent = { id, name, role: "", reports_to: null, model: "", tools: {} };
		update(now => ({ ...now, agents: [...now.agents, agent] }));
		navigate(paths.agent(id));
	}

	return (
		<>
			<Card>
				{agents.length === 0 ? (
					<EmptyState icon={Users} title="Nessun agente">
						Aggiungine uno: poi scegli che cosa fa, a chi risponde e con quali strumenti.
					</EmptyState>
				) : null}
				<ul className="k-rows">
					{agents.map(agent => (
						<li key={agent.id}>
							<Row
								agent={agent}
								boss={agents.find(({ id }) => id === agent.reports_to)?.name ?? "la direzione"}
								to={paths.agent(agent.id)}
							/>
						</li>
					))}
				</ul>
				<AddByName label="Nome del nuovo agente" onAdd={add} />
			</Card>
			{agents.length > 0 ? (
				<OrgChart agents={agents} goals={goals} pathOf={paths.agent} />
			) : null}
		</>
	);
}
