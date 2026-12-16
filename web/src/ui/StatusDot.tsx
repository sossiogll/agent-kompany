import type { AgentState } from "../api";
import { cx } from "./cx";

/**
 * Il pallino dello stato di un agente: verde al lavoro, blu grigio in coda,
 * arancio quando aspetta Alessandro, grigio libero, grigio barrato disattivato,
 * anello arancio vuoto in pausa.
 * Solo decorazione: lo stato si scrive sempre anche a parole.
 */
export default function StatusDot({ state, className }: { state: AgentState; className?: string }) {
	return (
		<span className={cx("status-dot", `status-dot-${state}`, className)} aria-hidden="true" />
	);
}
