import { Link } from "react-router";

import { phaseLabel, taskPage, type Fase, type Task } from "../../api";
import { cx } from "../../ui/cx";

const DAY = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short" });
const DAY_TIME = new Intl.DateTimeFormat("it-IT", {
	day: "numeric",
	month: "short",
	hour: "2-digit",
	minute: "2-digit"
});

/** «12 nov», vuoto se la data non si legge. */
export function shortDate(value: string | number | null | undefined): string {
	if (value === null || value === undefined || value === "") return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : DAY.format(date);
}

/** «12 nov, 09:30», vuoto se la data non si legge. */
export function dateTime(value: string | number | null | undefined): string {
	if (value === null || value === undefined || value === "") return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : DAY_TIME.format(date);
}

/** Il momento in cui il task è nato, in millisecondi; null se non si legge. */
export function createdAt(task: Task): number | null {
	const time = Date.parse(task.creato);
	return Number.isNaN(time) ? null : time;
}

/** L'ultimo momento di lavoro: la fine (o l'inizio) dell'ultimo giro; null se non ne ha. */
export function lastRunAt(task: Task): number | null {
	const giri = task.giri ?? [];
	if (giri.length === 0) return null;
	return Math.max(...giri.map(g => g.a ?? g.da));
}

/** Il giorno in ora locale, «2026-11-15»: la chiave dei giorni del calendario. */
export function dayKey(time: number | Date): string {
	const date = new Date(time);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Il pallino della fase, con il nome per chi legge con lo schermo. */
export function PhaseDot({ fase, label = false }: { fase: Fase; label?: boolean }) {
	return (
		<span className="tv-phase">
			<span className={cx("col-dot", `col-dot-${fase}`)} aria-hidden="true" />
			{label ? phaseLabel(fase) : <span className="sr-only">{phaseLabel(fase)}</span>}
		</span>
	);
}

/** Il titolo del task che porta al suo dettaglio, col pallino della fase. */
export function TaskLink({
	task,
	orgId,
	className
}: {
	task: Task;
	orgId: string;
	className?: string;
}) {
	return (
		<Link
			className={cx("tv-task", className)}
			to={taskPage(orgId, task.id)}
			data-testid="tv-task"
			title={task.titolo}
		>
			<PhaseDot fase={task.fase} />
			<span className="tv-task-title">{task.titolo}</span>
		</Link>
	);
}
