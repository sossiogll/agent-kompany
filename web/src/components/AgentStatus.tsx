import { minutesSince, STATE_LABELS, useNow, type Agent } from "../api";
import StatusDot from "../ui/StatusDot";

/** «12 min»: si ridisegna ogni 30 s, senza chiedere nulla al server. */
export function Minutes({ from }: { from: string }) {
	return <>{minutesSince(from, useNow(30_000))}</>;
}

/** Lo stato di un agente con il suo pallino: «Al lavoro da 12 min», «Aspetta te». */
export default function AgentStatus({ agent }: { agent: Pick<Agent, "stato" | "lavoro"> }) {
	return (
		<span className={`status status-${agent.stato}`} data-testid="agent-status">
			<StatusDot state={agent.stato} />
			{STATE_LABELS[agent.stato] ?? agent.stato}
			{agent.stato === "al-lavoro" && agent.lavoro ? (
				<>
					{" da "}
					<Minutes from={agent.lavoro.since} />
				</>
			) : null}
		</span>
	);
}
