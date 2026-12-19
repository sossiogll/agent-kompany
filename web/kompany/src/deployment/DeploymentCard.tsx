import { Link } from "react-router";

import Button from "@shared/ui/Button";
import Card from "@shared/ui/Card";
import Chip, { type ChipTone } from "@shared/ui/Chip";

import { versionPaths } from "../routes";
import type { Draft } from "../statute/document";
import { useVersion } from "../statute/statute";
import { formatMoment } from "../ui/dates";
import FailureAlert from "../ui/FailureAlert";
import { useRetryDeployment, type Deployment } from "./deployment";

const STATES: Record<Deployment["state"], [string, ChipTone]> = {
	pending: ["In attesa", "neutral"],
	applying: ["In preparazione", "sel"],
	in_force: ["In funzione", "ok"],
	rejected: ["Rifiutata", "err"],
	superseded: ["Sostituita", "neutral"]
};

/** What kagent runs for each agent in each phase, with the names the statute of that version gives them. */
function Agents({ agents, document }: { agents: Deployment["agents"]; document: Draft | undefined }) {
	const nameOf = (list: { id: string; name: string }[] | undefined, id: string) =>
		list?.find(found => found.id === id)?.name ?? id;
	return (
		<ul className="k-rows">
			{agents.map(agent => (
				<li key={agent.kagent_name} className="k-change">
					<span>
						<strong>{nameOf(document?.agents, agent.agent_id)}</strong> in {nameOf(document?.phases, agent.phase_id)}
					</span>
					{agent.tools.free.length > 0 ? (
						<span>
							<span className="hint">Liberi: </span>
							<span className="mono">{agent.tools.free.join(", ")}</span>
						</span>
					) : null}
					{agent.tools.approval.length > 0 ? (
						<span>
							<span className="hint">Con approvazione: </span>
							<span className="mono">{agent.tools.approval.join(", ")}</span>
						</span>
					) : null}
					<span className="hint mono">
						{agent.kagent_name}, revisione {agent.revision}
					</span>
				</li>
			))}
		</ul>
	);
}

interface Props {
	organization: string;
	title: string;
	deployment: Deployment;
}

/** How far a version is on its way, why it was refused, and what runs when it has arrived. */
export default function DeploymentCard({ organization, title, deployment }: Props) {
	const retry = useRetryDeployment(organization);
	const document = useVersion(organization, deployment.version).data?.document;
	const [state, tone] = STATES[deployment.state];
	return (
		<Card as="section" aria-label={title}>
			<div className="k-tool-head">
				<h2 className="sec-title">{title}</h2>
				<Link to={versionPaths(organization, deployment.version).general}>Versione {deployment.version}</Link>
				<Chip tone={tone}>{state}</Chip>
			</div>
			<p className="hint">
				{deployment.in_force_at
					? `In funzione dal ${formatMoment(deployment.in_force_at)}.`
					: `Aggiornata il ${formatMoment(deployment.updated_at)}.`}
				{deployment.attempts > 0 && !deployment.in_force_at ? ` Tentativi: ${deployment.attempts}.` : null}
				{deployment.next_attempt_at ? ` Si riprova il ${formatMoment(deployment.next_attempt_at)}.` : null}
			</p>
			{deployment.error_code ? (
				<p className={deployment.state === "rejected" ? "alert" : "alert warn"}>
					{deployment.error_message} ({deployment.error_code})
				</p>
			) : null}
			<FailureAlert failure={retry.error} />
			{deployment.state === "rejected" ? (
				<Button variant="secondary" disabled={retry.isPending} onClick={() => retry.mutate(deployment.version)}>
					Riprova
				</Button>
			) : null}
			{deployment.agents.length > 0 ? <Agents agents={deployment.agents} document={document} /> : null}
		</Card>
	);
}
