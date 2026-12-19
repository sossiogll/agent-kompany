import { Link } from "react-router";

import Avatar from "@shared/ui/Avatar";

import type { Agent, Goal } from "./document";
import { planOf } from "./labels";

interface Props {
	agents: Agent[];
	goals: Goal[];
	pathOf: (agent: string) => string;
}

/** An agent, the active goals it is in charge of and the others it works for, and below it who answers to it. */
function Branch({ agent, ...props }: Props & { agent: Agent }) {
	const reports = props.agents.filter(({ reports_to }) => reports_to === agent.id);
	const active = props.goals.filter(({ state }) => state === "active");
	const inCharge = active.filter(({ responsible }) => responsible === agent.id);
	const others = active.filter(goal => !inCharge.includes(goal) && (goal.for === "all" || goal.for.includes(agent.id)));
	return (
		<li>
			<Link className="org-card" to={props.pathOf(agent.id)}>
				<span className="org-card-row">
					<Avatar name={agent.name} size="lg" />
					<span className="org-card-who">
						<span className="org-card-name">{agent.name}</span>
					</span>
					{reports.length > 0 ? (
						<span className="org-tag org-tag-decide">decide</span>
					) : (
						<span className="org-tag">esegue</span>
					)}
				</span>
				{inCharge.map(goal => (
					<span key={goal.id} className="org-ob">
						<b>Responsabile di:</b> {goal.title}
						{planOf(goal) ? <span className="org-ob-misura">{planOf(goal)}</span> : null}
					</span>
				))}
				{others.length > 0 ? (
					<span className="org-ob org-ob-altri">
						{others.map(goal => (
							<span key={goal.id}>{goal.title}</span>
						))}
					</span>
				) : null}
			</Link>
			<Level {...props} of={reports} />
		</li>
	);
}

function Level({ of, ...props }: Props & { of: Agent[] }) {
	if (of.length === 0) return null;
	return (
		<ul>
			{of.map(agent => (
				<Branch key={agent.id} {...props} agent={agent} />
			))}
		</ul>
	);
}

/** Who answers to whom, from the people at the top down. */
export default function OrgChart(props: Props) {
	return (
		<section className="organigramma-scroll" aria-label="Organigramma">
			<ul className="org-tree">
				<li className="org-top">
					<div className="org-direzione">
						<span className="org-card-who">
							<span className="org-card-name">Direzione</span>
							<span className="org-card-role">Le persone che approvano</span>
						</span>
					</div>
					<Level {...props} of={props.agents.filter(({ reports_to }) => reports_to === null)} />
				</li>
			</ul>
		</section>
	);
}
