import type { AgentState } from "../api";
import { cx } from "./cx";
import { avatarColor, initialOf } from "./names";
import StatusDot from "./StatusDot";

interface Props {
	name: string;
	// sm 20 px (schede), md 24 px (sidebar), lg 34 px (dettagli), xl 44 px
	// (intestazione dell'agente).
	size?: "sm" | "md" | "lg" | "xl";
	// Con lo stato, il pallino in basso a destra.
	state?: AgentState;
	className?: string;
}

/** L'iniziale del nome su un tondo di colore fisso per quel nome, con il pallino dello stato. */
export default function Avatar({ name, size = "md", state, className }: Props) {
	return (
		<span
			className={cx("avatar", `avatar-${size}`, `avatar-c${avatarColor(name)}`, className)}
			aria-hidden="true"
		>
			{initialOf(name)}
			{state ? <StatusDot state={state} className="avatar-dot" /> : null}
		</span>
	);
}
