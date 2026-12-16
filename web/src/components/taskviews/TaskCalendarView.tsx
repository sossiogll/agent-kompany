import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import type { Task } from "../../api";
import Button from "../../ui/Button";
import { cx } from "../../ui/cx";
import { createdAt, dayKey, lastRunAt, TaskLink } from "./shared";

type Mode = "creati" | "lavorati";

// In una casella se ne vedono 3: il resto lo dice «+N», e il giorno scelto
// li elenca tutti sotto il calendario.
const PER_DAY = 3;
const WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const MONTH = new Intl.DateTimeFormat("it-IT", { month: "long", year: "numeric" });
const LONG_DAY = new Intl.DateTimeFormat("it-IT", {
	weekday: "long",
	day: "numeric",
	month: "long"
});

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Le caselle del mese, da lunedì: anche i giorni del mese prima e dopo che
// completano le settimane.
function monthDays(year: number, month: number): Date[] {
	const first = new Date(year, month, 1);
	const offset = (first.getDay() + 6) % 7;
	const start = new Date(year, month, 1 - offset);
	const last = new Date(year, month + 1, 0);
	const cells = offset + last.getDate();
	const total = Math.ceil(cells / 7) * 7;
	return Array.from(
		{ length: total },
		(_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
	);
}

/**
 * I task su un calendario mensile, nel giorno in cui sono nati o in quello
 * del loro ultimo giro. Un clic su un giorno ne elenca i task sotto.
 */
export default function TaskCalendarView({ tasks, orgId }: { tasks: Task[]; orgId: string }) {
	const today = new Date();
	const [month, setMonth] = useState({ year: today.getFullYear(), month: today.getMonth() });
	const [mode, setMode] = useState<Mode>("creati");
	const [chosen, setChosen] = useState(dayKey(today));

	const byDay = useMemo(() => {
		const map = new Map<string, Task[]>();
		for (const task of tasks) {
			const time = mode === "creati" ? createdAt(task) : lastRunAt(task);
			if (time === null) continue;
			const key = dayKey(time);
			map.set(key, [...(map.get(key) ?? []), task]);
		}
		return map;
	}, [tasks, mode]);

	const days = monthDays(month.year, month.month);
	const shift = (delta: number) =>
		setMonth(({ year, month: m }) => {
			const next = new Date(year, m + delta, 1);
			return { year: next.getFullYear(), month: next.getMonth() };
		});
	const chosenTasks = byDay.get(chosen) ?? [];
	const chosenDate = new Date(`${chosen}T12:00:00`);

	return (
		<div className="tv-calendar" data-testid="task-calendar-view">
			<div className="tv-toolbar">
				<div className="tv-month">
					<Button
						variant="secondary"
						icon={ChevronLeft}
						aria-label="Mese prima"
						data-testid="cal-prev"
						onClick={() => shift(-1)}
					/>
					<h2 className="tv-month-name" data-testid="cal-month">
						{capital(MONTH.format(new Date(month.year, month.month, 1)))}
					</h2>
					<Button
						variant="secondary"
						icon={ChevronRight}
						aria-label="Mese dopo"
						data-testid="cal-next"
						onClick={() => shift(1)}
					/>
					<Button
						variant="secondary"
						data-testid="cal-today"
						onClick={() => {
							setMonth({ year: today.getFullYear(), month: today.getMonth() });
							setChosen(dayKey(today));
						}}
					>
						Oggi
					</Button>
				</div>
				<div className="tv-switch" role="group" aria-label="Quale giorno">
					{(
						[
							["creati", "Creati"],
							["lavorati", "Ultimo giro"]
						] as [Mode, string][]
					).map(([id, label]) => (
						<button
							key={id}
							type="button"
							className={cx("tv-switch-btn", mode === id && "on")}
							aria-pressed={mode === id}
							data-testid={`cal-mode-${id}`}
							onClick={() => setMode(id)}
						>
							{label}
						</button>
					))}
				</div>
			</div>
			<div className="box tv-cal-grid" role="grid" aria-label="Calendario dei task">
				{WEEKDAYS.map(name => (
					<span key={name} className="tv-weekday" role="columnheader">
						{name}
					</span>
				))}
				{days.map(date => {
					const key = dayKey(date);
					const list = byDay.get(key) ?? [];
					const outside = date.getMonth() !== month.month;
					return (
						<div
							key={key}
							role="gridcell"
							className={cx(
								"tv-day",
								outside && "outside",
								key === dayKey(today) && "today",
								key === chosen && "chosen"
							)}
							data-testid="cal-day"
							data-day={key}
						>
							<button
								type="button"
								className="tv-day-num"
								aria-label={`${LONG_DAY.format(date)}: ${list.length === 1 ? "1 task" : `${list.length} task`}`}
								aria-pressed={key === chosen}
								onClick={() => setChosen(key)}
							>
								{date.getDate()}
								{list.length > 0 ? (
									<span className="tv-day-count" data-testid="cal-count">
										{list.length}
									</span>
								) : null}
							</button>
							<div className="tv-day-tasks">
								{list.slice(0, PER_DAY).map(task => (
									<TaskLink key={task.id} task={task} orgId={orgId} />
								))}
								{list.length > PER_DAY ? (
									<button
										type="button"
										className="tv-more"
										onClick={() => setChosen(key)}
									>
										+{list.length - PER_DAY}
									</button>
								) : null}
							</div>
						</div>
					);
				})}
			</div>
			<section className="box tv-day-list" data-testid="cal-day-list">
				<h2 className="box-title">
					{capital(LONG_DAY.format(chosenDate))} ·{" "}
					{mode === "creati" ? "creati" : "ultimo giro"}
				</h2>
				{chosenTasks.length === 0 ? (
					<p className="hint">Nessun task in questo giorno.</p>
				) : (
					<ul className="tv-day-items">
						{chosenTasks.map(task => (
							<li key={task.id}>
								<TaskLink task={task} orgId={orgId} />
								{task.agente ? <span className="hint"> · {task.agente}</span> : null}
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}
