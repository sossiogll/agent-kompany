import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Link } from "react-router";

import {
	COLUMNS,
	formatCost,
	pendingAttese,
	readyToStart,
	taskPage,
	type Task
} from "../../api";
import Chip from "../../ui/Chip";
import EmptyState from "../../ui/EmptyState";
import AttesaLine, { attesaShort, byBinding } from "../AttesaLine";
import { createdAt, dateTime, lastRunAt, PhaseDot, shortDate } from "./shared";

type Key = "titolo" | "agente" | "fase" | "attesa" | "creatoDa" | "creato" | "ultimo" | "costo";

const HEADS: [Key, string][] = [
	["titolo", "Titolo"],
	["agente", "Dipendente"],
	["fase", "Fase"],
	["attesa", "Attesa"],
	["creatoDa", "Creato da"],
	["creato", "Creato"],
	["ultimo", "Ultimo giro"],
	["costo", "Costo"]
];

const PHASE_ORDER = new Map(COLUMNS.map(([fase], index) => [fase, index]));
const text = (value: string) => value.toLocaleLowerCase("it");

// Le attese che mancano contano solo nel Backlog: fuori il task è già partito.
const pendingOf = (task: Task) => (task.fase === "backlog" ? pendingAttese(task) : []);

// L'attesa per l'ordine: prima le condizioni, poi i task, poi le date (dalla
// più vicina), poi i pronti; senza attese in fondo.
function attesaKey(task: Task): string | null {
	const pending = pendingOf(task);
	if (pending.length > 0) {
		const [first] = byBinding(pending);
		const rank = { condizione: 0, task: 1, data: 2 }[first.tipo];
		return `0${rank}${first.tipo === "data" ? first.data : text(attesaShort(first))}`;
	}
	return readyToStart(task) ? "1" : null;
}

// Il valore su cui si ordina; i vuoti vanno sempre in fondo.
function valueOf(task: Task, key: Key): string | number | null {
	switch (key) {
		case "titolo":
			return text(task.titolo);
		case "agente":
			return task.agente ? text(task.agente) : null;
		case "fase":
			return PHASE_ORDER.get(task.fase) ?? null;
		case "attesa":
			return attesaKey(task);
		case "creatoDa":
			return task.creatoDa ? text(task.creatoDa) : null;
		case "creato":
			return createdAt(task);
		case "ultimo":
			return lastRunAt(task);
		case "costo":
			return typeof task.costo === "number" ? task.costo : null;
	}
}

/**
 * L'elenco dei task in tabella: titolo, dipendente, fase, l'attesa (nel
 * Backlog), chi l'ha creato, quando, l'ultimo giro e il costo. Un clic sull'intestazione ordina, un
 * altro inverte. Di partenza i più nuovi in cima.
 */
export default function TaskListView({
	tasks,
	orgId,
	searching
}: {
	tasks: Task[];
	orgId: string;
	searching: boolean;
}) {
	const [sort, setSort] = useState<{ key: Key; down: boolean }>({ key: "creato", down: true });

	const rows = useMemo(() => {
		const sign = sort.down ? -1 : 1;
		return [...tasks].sort((a, b) => {
			const x = valueOf(a, sort.key);
			const y = valueOf(b, sort.key);
			if (x === null && y === null) return 0;
			if (x === null) return 1;
			if (y === null) return -1;
			const order =
				typeof x === "number" && typeof y === "number"
					? x - y
					: String(x).localeCompare(String(y), "it");
			return order * sign;
		});
	}, [tasks, sort]);

	if (tasks.length === 0)
		return (
			<EmptyState data-testid="tv-empty">
				{searching ? "Nessun task trovato" : "Nessun task: crealo con «Nuovo task»"}
			</EmptyState>
		);

	return (
		<div className="box tv-table-box" data-testid="task-list-view">
			<table className="tv-table">
				<thead>
					<tr>
						{HEADS.map(([key, label]) => {
							const on = sort.key === key;
							return (
								<th
									key={key}
									scope="col"
									aria-sort={on ? (sort.down ? "descending" : "ascending") : "none"}
									className={key === "costo" ? "tv-num" : undefined}
								>
									<button
										type="button"
										className="tv-sort"
										data-testid={`tv-sort-${key}`}
										onClick={() =>
											setSort(prev =>
												prev.key === key
													? { key, down: !prev.down }
													: { key, down: key === "creato" || key === "ultimo" || key === "costo" }
											)
										}
									>
										{label}
										{on ? (
											sort.down ? (
												<ArrowDown size={13} aria-hidden="true" />
											) : (
												<ArrowUp size={13} aria-hidden="true" />
											)
										) : null}
									</button>
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody>
					{rows.map(task => {
						const ultimo = lastRunAt(task);
						return (
							<tr key={task.id} data-testid="tv-row">
								<td className="tv-title">
									<Link to={taskPage(orgId, task.id)}>{task.titolo}</Link>
									{task.errore ? <span className="tv-flag tv-flag-error">errore</span> : null}
								</td>
								<td>{task.agente || <span className="hint">—</span>}</td>
								<td>
									<PhaseDot fase={task.fase} label />
								</td>
								<td className="tv-attesa">
									{pendingOf(task).length > 0 ? (
										<AttesaLine attese={pendingOf(task)} testId="tv-attesa" />
									) : readyToStart(task) ? (
										<Chip tone="ok" data-testid="tv-pronto">
											Pronto
										</Chip>
									) : (
										<span className="hint">—</span>
									)}
								</td>
								<td>{task.creatoDa || <span className="hint">—</span>}</td>
								<td title={dateTime(task.creato)}>{shortDate(task.creato)}</td>
								<td title={ultimo ? dateTime(ultimo) : undefined}>
									{ultimo ? shortDate(ultimo) : <span className="hint">—</span>}
								</td>
								<td className="tv-num">
									{typeof task.costo === "number" ? (
										formatCost(task.costo)
									) : (
										<span className="hint">—</span>
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
