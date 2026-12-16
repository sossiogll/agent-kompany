import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type ReactNode
} from "react";
import { Activity, CircleCheck, Coins, Hourglass, type LucideIcon } from "lucide-react";
import { Link, useParams } from "react-router";

import {
	agentPage,
	agentsUrl,
	api,
	aziendaPage,
	awaitsYou,
	canDo,
	COLUMNS,
	daPubblicareDi,
	dashboardUrl,
	formatCost,
	formatDateTime,
	taskPage,
	tasksUrl,
	ultimoPunto,
	useAzienda,
	useEvents,
	usePubblicazioni,
	useRole,
	valoreLabel,
	type Agent,
	type Azienda,
	type DashboardStats,
	type Task
} from "../api";
import AgentStatus from "../components/AgentStatus";
import CountUp from "../components/CountUp";
import InboxStrip from "../components/InboxStrip";
import MarkdownText from "../components/MarkdownText";
import PhaseChip from "../components/PhaseChip";
import { Cuboid, Scene, useGrown } from "../components/Scene3D";
import Avatar from "../ui/Avatar";
import Card from "../ui/Card";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import { useTilt } from "../ui/motion";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

// Altezze massime dei solidi, in px.
const PIPELINE_MAX = 150;
const SPEND_MAX = 130;
// Un giorno senza spesa o una colonna vuota si vedono comunque, bassi.
const FLOOR_HEIGHT = 4;

const count = (n: number) => String(Math.round(n));

const DAY_SHORT = new Intl.DateTimeFormat("it-IT", {
	weekday: "short",
	day: "numeric",
	month: "short",
	timeZone: "UTC"
});
// «2026-11-09» → «lun 9 nov», senza passare dal fuso del browser.
const dayLabel = (giorno: string) => {
	const [y, m, d] = giorno.split("-").map(Number);
	return DAY_SHORT.format(Date.UTC(y, m - 1, d, 12));
};

const TODAY = new Intl.DateTimeFormat("it-IT", {
	weekday: "long",
	day: "numeric",
	month: "long"
});

function minutes(ms: number | null) {
	if (ms === null) return "—";
	const min = Math.round(ms / 60_000);
	if (min < 1) return "meno di 1 min";
	if (min < 60) return `${min} min`;
	return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** «1 agente libero», «3 agenti liberi», «nessun agente attivo». */
function freeLabel(agents: Agent[]) {
	const n = agents.filter(a => a.attivo).length;
	if (n === 0) return "nessun agente attivo";
	return n === 1 ? "1 agente libero" : `${n} agenti liberi`;
}

/** Le prime righe della missione (markdown): il resto sta nella pagina Azienda. */
const MISSION_LINES = 4;
const firstLines = (text: string) =>
	text
		.split("\n")
		.filter(line => line.trim())
		.slice(0, MISSION_LINES)
		.join("\n\n");

const SCADENZA = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", timeZone: "UTC" });
// «2026-12-31» → «31 dic», senza passare dal fuso del browser.
const scadenzaLabel = (giorno: string) => {
	const [y, m, d] = giorno.split("-").map(Number);
	return SCADENZA.format(Date.UTC(y, m - 1, d, 12));
};

/** Missione, obiettivi attivi e ultimo punto della situazione, in cima alla Dashboard. */
function AziendaBox({ orgId, azienda }: { orgId: string; azienda: Azienda }) {
	const goals = azienda.obiettivi.filter(o => o.stato === "attivo");
	const last = ultimoPunto(azienda);
	if (!azienda.missione.trim() && goals.length === 0 && !last) return null;
	return (
		<Card as="section" className="dash-box dash-azienda" data-testid="dash-azienda">
			<div>
				<h2 className="box-title">Missione</h2>
				{azienda.missione.trim() ? (
					<MarkdownText
						className="dash-mission"
						testId="dash-mission"
						text={firstLines(azienda.missione)}
					/>
				) : (
					<p className="hint">Non c'è ancora una missione.</p>
				)}
				<Link className="dash-more" to={aziendaPage(orgId)} data-testid="dash-azienda-link">
					Apri la pagina Azienda
				</Link>
			</div>
			<div>
				<h2 className="box-title">Obiettivi attivi</h2>
				{goals.length === 0 ? (
					<p className="hint">Nessun obiettivo attivo.</p>
				) : (
					<ul className="dash-goals" data-testid="dash-goals">
						{goals.map(goal => (
							<li key={goal.id}>
								<span className="dash-link">{goal.titolo}</span>
								{goal.scadenza ? (
									<span className="hint">entro il {scadenzaLabel(goal.scadenza)}</span>
								) : null}
							</li>
						))}
					</ul>
				)}
				{last ? (
					<p className="dash-last" data-testid="dash-punto">
						Ultimo punto:{" "}
						<Link className="dash-link" to={aziendaPage(orgId, last.obiettivo.id)}>
							{last.obiettivo.titolo}
						</Link>{" "}
						<span className="hint">
							{last.punto.valore !== null
								? `${valoreLabel(last.punto.valore, last.obiettivo.traguardo)} · `
								: ""}
							{formatDateTime(Date.parse(last.punto.at))}
						</span>
					</p>
				) : null}
			</div>
		</Card>
	);
}

/** Un numero grande in un riquadro che si inclina sotto il mouse. */
function Kpi({
	icon: Icon,
	label,
	value,
	format,
	tone,
	testId,
	children
}: {
	icon: LucideIcon;
	label: string;
	value: number;
	format: (n: number) => string;
	tone: string;
	testId: string;
	children: ReactNode;
}) {
	const tilt = useTilt<HTMLDivElement>(7);
	return (
		<div ref={tilt} className={cx("kpi", `kpi-${tone}`)} data-testid={testId}>
			<span className="kpi-icon" aria-hidden="true">
				<Icon size={18} />
			</span>
			<span className="kpi-label">{label}</span>
			<b className="kpi-value">
				<CountUp value={value} format={format} testId={`${testId}-value`} />
			</b>
			<span className="kpi-sub">{children}</span>
			<span className="kpi-sheen" aria-hidden="true" />
		</div>
	);
}

/** I task per colonna, come quattro solidi. */
function Pipeline({ tasks }: { tasks: Task[] }) {
	const grown = useGrown();
	const counts = COLUMNS.map(([fase, label]) => ({
		fase,
		label,
		n: tasks.filter(task => task.fase === fase).length
	}));
	const top = Math.max(1, ...counts.map(c => c.n));
	return (
		<Card as="section" className="dash-box dash-pipeline" data-testid="dash-pipeline">
			<h2 className="box-title">I task, colonna per colonna</h2>
			<Scene className="scene-pipeline">
				{counts.map((c, i) => (
					<Cuboid
						key={c.fase}
						index={i}
						tone={c.fase}
						height={grown ? Math.max(FLOOR_HEIGHT, (c.n / top) * PIPELINE_MAX) : 0}
					/>
				))}
			</Scene>
			<ul className="dash-legend">
				{counts.map(c => (
					<li key={c.fase} data-testid={`dash-col-${c.fase}`}>
						<span className={`legend-dot legend-${c.fase}`} aria-hidden="true" />
						<span className="legend-label">{c.label}</span>
						<b className="legend-n">
							<CountUp value={c.n} format={count} />
						</b>
					</li>
				))}
			</ul>
		</Card>
	);
}

/** La spesa degli ultimi 14 giorni, un solido per giorno; sopra, il giorno indicato. */
function Spend({ giorni }: { giorni: DashboardStats["giorni"] }) {
	const grown = useGrown();
	const [picked, setPicked] = useState(giorni.length - 1);
	const top = Math.max(0.01, ...giorni.map(g => g.costo));
	const day = giorni[Math.min(picked, giorni.length - 1)];
	const total = giorni.reduce((sum, g) => sum + g.costo, 0);
	return (
		<Card as="section" className="dash-box dash-spend" data-testid="dash-spend">
			<div className="dash-head">
				<h2 className="box-title">Spesa degli ultimi 14 giorni</h2>
				<span className="dash-total">
					<CountUp value={total} format={formatCost} testId="dash-spend-total" />
				</span>
			</div>
			<p className="dash-readout" data-testid="dash-readout" aria-live="polite">
				{day ? (
					<>
						<b>{dayLabel(day.giorno)}</b>
						{` · ${formatCost(day.costo)} · ${day.giri} ${day.giri === 1 ? "giro" : "giri"}`}
					</>
				) : null}
			</p>
			<Scene className="scene-spend">
				{giorni.map((g, i) => (
					<Cuboid
						key={g.giorno}
						index={i}
						tone={i === giorni.length - 1 ? "today" : "spend"}
						active={i === picked}
						testId="dash-day"
						height={grown ? Math.max(FLOOR_HEIGHT, (g.costo / top) * SPEND_MAX) : 0}
						onEnter={() => setPicked(i)}
					/>
				))}
			</Scene>
			<div className="dash-axis" aria-hidden="true">
				<span>{giorni[0] ? dayLabel(giorni[0].giorno) : ""}</span>
				<span>oggi</span>
			</div>
			<table className="sr-only">
				<caption>Spesa e giri per giorno</caption>
				<tbody>
					{giorni.map(g => (
						<tr key={g.giorno}>
							<th scope="row">{dayLabel(g.giorno)}</th>
							<td>{formatCost(g.costo)}</td>
							<td>{g.giri} giri</td>
						</tr>
					))}
				</tbody>
			</table>
		</Card>
	);
}

export default function DashboardPage() {
	const { orgId = "" } = useParams();
	const [tasks, setTasks] = useState<Task[] | null>(null);
	const [agents, setAgents] = useState<Agent[]>([]);
	const [stats, setStats] = useState<DashboardStats | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);
	const { azienda } = useAzienda(orgId);
	// Le uscite di oggi e in ritardo, come nella bacheca dei task: per chi le può segnare.
	const canWrite = canDo(useRole(orgId), "membro");
	const { pubblicazioni } = usePubblicazioni(orgId, canWrite);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [list, squad, numbers] = await Promise.all([
				api<Task[]>("GET", tasksUrl(orgId)),
				api<Agent[]>("GET", agentsUrl(orgId)),
				api<DashboardStats>("GET", dashboardUrl(orgId))
			]);
			if (turn !== latest.current) return;
			setTasks(list);
			setAgents(squad);
			setStats(numbers);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			setError((failure as Error).message || OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setTasks(null);
		setStats(null);
		load();
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		// La pausa dell'azienda cambia lo stato degli agenti e manda solo questo.
		else if (event.type === "org" && event.data.id === orgId) load();
	});

	const today = TODAY.format(Date.now());

	if (!tasks || !stats)
		return (
			<section className="page dash-page">
				<h1 className="page-title">Dashboard</h1>
				{error ? <ErrorState message={error} onRetry={load} /> : <Loading />}
			</section>
		);

	const working = agents.filter(a => a.stato === "al-lavoro");
	const waiting = tasks.filter(awaitsYou);
	const done = tasks.filter(t => t.fase === "fatto").length;
	const { mese } = stats;
	const recent = [...tasks].sort((a, b) => b.creato.localeCompare(a.creato)).slice(0, 6);
	const squad = [...agents].sort(
		(a, b) => Number(b.stato === "al-lavoro") - Number(a.stato === "al-lavoro") ||
			b.spesoMese - a.spesoMese ||
			a.nome.localeCompare(b.nome, "it")
	);
	const topSpent = Math.max(0.01, ...agents.map(a => a.spesoMese));
	// Come in AgentPage: «In coda» solo se nessuno ci sta già lavorando.
	const busy = new Set(working.map(a => a.lavoro?.taskId));

	return (
		<section className="page dash-page" data-testid="dashboard">
			<header className="dash-top">
				<div>
					<h1 className="page-title">Dashboard</h1>
					<p className="dash-date">{today}</p>
				</div>
				<div className="dash-top-side">
					{/* La pausa si cambia in Impostazioni › Azienda: qui solo lo stato. */}
					{azienda?.pausa ? (
						<Link
							className="dash-live dash-paused"
							data-testid="dash-in-pausa"
							to={aziendaPage(orgId)}
							title="Si riprende in Impostazioni › Azienda"
						>
							In pausa
						</Link>
					) : (
						<span className="dash-live" data-testid="dash-live">
							<span className="dash-live-dot" aria-hidden="true" />
							Dal vivo
						</span>
					)}
				</div>
			</header>
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{pubblicazioni && canWrite ? (
				<InboxStrip
					waiting={[]}
					daPubblicare={daPubblicareDi(pubblicazioni, Date.now())}
					orgId={orgId}
				/>
			) : null}
			{azienda ? <AziendaBox orgId={orgId} azienda={azienda} /> : null}

			<div className="kpis">
				<Kpi
					icon={Activity}
					label="Al lavoro"
					value={working.length}
					format={count}
					tone="live"
					testId="kpi-working"
				>
					{azienda?.pausa
						? "azienda in pausa"
						: working.length
							? working.map(a => a.nome).join(", ")
							: freeLabel(agents)}
				</Kpi>
				<Kpi
					icon={Hourglass}
					label="Aspettano te"
					value={waiting.length}
					format={count}
					tone={waiting.length ? "warn" : "calm"}
					testId="kpi-waiting"
				>
					{waiting.length ? "da confermare" : "niente da confermare"}
				</Kpi>
				<Kpi
					icon={Coins}
					label="Speso questo mese"
					value={mese.costo}
					format={formatCost}
					tone="pri"
					testId="kpi-spent"
				>
					{mese.giri
						? `${mese.giri} ${mese.giri === 1 ? "giro" : "giri"} · ${formatCost(mese.costo / mese.giri)} l'uno`
						: "nessun giro"}
				</Kpi>
				<Kpi
					icon={CircleCheck}
					label="Fatti"
					value={done}
					format={count}
					tone="done"
					testId="kpi-done"
				>
					{mese.errori
						? `${mese.errori} ${mese.errori === 1 ? "giro" : "giri"} in errore questo mese`
						: "nessun errore questo mese"}
				</Kpi>
			</div>

			<div className="dash-scenes">
				<Pipeline tasks={tasks} />
				<Spend giorni={stats.giorni} />
			</div>

			<div className="dash-grid">
				<Card as="section" className="dash-box" data-testid="dash-squad">
					<h2 className="box-title">Squadra</h2>
					{squad.length === 0 ? (
						<p className="hint">Nessun agente in questa organizzazione.</p>
					) : (
						<ul className="dash-list">
							{squad.map(agent => (
								<li key={agent.nome} className="squad-line">
									<Avatar name={agent.nome} size="lg" state={agent.stato} />
									<div className="squad-who">
										<Link to={agentPage(orgId, agent.nome)} className="dash-link">
											{agent.nome}
										</Link>
										<AgentStatus agent={agent} />
										{agent.lavoro ? (
											<Link
												to={taskPage(orgId, agent.lavoro.taskId)}
												className="squad-task"
											>
												{agent.lavoro.titolo || agent.lavoro.taskId}
											</Link>
										) : null}
									</div>
									<div className="squad-spent">
										<span>{formatCost(agent.spesoMese)}</span>
										<span className="meter" aria-hidden="true">
											<span
												className="meter-fill"
												style={
													{
														"--w": `${(agent.spesoMese / topSpent) * 100}%`
													} as CSSProperties
												}
											/>
										</span>
									</div>
								</li>
							))}
						</ul>
					)}
				</Card>

				<Card as="section" className="dash-box" data-testid="dash-waiting">
					<h2 className="box-title">Aspettano te</h2>
					{waiting.length === 0 ? (
						<p className="hint">Niente da confermare.</p>
					) : (
						<ul className="dash-list">
							{waiting.map(task => (
								<li key={task.id} className="task-line">
									<Link to={taskPage(orgId, task.id)} className="dash-link">
										{task.titolo}
									</Link>
									<span className="hint">
										{task.agente} · {task.numeroDocumenti ?? task.documenti.length} documenti
										proposti
									</span>
								</li>
							))}
						</ul>
					)}
				</Card>

				<Card as="section" className="dash-box" data-testid="dash-recent">
					<h2 className="box-title">Ultimi task</h2>
					{recent.length === 0 ? (
						<p className="hint">Ancora nessun task.</p>
					) : (
						<ul className="dash-list">
							{recent.map(task => (
								<li key={task.id} className="task-line">
									<div className="task-line-head">
										<Link to={taskPage(orgId, task.id)} className="dash-link">
											{task.titolo}
										</Link>
										<PhaseChip
											fase={task.fase}
											error={Boolean(task.errore)}
											queued={Boolean(task.inCoda) && !busy.has(task.id)}
										/>
									</div>
									<span className="hint">
										{[task.agente || "Nessun agente", task.creato ? formatDateTime(Date.parse(task.creato)) : ""]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</li>
							))}
						</ul>
					)}
				</Card>

				<Card as="section" className="dash-box" data-testid="dash-month">
					<h2 className="box-title">Questo mese</h2>
					<dl className="kv dash-kv">
						<dt>Giri</dt>
						<dd>{mese.giri}</dd>
						<dt>In errore</dt>
						<dd>{mese.errori}</dd>
						<dt>Durata media</dt>
						<dd data-testid="dash-duration">{minutes(mese.durataMedia)}</dd>
						<dt>Passi degli agenti</dt>
						<dd>{mese.passi}</dd>
						<dt>Spesa</dt>
						<dd>{formatCost(mese.costo)}</dd>
					</dl>
				</Card>
			</div>
		</section>
	);
}
