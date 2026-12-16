import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";

import {
	agentPage,
	agentsUrl,
	api,
	avvisiAi,
	canDo,
	formatCost,
	fornitoreLabel,
	modelLabel,
	rinominaAgente,
	STATE_LABELS,
	taskPage,
	tasksUrl,
	useEvents,
	useFornitori,
	useModels,
	useRole,
	type Activity,
	type AgentDetail,
	type Fornitore,
	type ModelChoice,
	type Run,
	type Task,
	type Voce
} from "../api";
import { Minutes } from "../components/AgentStatus";
import Diary, { mergeVoci } from "../components/Diary";
import PhaseChip from "../components/PhaseChip";
import RenameAgentDialog from "../components/RenameAgentDialog";
import Avatar from "../ui/Avatar";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/**
 * Il diario seguito dalla pagina: quello del giro iniziato a `since` (il «da
 * quando» dell'agente al lavoro). Quando il giro finisce resta come «ultimo
 * giro» finché la pagina è aperta.
 */
interface Followed {
	since: string;
	taskId: string;
	titolo: string;
	runId: number | null;
	voci: Voce[];
}

/**
 * «SEO e GEO · plugin claude-seo · 5 skill · Opus 5.5 · sviluppo sul sito»;
 * per un dipendente GPT solo il ruolo (niente plugin né sviluppo: l'AI e il
 * modello sono nella riga sotto).
 */
function subtitle(agent: AgentDetail, models: ModelChoice[]): string {
	if (agent.fornitore === "codex") return agent.ruolo;
	return [
		agent.ruolo,
		agent.plugins.length > 0 ? `plugin ${agent.plugins.join(", ")}` : "nessun plugin",
		`${agent.skill.length} skill`,
		agent.modello ? modelLabel(models, agent.modello) : "",
		agent.sviluppo ? "sviluppo sul sito" : ""
	]
		.filter(Boolean)
		.join(" · ");
}

/**
 * «AI: Claude · Opus 5.5», «AI: Claude · predefinito di Claude Code», «AI: GPT
 * · GPT-6.2-Sol» (il nome dall'elenco di GPT, se c'è, altrimenti l'id).
 */
function aiLine(agent: AgentDetail, models: ModelChoice[], ai: Fornitore | undefined): string {
	const fornitore = agent.fornitore ?? "claude";
	const modello =
		fornitore === "claude"
			? agent.modello
				? modelLabel(models, agent.modello)
				: "predefinito di Claude Code"
			: (ai?.modelli.find(m => m.id === agent.modello)?.nome ?? agent.modello);
	return [`AI: ${fornitoreLabel(fornitore)}`, modello].filter(Boolean).join(" · ");
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * I permessi accesi, uno per etichetta: «Ricerca web», «Browser: 2 siti»,
 * «Scrive .worktrees/website (ramo website)».
 */
function permissionLabels({ permessi }: AgentDetail): string[] {
	return [
		permessi.ricerca ? "Ricerca web" : "",
		permessi.letturaWeb ? "Pagine web" : "",
		permessi.pubblicazioni ? "Pubblicazioni" : "",
		permessi.domini.length > 0
			? `Shell: ${plural(permessi.domini.length, "dominio in più", "domini in più")}`
			: "",
		permessi.browser.attivo
			? `Browser: ${plural(permessi.browser.siti.length, "sito", "siti")}`
			: "",
		...(permessi.cartelle ?? []).map(c =>
			c.permesso === "scrittura"
				? `Scrive ${c.percorso} (ramo ${c.ramo})${c.applica?.length ? `, poi applica con ${c.applica.length === 1 ? "un comando" : `${c.applica.length} comandi`}` : ""}`
				: `Legge ${c.percorso}`
		),
		(permessi.sitiLocali ?? []).length > 0
			? `${permessi.sitiLocali.length === 1 ? "Sito locale" : "Siti locali"}: ${permessi.sitiLocali.map(p => `localhost:${p}`).join(", ")}`
			: "",
		(permessi.credenziali ?? []).length > 0
			? `Credenziali: ${plural(permessi.credenziali.length, "file", "file")}`
			: ""
	].filter(Boolean);
}

/** Uno dei quattro numeri sotto l'intestazione. */
function Stat({
	label,
	children,
	testId,
	className
}: {
	label: string;
	children: ReactNode;
	testId: string;
	className?: string;
}) {
	return (
		<div className="stat" data-testid="agent-stat">
			<span className="stat-label">{label}</span>
			<b
				className={className ? `stat-value ${className}` : "stat-value"}
				data-testid={testId}
			>
				{children}
			</b>
		</div>
	);
}

export default function AgentPage() {
	const { orgId = "", nome = "" } = useParams();
	// Modifica e Disattiva: solo gli amministratori.
	const admin = canDo(useRole(orgId), "amministratore");
	const [agent, setAgent] = useState<AgentDetail | null>(null);
	const models = useModels();
	// Le AI collegate, per gli amministratori (agli altri il server non le
	// dà): il nome del modello di GPT e gli avvisi se l'AI non può lavorare.
	const { fornitori } = useFornitori(orgId, admin);
	const [diary, setDiary] = useState<Followed | null>(null);
	// I task dell'organizzazione, per dire quali sono in coda o in errore.
	const [orgTasks, setOrgTasks] = useState<Map<string, Task>>(new Map());
	const [error, setError] = useState("");
	const [toggling, setToggling] = useState(false);
	// L'esito di Disattiva / Riattiva, separato dagli errori di caricamento.
	const [actionError, setActionError] = useState("");
	// Il riquadro «Rinomina»: aperto, in attesa del server, con il suo errore.
	const [renaming, setRenaming] = useState(false);
	const [renamePending, setRenamePending] = useState(false);
	const [renameError, setRenameError] = useState("");
	const navigate = useNavigate();
	const latest = useRef(0);
	// Voci arrivate prima che la pagina sapesse a quale giro appartengono.
	const waiting = useRef<Activity[]>([]);
	const refreshing = useRef(false);
	// Vero mentre `rename()` è in corso: gli eventi della rinomina fanno ricaricare
	// la pagina col nome vecchio, che a quel punto è già un 404 da non mostrare.
	const renaming404 = useRef(false);
	const renaming404Timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const list = `/o/${encodeURIComponent(orgId)}/agents`;

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [next, all] = await Promise.all([
				api<AgentDetail>("GET", agentsUrl(orgId, nome)),
				api<Task[]>("GET", tasksUrl(orgId))
			]);
			let current: Run | undefined;
			if (next.lavoro) {
				// Il giro in corso è l'ultimo partito da quando l'agente lavora:
				// lo dice il suo stato, non un `endedAt` vuoto.
				const from = Date.parse(next.lavoro.since);
				const runs = await api<Run[]>("GET", `${tasksUrl(orgId, next.lavoro.taskId)}/runs`);
				current = runs.filter(run => (run.startedAt ?? 0) >= from).at(-1);
			}
			if (turn !== latest.current) return;
			setAgent(next);
			setOrgTasks(new Map(all.map(task => [task.id, task])));
			setError("");
			const work = next.lavoro;
			if (!work) {
				// Le voci in attesa erano di un giro già finito.
				waiting.current = [];
				return;
			}
			const runId = current?.id ?? null;
			const early = waiting.current.filter(a => a.runId === runId);
			// Restano solo le voci di un giro più nuovo, se ce n'è uno.
			waiting.current = waiting.current.filter(a => runId === null || a.runId > runId);
			setDiary(followed => {
				const same = followed?.since === work.since;
				return {
					since: work.since,
					taskId: work.taskId,
					titolo: work.titolo || work.taskId,
					runId: runId ?? (same ? followed.runId : null),
					voci: mergeVoci(same ? followed.voci : [], current?.voci ?? [], early)
				};
			});
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			if (status === 404 && renaming404.current) return;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId, nome]);

	useEffect(() => {
		setAgent(null);
		setDiary(null);
		setOrgTasks(new Map());
		setActionError("");
		setError("");
		setRenaming(false);
		waiting.current = [];
		load();
	}, [load]);

	// Disattiva / Riattiva: cambia solo `attivo`. Un agente disattivato finisce
	// il giro in corso e non ne riceve altri; riattivato riprende quelli in attesa.
	async function toggle() {
		if (!agent || toggling) return;
		setToggling(true);
		setActionError("");
		try {
			await api("PUT", agentsUrl(orgId, agent.nome), { attivo: !agent.attivo });
		} catch (failure) {
			setActionError((failure as Error).message);
		}
		setToggling(false);
		await load();
	}

	// Rinomina: dopo il 200 la pagina passa all'indirizzo nuovo; quello vecchio
	// non esiste più e mostra il solito «non trovato».
	async function rename(nuovo: string) {
		if (!agent || renamePending) return;
		setRenamePending(true);
		setRenameError("");
		if (renaming404Timer.current) clearTimeout(renaming404Timer.current);
		renaming404.current = true;
		try {
			const renamed = await rinominaAgente(orgId, agent.nome, nuovo);
			setRenaming(false);
			navigate(agentPage(orgId, renamed.nome), { replace: true });
			// Lo slot resta alzato fino a dopo il cambio di indirizzo: gli eventi
			// arrivano a ridosso della risposta.
			renaming404Timer.current = setTimeout(() => {
				renaming404.current = false;
			}, 1500);
		} catch (failure) {
			setRenameError((failure as Error).message);
			// Rinomina fallita: un 404 da qui in poi è vero (un dipendente eliminato
			// da un altro) e si deve vedere.
			renaming404.current = false;
			load();
		}
		setRenamePending(false);
	}

	// Una ricarica per volta: un giro che parte manda molte voci di fila.
	const refresh = () => {
		if (refreshing.current) return;
		refreshing.current = true;
		load().finally(() => {
			refreshing.current = false;
		});
	};

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if (event.type === "task" && event.data.orgId === orgId) load();
		// La pausa dell'azienda cambia lo stato di tutti e manda solo questo.
		else if (event.type === "org" && event.data.id === orgId) load();
		else if (event.type === "agent" && event.data.orgId === orgId && event.data.nome === nome)
			load();
		else if (
			event.type === "activity" &&
			event.data.orgId === orgId &&
			event.data.agente === nome
		) {
			const voce = event.data;
			const follows =
				agent?.lavoro &&
				diary &&
				diary.since === agent.lavoro.since &&
				diary.taskId === voce.taskId &&
				(diary.runId === null || diary.runId === voce.runId);
			if (follows) {
				// Il diario si allunga senza chiedere nulla al server.
				setDiary(followed =>
					followed
						? {
								...followed,
								runId: voce.runId,
								voci: mergeVoci(followed.voci, [voce])
							}
						: followed
				);
			} else {
				// Un giro che la pagina non conosce ancora: si ricarica.
				waiting.current.push(voce);
				refresh();
			}
		}
	});

	const crumb = (name?: string) => (
		<nav className="crumb" aria-label="Percorso" data-testid="crumb">
			<Link to={list}>Dipendenti</Link>
			{name ? (
				<>
					<span aria-hidden="true">›</span>
					<span className="crumb-here" aria-current="page">
						{name}
					</span>
				</>
			) : null}
		</nav>
	);

	if (!agent)
		return (
			<section className="page agent-page">
				{crumb(nome)}
				{error ? <ErrorState message={error} onRetry={load} /> : <Loading />}
			</section>
		);

	const work = agent.lavoro;
	const permissions = permissionLabels(agent);
	const ai = fornitori?.find(f => f.id === (agent.fornitore ?? "claude"));
	const aiAlerts = avvisiAi(ai);
	const live = Boolean(work && diary && diary.since === work.since);
	const queued = (id: string) => Boolean(orgTasks.get(id)?.inCoda) && work?.taskId !== id;
	// Come nella bozza (dettagli-A.html §2): prima il task su cui lavora, poi
	// quelli che aspettano qualcuno, poi quelli in coda, da fare e fatti.
	const rank = (task: AgentDetail["tasks"][number]) =>
		work?.taskId === task.id
			? 0
			: queued(task.id)
				? 2
				: task.fase === "da-fare"
					? 3
					: task.fase === "fatto"
						? 4
						: 1;
	const agentTasks = [...agent.tasks].sort((a, b) => rank(a) - rank(b));
	const stateClass =
		agent.stato === "al-lavoro"
			? "stat-ok"
			: agent.stato === "aspetta-te"
				? "stat-warn"
				: agent.stato === "disattivato"
					? "stat-off"
					: undefined;

	return (
		<section className="page agent-page" data-testid="agent-detail">
			{crumb(agent.nome)}
			<header className="agent-head" data-testid="agent-head">
				<div className="agent-head-who">
					<Avatar name={agent.nome} size="xl" state={agent.stato} />
					<div className="agent-head-text">
						<h1 className="page-title">{agent.nome}</h1>
						<p className="agent-sub" data-testid="agent-sub">
							{subtitle(agent, models)}
						</p>
						<p
							className="agent-sub"
							data-testid="agent-ai"
							data-fornitore={agent.fornitore ?? "claude"}
						>
							{aiLine(agent, models, ai)}
						</p>
						<p className="agent-sub" data-testid="agent-risponde-a">
							{"Risponde a "}
							{agent.rispondeA ? (
								<Link to={agentPage(orgId, agent.rispondeA)}>{agent.rispondeA}</Link>
							) : (
								"la direzione"
							)}
							{agent.decide && (agent.sottoposti ?? []).length > 0 ? (
								<span data-testid="agent-decide-per">
									{" · Decide per: "}
									{agent.sottoposti.map((name, index) => (
										<span key={name}>
											{index > 0 ? ", " : null}
											<Link to={agentPage(orgId, name)}>{name}</Link>
										</span>
									))}
								</span>
							) : null}
						</p>
						<ul className="agent-perms" aria-label="Permessi" data-testid="agent-perms">
							{(permissions.length > 0 ? permissions : ["Nessun permesso in più"]).map(label => (
								<li key={label}>
									<Chip data-testid="agent-perm">{label}</Chip>
								</li>
							))}
						</ul>
					</div>
				</div>
				{admin ? (
					<div className="agent-head-actions">
						<Button
							variant="secondary"
							data-testid="edit-agent"
							onClick={() => navigate(`${agentPage(orgId, agent.nome)}/edit`)}
						>
							Modifica
						</Button>
						<Button
							variant={agent.attivo ? "secondary" : "primary"}
							data-testid="agent-toggle"
							disabled={toggling}
							onClick={toggle}
						>
							{agent.attivo ? "Disattiva" : "Riattiva"}
						</Button>
						<Button
							variant="secondary"
							data-testid="agent-rinomina"
							onClick={() => {
								setRenameError("");
								setRenaming(true);
							}}
						>
							Rinomina
						</Button>
					</div>
				) : null}
			</header>

			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{aiAlerts.length > 0 ? (
				<div className="alert warn ai-warning" data-testid="agent-ai-avviso" role="status">
					{aiAlerts.map(line => (
						<p key={line} className="error-line">
							{line}
						</p>
					))}
				</div>
			) : null}
			{actionError ? (
				<p className="alert" data-testid="agent-error" role="alert">
					{actionError}
				</p>
			) : null}
			<div className="stats">
				<Stat label="Stato" testId="agent-status" className={stateClass}>
					{STATE_LABELS[agent.stato] ?? agent.stato}
				</Stat>
				<Stat label="Da" testId="agent-since">
					{work ? <Minutes from={work.since} /> : "—"}
				</Stat>
				<Stat label="Passi" testId="agent-steps">
					{live ? (diary?.voci.length ?? 0) : "—"}
				</Stat>
				<Stat label="Speso questo mese" testId="agent-spent">
					{formatCost(agent.spesoMese ?? 0)}
				</Stat>
			</div>

			<div className="task-grid">
				<Card as="section" className="task-box" data-testid="agent-current">
					<div className="box-head">
						<h2 className="box-title agent-doing">
							{diary ? (
								<>
									{live ? "Cosa sta facendo · " : "Ultimo giro · "}
									<Link
										className="agent-doing-link"
										to={taskPage(orgId, diary.taskId)}
									>
										{diary.titolo}
									</Link>
								</>
							) : (
								"Cosa sta facendo"
							)}
						</h2>
						{live ? (
							<Chip tone="ok" data-testid="agent-live">
								dal vivo
							</Chip>
						) : null}
					</div>
					{diary ? (
						<Diary voci={diary.voci} live={live} testId="agent-diary" />
					) : (
						<p className="hint">Nessun giro in corso.</p>
					)}
				</Card>

				<Card as="section" className="task-box" data-testid="agent-tasks">
					<h2 className="box-title">{`Task di ${agent.nome}`}</h2>
					{agent.tasks.length === 0 ? (
						<p className="hint">Nessun task.</p>
					) : (
						<ul className="agent-task-list">
							{agentTasks.map(task => (
								<li key={task.id} className="agent-task-row">
									<Link
										className="agent-task-title"
										data-testid="agent-task"
										to={taskPage(orgId, task.id)}
									>
										{task.titolo}
									</Link>
									<PhaseChip
										fase={task.fase}
										error={Boolean(orgTasks.get(task.id)?.errore)}
										queued={queued(task.id)}
										data-testid="agent-task-phase"
									/>
								</li>
							))}
						</ul>
					)}
				</Card>
			</div>
			{renaming ? (
				<RenameAgentDialog
					nome={agent.nome}
					pending={renamePending}
					error={renameError}
					onConfirm={rename}
					onClose={() => setRenaming(false)}
				/>
			) : null}
		</section>
	);
}
