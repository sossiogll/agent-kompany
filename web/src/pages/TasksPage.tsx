import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type FormEvent,
	type ReactNode
} from "react";
import { Plus, Search } from "lucide-react";
import { useLocation, useParams } from "react-router";

import {
	agentsUrl,
	api,
	awaitsYou,
	canDo,
	COLUMNS,
	daPubblicareDi,
	moveTarget,
	pendingAttese,
	readyToStart,
	tasksUrl,
	useEvents,
	usePubblicazioni,
	useReloadOnNewDay,
	useRole,
	workingSince,
	type Agent,
	type Fase,
	type Task
} from "../api";
import { moveQuestion } from "../components/AttesaLine";
import InboxStrip from "../components/InboxStrip";
import TaskCard from "../components/TaskCard";
import TaskFields, { EMPTY_DRAFT, type TaskDraft } from "../components/TaskFields";
import TaskCalendarView from "../components/taskviews/TaskCalendarView";
import TaskListView from "../components/taskviews/TaskListView";
import TaskPeopleView from "../components/taskviews/TaskPeopleView";
import { createdAt, lastRunAt } from "../components/taskviews/shared";
import { taskViewOf, TasksTabs } from "../layout/SectionTabs";
import Button from "../ui/Button";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import { cx } from "../ui/cx";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

// Che cosa finirà in una colonna vuota.
const EMPTY: Record<Fase, string> = {
	backlog: "I task nuovi arrivano qui: spostali in Da fare per farli partire",
	"da-fare": "Trascina qui un task dal Backlog per farlo lavorare",
	"in-lavorazione": "Nessun agente sta lavorando",
	"da-confermare": "Niente da confermare",
	fatto: "Qui finiscono i task consegnati"
};

/** Quando il task si è mosso l'ultima volta: l'ultimo giro o la nascita. */
const recentOf = (task: Task) => Math.max(lastRunAt(task) ?? 0, createdAt(task) ?? 0);

/** Per la ricerca: minuscole e senza accenti, «Citabilità» → «citabilita». */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function NewTaskDialog({
	orgId,
	tasks,
	onCreated
}: {
	orgId: string;
	tasks: Task[] | null;
	onCreated: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
	const [agents, setAgents] = useState<Agent[] | null>(null);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			// Ogni task nuovo nasce nel Backlog: parte quando lo sposti in Da fare.
			await api("POST", tasksUrl(orgId), { ...draft, fase: "backlog" });
			setDraft(EMPTY_DRAFT);
			dialog.current?.close();
			onCreated();
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<>
			<Button
				icon={Plus}
				data-testid="new-task"
				onClick={() => {
					setError("");
					dialog.current?.showModal();
					// All'apertura: lo stato degli agenti di adesso, attivi o no.
					api<Agent[]>("GET", agentsUrl(orgId)).then(setAgents, () => setAgents([]));
				}}
			>
				Nuovo task
			</Button>
			<dialog ref={dialog} className="dialog" data-testid="new-dialog">
				<form className="dialog-body" onSubmit={submit}>
					<h2 className="dialog-title">Nuovo task</h2>
					<TaskFields value={draft} agents={agents} tasks={tasks} onChange={setDraft} />
					{error ? <p className="alert">{error}</p> : null}
					<div className="actions">
						<button type="submit" className="btn" disabled={pending}>
							Crea
						</button>
						<button
							type="button"
							className="btn secondary"
							onClick={() => dialog.current?.close()}
						>
							Annulla
						</button>
					</div>
				</form>
			</dialog>
		</>
	);
}

export default function TasksPage() {
	const { orgId = "" } = useParams();
	// Un lettore guarda: niente «Nuovo task», pulsanti o trascinamenti.
	const canWrite = canDo(useRole(orgId), "membro");
	// Le uscite di oggi e in ritardo, per «Aspetta te»: solo per chi le può segnare.
	const { pubblicazioni } = usePubblicazioni(orgId, canWrite);
	const [tasks, setTasks] = useState<Task[] | null>(null);
	// Per la vista «Per dipendente»: anche chi non ha task.
	const [agents, setAgents] = useState<Agent[]>([]);
	const view = taskViewOf(useLocation().search);
	const [started, setStarted] = useState<Record<string, string>>({});
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	const latest = useRef(0);
	const refreshing = useRef(false);
	const again = useRef(false);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [list, working, squad] = await Promise.all([
				api<Task[]>("GET", tasksUrl(orgId)),
				workingSince(orgId),
				api<Agent[]>("GET", agentsUrl(orgId)).catch(() => null)
			]);
			if (turn !== latest.current) return;
			setTasks(list);
			if (squad) setAgents(squad);
			setStarted(working);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setTasks(null);
		setQuery("");
		load();
	}, [load]);

	// Le voci del diario arrivano a raffica: una ricarica per volta, più una
	// alla fine se ne sono arrivate altre nel frattempo, per l'ultima riga e i
	// passi delle schede in lavorazione.
	const refresh = useCallback(() => {
		if (refreshing.current) {
			again.current = true;
			return;
		}
		refreshing.current = true;
		load().finally(() => {
			refreshing.current = false;
			if (again.current) {
				again.current = false;
				refresh();
			}
		});
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		else if (event.type === "activity" && event.data.orgId === orgId) refresh();
	});

	// Un'attesa con una data scatta alla mezzanotte di Roma senza nessun
	// evento: a quell'ora la bacheca si rilegge (e anche al ritorno nella
	// finestra, se il Mac dormiva a mezzanotte).
	useReloadOnNewDay(load);

	// Fra Backlog e Da fare, con un clic o trascinando la scheda. La bacheca
	// si ricarica da sé con l'evento del task.
	const [dragging, setDragging] = useState<Task | null>(null);
	const [dropOn, setDropOn] = useState<Fase | null>(null);
	const [moveError, setMoveError] = useState("");
	const move = useCallback(
		async (task: Task, fase: Fase) => {
			setMoveError("");
			try {
				await api("POST", `${tasksUrl(orgId, task.id)}/move`, { fase });
			} catch (failure) {
				setMoveError((failure as Error).message);
			}
		},
		[orgId]
	);
	const endDrag = () => {
		setDragging(null);
		setDropOn(null);
	};
	// In Da fare un task che aspetta ancora: si può, ma prima si chiede.
	const [asking, setAsking] = useState<Task | null>(null);
	const askMove = (task: Task, fase: Fase) => {
		if (fase === "da-fare" && pendingAttese(task).length > 0) setAsking(task);
		else move(task, fase);
	};

	// La ricerca, solo nel browser: titolo e richiesta. Dal più recente al più
	// vecchio: conta l'ultimo giro o, se non ne ha, quando è nato.
	const ordered = useMemo(
		() => (tasks ? [...tasks].sort((a, b) => recentOf(b) - recentOf(a)) : tasks),
		[tasks]
	);
	const shown = useMemo(() => {
		const words = fold(query).trim();
		if (!ordered || !words) return ordered;
		return ordered.filter(t => fold(`${t.titolo}\n${t.richiesta}`).includes(words));
	}, [ordered, query]);

	const card = (task: Task) => (
		<TaskCard
			key={task.id}
			task={task}
			orgId={orgId}
			started={started[task.id]}
			onMove={canWrite ? fase => askMove(task, fase) : undefined}
			onDragStart={() => setDragging(task)}
			onDragEnd={endDrag}
		/>
	);

	return (
		<section className="page tasks-page" data-testid="tasks-page" data-vista={view}>
			<TasksTabs
				orgId={orgId}
				view={view}
				action={
					<>
						<label className="search" data-testid="task-search-box">
							<Search size={15} aria-hidden="true" />
							<span className="sr-only">Cerca task</span>
							<input
								type="search"
								data-testid="task-search"
								placeholder="Cerca task…"
								value={query}
								onChange={e => setQuery(e.target.value)}
							/>
						</label>
						{canWrite ? (
							<NewTaskDialog orgId={orgId} tasks={tasks} onCreated={load} />
						) : null}
					</>
				}
			/>
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{moveError ? <ErrorState message={moveError} /> : null}
			{/* «Aspettano te» vale per chi può confermare, non per un lettore. */}
			{tasks && canWrite ? (
				<InboxStrip
					waiting={(ordered ?? tasks).filter(awaitsYou)}
					ready={tasks.filter(readyToStart)}
					daPubblicare={pubblicazioni ? daPubblicareDi(pubblicazioni, Date.now()) : []}
					orgId={orgId}
				/>
			) : null}
			{shown && view === "elenco" ? (
				<TaskListView tasks={shown} orgId={orgId} searching={Boolean(query.trim())} />
			) : null}
			{shown && view === "dipendenti" ? (
				<TaskPeopleView
					tasks={shown}
					agents={agents}
					orgId={orgId}
					searching={Boolean(query.trim())}
				/>
			) : null}
			{shown && view === "calendario" ? <TaskCalendarView tasks={shown} orgId={orgId} /> : null}
			{shown && view === "bacheca" ? (
				<div className="board">
					{COLUMNS.map(([fase, label]) => {
						const list = shown.filter(t => t.fase === fase);
						const accepts = dragging !== null && moveTarget(dragging) === fase;
						return (
							<section
								key={fase}
								className={cx("column", accepts && "drop-ok", dropOn === fase && "drop-on")}
								data-testid={`column-${fase}`}
								onDragOver={event => {
									if (!accepts) return;
									event.preventDefault();
									event.dataTransfer.dropEffect = "move";
									if (dropOn !== fase) setDropOn(fase);
								}}
								onDragLeave={event => {
									if (!event.currentTarget.contains(event.relatedTarget as Node | null))
										setDropOn(null);
								}}
								onDrop={event => {
									event.preventDefault();
									if (accepts && dragging) askMove(dragging, fase);
									endDrag();
								}}
							>
								<h2 className="col-head">
									<span
										className={`col-dot col-dot-${fase}`}
										aria-hidden="true"
									/>
									<span className="col-label">{label}</span>
									<span className="col-count" data-testid="col-count">
										{list.length}
									</span>
								</h2>
								{list.length === 0 ? (
									<EmptyState data-testid="column-empty">
										{query.trim() ? "Nessun task trovato" : EMPTY[fase]}
									</EmptyState>
								) : fase === "backlog" ? (
									<BacklogGroups list={list} card={card} />
								) : (
									list.map(card)
								)}
							</section>
						);
					})}
				</div>
			) : null}
			{!shown && !error ? <Loading /> : null}
			{asking ? (
				<MoveConfirm
					task={asking}
					onConfirm={() => {
						move(asking, "da-fare");
						setAsking(null);
					}}
					onCancel={() => setAsking(null)}
				/>
			) : null}
		</section>
	);
}

/**
 * Il Backlog in due gruppi: «Pronti» sopra (senza attese o con tutte
 * soddisfatte), «In attesa» sotto. Un gruppo vuoto non si mostra.
 */
function BacklogGroups({ list, card }: { list: Task[]; card: (task: Task) => ReactNode }) {
	const ready = list.filter(task => task.pronto !== false);
	const waiting = list.filter(task => task.pronto === false);
	return (
		<>
			{ready.length > 0 ? (
				<div className="col-group" data-testid="backlog-pronti">
					<h3 className="col-group-head">Pronti</h3>
					{ready.map(card)}
				</div>
			) : null}
			{waiting.length > 0 ? (
				<div className="col-group" data-testid="backlog-in-attesa">
					<h3 className="col-group-head">In attesa</h3>
					{waiting.map(card)}
				</div>
			) : null}
		</>
	);
}

/**
 * La conferma prima di spostare in Da fare un task con attese non soddisfatte
 * (con il pulsante della scheda o trascinandola): la decisione è della persona.
 */
function MoveConfirm({
	task,
	onConfirm,
	onCancel
}: {
	task: Task;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const box = dialog.current;
		if (box && !box.open) box.showModal();
	}, []);
	return (
		<dialog
			ref={dialog}
			className="dialog"
			data-testid="move-attese-confirm"
			aria-labelledby="move-attese-title"
			onClose={onCancel}
		>
			<div className="dialog-body">
				<h2 className="dialog-title" id="move-attese-title">
					Sposta in Da fare
				</h2>
				<p className="move-attese-text">
					<b>{task.titolo}</b>
				</p>
				<p className="move-attese-text">{moveQuestion(task)}</p>
				<div className="actions">
					<Button data-testid="move-attese-ok" onClick={onConfirm}>
						Avvia lo stesso
					</Button>
					<Button variant="secondary" data-testid="move-attese-annulla" onClick={onCancel}>
						Annulla
					</Button>
				</div>
			</div>
		</dialog>
	);
}
