import { Activity, ArrowLeft, ArrowRight } from "lucide-react";
import { Link } from "react-router";

import {
	agentPage,
	awaitsYou,
	formatCost,
	MOVE_LABELS,
	moveTarget,
	pendingAttese,
	readyToStart,
	taskPage,
	useNow,
	type Fase,
	type Task
} from "../api";
import Avatar from "../ui/Avatar";
import Chip from "../ui/Chip";
import { cx } from "../ui/cx";
import { Minutes } from "./AgentStatus";
import AttesaLine from "./AttesaLine";

const DAY = new Intl.DateTimeFormat("it-IT", { year: "numeric", month: "numeric", day: "numeric" });
const SHORT_DATE = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short" });

/** «oggi», «ieri» o «9 nov», nel fuso del browser. */
export function dayLabel(iso: string, now: number): string {
	const at = Date.parse(iso);
	if (!Number.isFinite(at)) return "";
	const day = DAY.format(at);
	if (day === DAY.format(now)) return "oggi";
	if (day === DAY.format(now - 86_400_000)) return "ieri";
	return SHORT_DATE.format(at);
}

function Day({ iso }: { iso: string }) {
	return <>{dayLabel(iso, useNow(60_000))}</>;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Una scheda della bacheca (bozza direzioni.html, A): titolo, avatar e nome
 * dell'agente, il costo quando c'è. In lavorazione anche l'ultima riga del
 * diario, la fase, i minuti e i passi; da confermare il bordo arancio e i
 * documenti proposti. Tutta la scheda apre il task, il nome apre l'agente.
 * `started`: da quando l'agente lavora a questo task, se ci lavora. Nel
 * Backlog e in Da fare la scheda si trascina e ha il pulsante per passare
 * all'altra colonna (`onMove`). Nel Backlog la riga dell'attesa più
 * vincolante, se ne manca qualcuna, o «Pronto» se le attese ci sono tutte.
 */
export default function TaskCard({
	task,
	orgId,
	started,
	onMove,
	onDragStart,
	onDragEnd
}: {
	task: Task;
	orgId: string;
	started?: string;
	onMove?: (fase: Fase) => void;
	onDragStart?: () => void;
	onDragEnd?: () => void;
}) {
	const target = onMove ? moveTarget(task) : null;
	const running = task.fase === "in-lavorazione" && Boolean(started) && !task.errore;
	const waiting = awaitsYou(task);
	const documents = task.numeroDocumenti ?? task.documenti?.length ?? 0;
	const steps = task.passi ?? 0;
	const cost = typeof task.costo === "number" ? formatCost(task.costo) : "";
	const pending = task.fase === "backlog" ? pendingAttese(task) : [];
	const ready = readyToStart(task);

	// Accanto al nome: la fase del giro, «in coda», «aspetta le tue conferme»
	// (troppi piani dell'agente da confermare) o i documenti consegnati.
	let detail = "";
	if (task.aspettaPiani && !task.errore) detail = "aspetta le tue conferme";
	else if (task.fase === "in-lavorazione" && !task.errore)
		detail = running ? task.lavoro || "analisi" : "in coda";
	// Confermato (o con modifiche chieste): il giro aspetta il suo turno.
	else if (task.fase === "da-confermare" && task.inCoda && !task.errore) detail = "in coda";
	else if (task.fase === "fatto")
		detail = task.sviluppo?.ramo
			? `${task.sviluppo.file?.length ?? 0} file`
			: `${task.consegnati.length} md`;

	// A destra: minuti e passi del giro, se no il costo, se no il giorno (da fare).
	let side = null;
	if (running)
		side = (
			<>
				<Minutes from={started!} />
				{` · ${plural(steps, "passo", "passi")}`}
			</>
		);
	else if (cost) side = cost;
	else if (task.fase === "da-fare" || task.fase === "backlog") side = <Day iso={task.creato} />;

	return (
		<article
			className={cx("task-card", waiting && "attention", target && "movable")}
			data-testid="task-card"
			draggable={Boolean(target)}
			onDragStart={
				target
					? event => {
							event.dataTransfer.effectAllowed = "move";
							event.dataTransfer.setData("text/plain", task.id);
							onDragStart?.();
						}
					: undefined
			}
			onDragEnd={target ? onDragEnd : undefined}
		>
			<Link className="task-card-title" data-testid="task-link" to={taskPage(orgId, task.id)}>
				{task.titolo}
			</Link>
			{running && task.ultimo ? (
				<p className="task-card-now" data-testid="card-now">
					<Activity size={15} aria-hidden="true" />
					<span>{task.ultimo}</span>
				</p>
			) : null}
			{waiting && documents > 0 ? (
				<div className="task-card-meta">
					<Chip tone="warn">
						{plural(documents, "documento proposto", "documenti proposti")}
					</Chip>
				</div>
			) : null}
			{pending.length > 0 ? <AttesaLine attese={pending} /> : null}
			{task.errore || task.tipo === "punto" || ready ? (
				<div className="task-card-meta">
					{ready ? (
						<Chip tone="ok" data-testid="card-pronto">
							Pronto
						</Chip>
					) : null}
					{task.errore ? <Chip tone="err">Errore</Chip> : null}
					{task.tipo === "punto" ? (
						<Chip tone="neutral" data-testid="card-punto">
							Punto
						</Chip>
					) : null}
				</div>
			) : null}
			<div className="task-card-meta">
				{task.agente ? (
					<Link
						className="task-card-agent"
						data-testid="card-agent-link"
						to={agentPage(orgId, task.agente)}
					>
						<Avatar name={task.agente} size="sm" />
						<span className="task-card-who">
							{task.agente}
							{detail ? ` · ${detail}` : null}
						</span>
					</Link>
				) : (
					<Chip tone="sel">Nessun agente</Chip>
				)}
				{side ? <span className="task-card-side">{side}</span> : null}
			</div>
			{target ? (
				<button
					type="button"
					className="task-card-move"
					data-testid="card-move"
					onClick={() => onMove?.(target)}
				>
					{target === "da-fare" ? (
						<ArrowRight size={14} aria-hidden="true" />
					) : (
						<ArrowLeft size={14} aria-hidden="true" />
					)}
					{MOVE_LABELS[target]}
				</button>
			) : null}
		</article>
	);
}
