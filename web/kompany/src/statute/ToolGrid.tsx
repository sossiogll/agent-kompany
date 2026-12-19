import { Link } from "react-router";

import Chip from "@shared/ui/Chip";

import { withTool, type Agent } from "./document";
import { useOpenStatute } from "./drafts";
import { CLASSES, labelOf } from "./labels";

interface Props {
	agent: Agent;
	onChange: (change: Pick<Agent, "tools">) => void;
}

/** The tools the statute allows, one per row, and the phases, one per column: a tick gives the tool in that phase. */
export default function ToolGrid({ agent, onChange }: Props) {
	const { document, paths } = useOpenStatute();
	const { phases } = document;
	const tools = Object.entries(document.actions).sort(([a], [b]) => a.localeCompare(b));

	if (phases.length === 0)
		return (
			<p className="hint">
				Prima servono le <Link to={paths.phases}>fasi</Link>.
			</p>
		);
	if (tools.length === 0)
		return (
			<p className="hint">
				Lo statuto non concede ancora nessuno strumento: sceglili in <Link to={paths.tools}>Strumenti</Link>.
			</p>
		);
	return (
		<div className="k-scroll">
			<table className="k-table">
				<thead>
					<tr>
						<th scope="col">Strumento</th>
						{phases.map(phase => (
							<th key={phase.id} scope="col">
								{phase.name}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{tools.map(([tool, action]) => (
						<tr key={tool}>
							<th scope="row">
								<span className="mono">{tool}</span> <Chip>{labelOf(CLASSES, action.class)}</Chip>
							</th>
							{phases.map(phase => (
								<td key={phase.id}>
									<input
										type="checkbox"
										aria-label={`${tool} in ${phase.name}`}
										checked={agent.tools[phase.id]?.includes(tool) ?? false}
										onChange={() => onChange({ tools: withTool(agent, phase.id, tool).tools })}
									/>
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
