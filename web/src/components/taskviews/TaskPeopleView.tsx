import { Link } from "react-router";

import { agentPage, COLUMNS, STATE_LABELS, type Agent, type Task } from "../../api";
import Avatar from "../../ui/Avatar";
import { cx } from "../../ui/cx";
import EmptyState from "../../ui/EmptyState";
import { PhaseDot, TaskLink } from "./shared";

// In Fatto se ne vedono i più recenti (la lista arriva già dal più nuovo): il
// resto lo dice il numero.
const DONE_SHOWN = 3;

interface Row {
	nome: string;
	agent: Agent | null;
	tasks: Task[];
}

/**
 * Una riga per dipendente, con i suoi task divisi per fase: si vede chi è
 * carico e chi è libero. Ci sono anche i dipendenti senza task e, in fondo,
 * i task senza dipendente.
 */
export default function TaskPeopleView({
	tasks,
	agents,
	orgId,
	searching
}: {
	tasks: Task[];
	agents: Agent[];
	orgId: string;
	searching: boolean;
}) {
	const key = (nome: string) => nome.trim().toLowerCase();
	const rows: Row[] = [...agents]
		.sort((a, b) => a.nome.localeCompare(b.nome, "it"))
		.map(agent => ({
			nome: agent.nome,
			agent,
			tasks: tasks.filter(t => key(t.agente) === key(agent.nome))
		}));
	// Task di un dipendente che non c'è più, o di nessuno.
	const known = new Set(agents.map(a => key(a.nome)));
	const others = new Map<string, Task[]>();
	for (const task of tasks) {
		if (known.has(key(task.agente))) continue;
		const nome = task.agente.trim();
		others.set(nome, [...(others.get(nome) ?? []), task]);
	}
	for (const [nome, list] of others) rows.push({ nome, agent: null, tasks: list });
	// Cercando, solo chi ha task trovati.
	const shown = searching ? rows.filter(row => row.tasks.length > 0) : rows;

	if (shown.length === 0)
		return (
			<EmptyState data-testid="tv-empty">
				{searching ? "Nessun task trovato" : "Nessun dipendente e nessun task"}
			</EmptyState>
		);

	return (
		<div className="box tv-people" data-testid="task-people-view">
			<div className="tv-people-head" aria-hidden="true">
				<span>Dipendente</span>
				{COLUMNS.map(([fase, label]) => (
					<span key={fase}>
						<PhaseDot fase={fase} /> {label}
					</span>
				))}
			</div>
			{shown.map(row => (
				<section
					key={row.nome || "nessuno"}
					className={cx("tv-person", row.agent && !row.agent.attivo && "off")}
					data-testid="tv-person"
					data-nome={row.nome}
					aria-label={row.nome || "Senza dipendente"}
				>
					<div className="tv-person-who">
						<Avatar name={row.nome || "?"} state={row.agent?.stato} />
						<span className="tv-person-text">
							{row.agent ? (
								<Link className="tv-person-name" to={agentPage(orgId, row.nome)}>
									{row.nome}
								</Link>
							) : (
								<span className="tv-person-name">{row.nome || "Senza dipendente"}</span>
							)}
							<span className="hint">
								{row.agent
									? (STATE_LABELS[row.agent.stato] ?? row.agent.stato)
									: row.nome
										? "Non più fra i dipendenti"
										: "Task da assegnare"}
								{" · "}
								{row.tasks.length === 1 ? "1 task" : `${row.tasks.length} task`}
							</span>
						</span>
					</div>
					{COLUMNS.map(([fase, label]) => {
						const list = row.tasks.filter(t => t.fase === fase);
						const visible = fase === "fatto" ? list.slice(0, DONE_SHOWN) : list;
						return (
							<div key={fase} className="tv-cell" data-testid={`tv-cell-${fase}`}>
								<span className="tv-cell-label">
									<PhaseDot fase={fase} /> {label}
								</span>
								<span className="tv-count" data-testid="tv-count">
									{list.length}
								</span>
								{visible.map(task => (
									<TaskLink key={task.id} task={task} orgId={orgId} />
								))}
								{list.length > visible.length ? (
									<span className="hint">e altri {list.length - visible.length}</span>
								) : null}
							</div>
						);
					})}
				</section>
			))}
		</div>
	);
}
