import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Check, ChevronRight, FileText } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";

import Elapsed from "../Elapsed";
import {
	agentPage,
	agentsUrl,
	aziendaPage,
	api,
	awaitsYou,
	canDo,
	documentiUrl,
	documentoFileUrl,
	documentoPage,
	formatCost,
	formatDateTime,
	MOVE_LABELS,
	moveTarget,
	pendingAttese,
	runPhaseLabel,
	STATE_LABELS,
	tasksUrl,
	useEvents,
	useReloadOnNewDay,
	useRole,
	type Activity,
	type Agent,
	type Archivio,
	type DevInfo,
	type Documento,
	type FolderApply,
	type Run,
	type Task
} from "../api";
import AtteseBox from "../components/AtteseBox";
import { moveQuestion } from "../components/AttesaLine";
import Diary, { mergeVoci } from "../components/Diary";
import MarkdownText from "../components/MarkdownText";
import TaskFields, { type TaskDraft } from "../components/TaskFields";
import PhaseChip from "../components/PhaseChip";
import Avatar from "../ui/Avatar";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

// Oltre questi caratteri «Cosa ha trovato» si taglia, con «Mostra tutto».
const FOUND_LIMIT = 600;
// Con più di MANY_DOCS documenti se ne vedono FEW_DOCS, poi «… altri N».
const MANY_DOCS = 5;
const FEW_DOCS = 3;

// Ciò che l'utente sta scrivendo o spuntando sopravvive agli aggiornamenti e a
// un giro su un'altra pagina: resta qui finché non lo invia.
const drafts = new Map<string, string>();
const selections = new Map<string, { signature: string; files: Set<string> }>();

function selectionFor(key: string, task: Task): Set<string> {
	const signature = task.documenti.map(d => d.file).join("|");
	const current = selections.get(key);
	if (current?.signature === signature) return current.files;
	const files = new Set(task.documenti.filter(d => d.scelto).map(d => d.file));
	selections.set(key, { signature, files });
	return files;
}

const isField = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Il testo tagliato a `limit` caratteri, possibilmente fra due parole. */
function clip(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const cut = text.slice(0, limit);
	const space = cut.lastIndexOf(" ");
	return (space > limit * 0.8 ? cut.slice(0, space) : cut).trimEnd();
}

export default function TaskPage() {
	const { orgId = "", id = "" } = useParams();
	const navigate = useNavigate();
	// Un lettore vede tutto il task, ma nessun comando.
	const canWrite = canDo(useRole(orgId), "membro");
	const board = `/o/${encodeURIComponent(orgId)}/tasks`;
	const key = `${orgId}/${id}`;
	const [task, setTask] = useState<Task | null>(null);
	const [runs, setRuns] = useState<Run[]>([]);
	const [agents, setAgents] = useState<Agent[]>([]);
	// Le voci arrivate dal vivo, che il server non ha ancora dato con i giri.
	const [live, setLive] = useState<Activity[]>([]);
	const [loadError, setLoadError] = useState("");
	const [actionError, setActionError] = useState("");
	// Il documento aperto qui sotto: il nome del file di `consegnati`, o `#<id>`
	// per un documento dell'archivio.
	const [viewer, setViewer] = useState<{ file: string; text: string } | null>(null);
	// I documenti dell'archivio nati da questo task.
	const [archivio, setArchivio] = useState<Documento[]>([]);
	// L'ultima lettura dell'archivio non è riuscita.
	const [archivioError, setArchivioError] = useState(false);
	// «Sposta in Da fare» su un task che aspetta ancora: la domanda è aperta.
	const [askMove, setAskMove] = useState(false);
	const [, redraw] = useReducer((n: number) => n + 1, 0);
	const pending = useRef(false);
	const latest = useRef(0);
	const refreshing = useRef(false);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [next, squad, list, docs] = await Promise.all([
				api<Task>("GET", tasksUrl(orgId, id)),
				api<Agent[]>("GET", agentsUrl(orgId)),
				api<Run[]>("GET", `${tasksUrl(orgId, id)}/runs`),
				// L'archivio che non risponde non ferma il task: restano i documenti
				// letti prima e, se non ce n'erano, il box dice che non si legge.
				api<Archivio>(
					"GET",
					`${documentiUrl(orgId)}?taskId=${encodeURIComponent(id)}`
				).catch(() => null)
			]);
			if (turn !== latest.current) return;
			setTask(next);
			if (docs) setArchivio(docs.documenti);
			setArchivioError(!docs);
			setRuns(list);
			setAgents(squad);
			// Le voci dei giri che il server ha già dato non servono più.
			const lastId = list.at(-1)?.id ?? 0;
			setLive(current => current.filter(voce => voce.runId >= lastId));
			setLoadError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setLoadError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId, id]);

	useEffect(() => {
		setTask(null);
		setRuns([]);
		setAgents([]);
		setLive([]);
		setViewer(null);
		setArchivio([]);
		setArchivioError(false);
		setActionError("");
		setAskMove(false);
		load();
	}, [load]);

	// Una ricarica per volta: un giro che parte manda molte voci di fila.
	const refresh = () => {
		if (refreshing.current) return;
		refreshing.current = true;
		load().finally(() => {
			refreshing.current = false;
		});
	};

	const started = agents.find(a => a.lavoro?.taskId === id)?.lavoro?.since ?? "";

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		// La pausa dell'azienda cambia lo stato dell'agente e l'avviso «attesa».
		else if (event.type === "org" && event.data.id === orgId) load();
		// Un documento del task consegnato, modificato o eliminato nell'archivio.
		else if (event.type === "documenti" && event.data.orgId === orgId) load();
		else if (
			event.type === "activity" &&
			event.data.orgId === orgId &&
			event.data.taskId === id
		) {
			// La riga «Adesso» e il diario seguono il giro senza ricaricare il
			// task. Il primo passo di un giro nuovo dice da quando lavora e
			// quale giro è: una ricarica.
			const voce = event.data;
			setTask(current => (current ? { ...current, ultimo: voce.text } : current));
			setLive(current => [...current, voce]);
			if (!started || !runs.some(run => run.id === voce.runId)) refresh();
		}
	});

	// Le attese con una data scattano alla mezzanotte di Roma, senza eventi:
	// il riquadro si rilegge a quell'ora e al ritorno nella finestra.
	useReloadOnNewDay(load);

	// Esc, fuori dai campi, torna alla bacheca come chiudeva il dettaglio di prima.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				event.key !== "Escape" ||
				isField(event.target) ||
				// Un menu aperto si chiude prima, da solo.
				document.querySelector("dialog[open], [role=menu]")
			)
				return;
			navigate(board);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [navigate, board]);

	async function act(fn: () => Promise<unknown>) {
		if (pending.current) return;
		pending.current = true;
		setActionError("");
		try {
			await fn();
		} catch (failure) {
			setActionError((failure as Error).message);
		}
		pending.current = false;
		await load();
	}

	const crumb = (title?: string) => (
		<nav className="crumb" aria-label="Percorso" data-testid="crumb">
			<Link to={board}>Tasks</Link>
			{title ? (
				<>
					<span aria-hidden="true">›</span>
					<span className="crumb-here" aria-current="page">
						{title}
					</span>
				</>
			) : null}
		</nav>
	);

	if (!task)
		return (
			<section className="page task-page">
				{crumb()}
				{loadError ? <ErrorState message={loadError} onRetry={load} /> : <Loading />}
			</section>
		);

	const url = tasksUrl(orgId, task.id);
	// Nel Backlog si cambia tutto, agente compreso; in Da fare solo finché non
	// ha un agente (assegnarlo lo fa partire).
	const editable =
		canWrite && (task.fase === "backlog" || (task.fase === "da-fare" && !task.agente));
	const target = canWrite ? moveTarget(task) : null;
	const working = task.fase === "in-lavorazione" && !task.errore;
	// La bozza dei campi, finché non si salva: sopravvive ai ricaricamenti.
	const fieldsKey = `${key}:campi`;
	const savedDraft = drafts.get(fieldsKey);
	const fields: TaskDraft = savedDraft
		? (JSON.parse(savedDraft) as TaskDraft)
		: { titolo: task.titolo, agente: task.agente, descrizione: task.richiesta };
	const noteKey = `${key}:note`;
	const setDraft = (name: string, value: string) => {
		drafts.set(name, value);
		redraw();
	};

	const agent = task.agente
		? agents.find(a => a.nome.toLowerCase() === task.agente.toLowerCase())
		: undefined;
	const lastRun = runs.at(-1);
	const lastVoci = lastRun
		? mergeVoci(
				lastRun.voci,
				live.filter(voce => voce.runId === lastRun.id)
			)
		: [];
	// Il giro in corso è l'ultimo partito da quando l'agente lavora: lo dice il
	// suo stato, non un `endedAt` vuoto.
	const running =
		working &&
		Boolean(started) &&
		lastRun !== undefined &&
		lastRun.endedAt === null &&
		(lastRun.startedAt ?? 0) >= Date.parse(started);
	const past = runs.slice(0, -1).reverse();
	const titleOf = (file: string) => task.documenti.find(d => d.file === file)?.titolo ?? "";
	// I .md confermati rimasti fuori dall'archivio (importazione non riuscita):
	// si leggono da deliverables/, come i documenti dei task di prima.
	const fuori = task.archiviato ? (task.consegnatiFuori ?? []) : [];
	const delivered = (file: string) => (
		<li key={file}>
			<button
				type="button"
				className="doc-row doc-open"
				data-testid="deliverable"
				aria-pressed={viewer?.file === file}
				onClick={async () => {
					try {
						const text = await api<string>(
							"GET",
							`${url}/deliverables/${encodeURIComponent(file)}`
						);
						setViewer({ file, text });
					} catch (failure) {
						setActionError((failure as Error).message);
					}
				}}
			>
				<FileText size={16} aria-hidden="true" />
				<span className="doc-title">{titleOf(file) || file}</span>
				<span className="doc-file">{file}</span>
			</button>
		</li>
	);

	return (
		<section className="page task-page" data-testid="task-detail">
			{crumb(task.titolo)}
			<header className="task-head">
				<h1 className="page-title" data-testid="task-title">
					{task.titolo}
				</h1>
				<PhaseChip
					fase={task.fase}
					error={Boolean(task.errore)}
					queued={task.fase === "da-confermare" && Boolean(task.inCoda)}
					data-testid="task-phase"
				/>
			</header>
			{task.propostoDa || task.obiettivoId ? (
				<p className="task-origin" data-testid="task-origin">
					{task.propostoDa ? (
						<span data-testid="task-proposed-by">
							Proposto da{" "}
							<Link to={agentPage(orgId, task.propostoDa)}>{task.propostoDa}</Link>
						</span>
					) : null}
					{task.obiettivoId ? (
						<Link
							data-testid="task-punto-link"
							to={aziendaPage(orgId, task.obiettivoId)}
						>
							{task.tipo === "punto"
								? "Punto della situazione"
								: "Nato da un punto della situazione"}
						</Link>
					) : null}
				</p>
			) : null}

			{loadError ? <ErrorState message={loadError} onRetry={load} /> : null}
			{task.avviso ? <p className="alert warn">{task.avviso}</p> : null}
			{task.attesa ? <p className="alert warn">{task.attesa}</p> : null}
			{task.errore ? (
				<ErrorState
					message={task.errore}
					onRetry={canWrite ? () => act(() => api("POST", `${url}/retry`)) : undefined}
				/>
			) : null}
			{actionError ? <ErrorState message={actionError} /> : null}

			<div className="task-grid">
				<div className="task-col">
					{working ? (
						<Card as="section" className="task-status">
							{/* In coda il giro non è partito: l'avviso sopra dice perché. */}
							{task.attesa ? (
								<p className="hint" data-testid="task-waiting">
									In coda: {task.agente} non ci sta ancora lavorando
								</p>
							) : (
								<p className="hint">
									{task.agente} sta lavorando{started ? " " : "…"}
									{started ? <Elapsed from={started} /> : null}
								</p>
							)}
							{task.ultimo && !task.attesa ? (
								<p className="now" data-testid="task-now">
									<strong>Adesso:</strong> {task.ultimo}
								</p>
							) : null}
							{canWrite ? (
								<StopTask
									queued={Boolean(task.attesa)}
									onStop={() => api("POST", `${url}/stop`).then(() => load())}
								/>
							) : null}
						</Card>
					) : null}
					{task.fase === "da-fare" && task.agente && !task.errore && !task.attesa ? (
						<Card as="section" className="task-status">
							<p className="hint">In attesa del turno di {task.agente}</p>
						</Card>
					) : null}
					{/* La decisione è presa: il giro aspetta il turno dell'agente. */}
					{task.fase === "da-confermare" && task.inCoda && !task.errore ? (
						<Card as="section" className="task-status" data-testid="task-queued">
							<p className="hint">
								{task.inCoda === "consegna"
									? `Confermato: ${task.agente} lo consegna appena finisce il giro in corso`
									: `Modifiche chieste: ${task.agente} le fa appena finisce il giro in corso`}
							</p>
						</Card>
					) : null}

					{task.fase === "fatto" && task.sviluppo?.ramo ? (
						<DevResult info={task.sviluppo} />
					) : null}
					{task.fase === "fatto"
						? (task.cartelle ?? []).map(info => (
								<DevResult key={info.cartella} info={info} />
							))
						: null}
					{task.fase === "fatto" && task.sviluppo?.cartelle && task.sviluppo.riassunto ? (
						<Card as="section" className="task-box" data-testid="dev-summary-box">
							<h2 className="box-title">Riassunto</h2>
							<div className="viewer" data-testid="dev-summary">
								<MarkdownText text={task.sviluppo.riassunto} />
							</div>
						</Card>
					) : null}

					{task.sviluppo && task.trovato ? (
						<DevPlan
							text={task.trovato}
							asking={canWrite && awaitsYou(task)}
							note={drafts.get(noteKey)}
							onNote={value => setDraft(noteKey, value)}
							onConfirm={() => act(() => api("POST", `${url}/confirm`, { files: [] }))}
							onChanges={() =>
								act(async () => {
									await api("POST", `${url}/changes`, {
										note: drafts.get(noteKey) ?? ""
									});
									drafts.delete(noteKey);
								})
							}
						/>
					) : null}

					{task.trovato && !task.sviluppo ? (
						<Found who={task.agente} text={task.trovato} />
					) : null}

					{awaitsYou(task) && !task.sviluppo ? (
						<Proposal
							task={task}
							chosen={selectionFor(key, task)}
							readOnly={!canWrite}
							note={drafts.get(noteKey)}
							onToggle={redraw}
							onNote={value => setDraft(noteKey, value)}
							onConfirm={files => act(() => api("POST", `${url}/confirm`, { files }))}
							onChanges={() =>
								act(async () => {
									await api("POST", `${url}/changes`, {
										note: drafts.get(noteKey) ?? ""
									});
									drafts.delete(noteKey);
								})
							}
						/>
					) : null}

					{/* Dall'archivio, anche per lo sviluppatore. I file consegnati
					    come prima solo per un task mai passato per l'archivio:
					    altrimenti un documento eliminato tornerebbe qui. Di un
					    task archiviato, solo quelli rimasti fuori dall'archivio. */}
					{task.fase === "fatto" &&
					(archivio.length > 0 || fuori.length > 0 || !task.sviluppo) ? (
						<Card as="section" className="task-box" data-testid="delivered">
							<h2 className="box-title">Documenti consegnati</h2>
							{archivio.length > 0 ? (
								<ul className="docs">
									{archivio.map(doc =>
										doc.formato === "md" ? (
											<li key={doc.id} className="deliv">
												<button
													type="button"
													className="doc-row doc-open"
													data-testid="deliverable"
													aria-pressed={viewer?.file === `#${doc.id}`}
													onClick={async () => {
														try {
															const text = await api<string>(
																"GET",
																documentoFileUrl(orgId, doc.id)
															);
															setViewer({ file: `#${doc.id}`, text });
														} catch (failure) {
															setActionError((failure as Error).message);
														}
													}}
												>
													<FileText size={16} aria-hidden="true" />
													<span className="doc-title">{doc.titolo}</span>
													<span className="doc-file">{doc.file}</span>
												</button>
												<Link
													className="btn ghost deliv-link"
													data-testid="deliverable-link"
													to={documentoPage(orgId, doc.id)}
													aria-label={`Apri «${doc.titolo}» in Documenti`}
												>
													Apri
												</Link>
											</li>
										) : (
											<li key={doc.id}>
												<Link
													className="doc-row deliv-row"
													data-testid="deliverable-link"
													to={documentoPage(orgId, doc.id)}
												>
													<FileText size={16} aria-hidden="true" />
													<span className="doc-title">{doc.titolo}</span>
													<span className="doc-file">{doc.file}</span>
												</Link>
											</li>
										)
									)}
								</ul>
							) : task.archiviato ? (
								archivioError ? (
									<p className="hint" data-testid="delivered-error">
										Non riesco a leggere l'archivio dei documenti: riprova fra poco.
									</p>
								) : (
									<p className="hint" data-testid="delivered-empty">
										Nessun documento nell'archivio per questo task.
									</p>
								)
							) : task.consegnati.length === 0 ? (
								<p className="hint">Nessun documento consegnato.</p>
							) : (
								<ul className="docs">{task.consegnati.map(delivered)}</ul>
							)}
							{fuori.length > 0 ? (
								<>
									<h3 className="box-title" data-testid="delivered-outside">
										Non archiviati
									</h3>
									<ul className="docs">{fuori.map(delivered)}</ul>
								</>
							) : null}
							{viewer ? (
								<div className="viewer" data-testid="viewer">
									<MarkdownText text={viewer.text} />
								</div>
							) : null}
						</Card>
					) : null}

					<Card as="section" className="task-box" data-testid="request-box">
						<h2 className="box-title">{editable ? "Task" : "Descrizione"}</h2>
						{editable ? (
							<>
								<TaskFields
									value={fields}
									agents={agents}
									onChange={value =>
										setDraft(fieldsKey, JSON.stringify(value))
									}
								/>
								<div className="actions">
									<Button
										data-testid="request-save"
										onClick={() =>
											act(async () => {
												await api("PATCH", url, fields);
												drafts.delete(fieldsKey);
											})
										}
									>
										{fields.agente && task.fase !== "backlog"
											? `Salva e assegna a ${fields.agente}`
											: "Salva"}
									</Button>
								</div>
							</>
						) : task.richiesta.trim() ? (
							<MarkdownText className="request" testId="request-text" text={task.richiesta} />
						) : (
							<p className="hint" data-testid="request-text">
								Nessuna descrizione.
							</p>
						)}
						{target && askMove && target === "da-fare" ? (
							<div className="move-attese" data-testid="move-attese-confirm">
								<p className="hint move-attese-text">{moveQuestion(task)}</p>
								<div className="actions">
									<Button
										data-testid="move-attese-ok"
										onClick={() => {
											setAskMove(false);
											act(() => api("POST", `${url}/move`, { fase: target }));
										}}
									>
										Avvia lo stesso
									</Button>
									<Button
										variant="secondary"
										data-testid="move-attese-annulla"
										onClick={() => setAskMove(false)}
									>
										Annulla
									</Button>
								</div>
							</div>
						) : target ? (
							<div className="actions">
								<Button
									variant="secondary"
									data-testid="task-move"
									onClick={() =>
										target === "da-fare" && pendingAttese(task).length > 0
											? setAskMove(true)
											: act(() => api("POST", `${url}/move`, { fase: target }))
									}
								>
									{MOVE_LABELS[target]}
								</Button>
							</div>
						) : null}
					</Card>

					<AtteseBox
						key={task.id}
						task={task}
						orgId={orgId}
						canWrite={canWrite}
						onChanged={load}
					/>

					{canWrite ? (
						<DeleteTask
							working={working}
							onDelete={async () => {
								await api("DELETE", url);
								navigate(board);
							}}
						/>
					) : null}
				</div>

				<div className="task-col task-side">
					<Card as="section" className="task-box agent-card" data-testid="agent-card">
						{task.agente ? (
							<div className="agent-card-head">
								<Avatar name={task.agente} size="lg" state={agent?.stato} />
								<div className="agent-card-who">
									<Link
										className="agent-card-name"
										data-testid="task-agent-link"
										to={agentPage(orgId, task.agente)}
									>
										{task.agente}
									</Link>
									<span className="agent-card-role">
										{[
											agent?.ruolo,
											agent ? STATE_LABELS[agent.stato]?.toLowerCase() : ""
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
							</div>
						) : (
							<div className="agent-card-head">
								<Chip tone="sel">Nessun agente</Chip>
								{editable ? <span className="hint">Sceglilo in «Assegna a»</span> : null}
							</div>
						)}
						<dl className="kv">
							<dt>Creato</dt>
							<dd>{task.creato ? formatDateTime(Date.parse(task.creato)) : "—"}</dd>
							<dt>Giri</dt>
							<dd data-testid="task-runs">{runs.length}</dd>
							<dt>Costo</dt>
							{typeof task.costo === "number" ? (
								<dd data-testid="task-cost">{formatCost(task.costo)}</dd>
							) : (
								<dd>—</dd>
							)}
						</dl>
					</Card>

					<Card as="section" className="task-box" data-testid="diary-box">
						<h2 className="box-title">Diario dell'ultimo giro</h2>
						{lastRun ? (
							<Diary voci={lastVoci} live={running} testId="last-diary" />
						) : (
							<p className="hint" data-testid="last-diary">
								Ancora nessun giro
							</p>
						)}
						{past.length > 0 ? (
							<details className="past-runs" data-testid="past-runs">
								<summary>
									{`Giri precedenti (${past.length})`}
									<ChevronRight
										size={14}
										className="summary-chevron"
										aria-hidden="true"
									/>
								</summary>
								{past.map(run => (
									<PastRun key={run.id} run={run} />
								))}
							</details>
						) : null}
					</Card>
				</div>
			</div>
		</section>
	);
}

/** Un giro passato, con il suo diario richiudibile. */
function PastRun({ run }: { run: Run }) {
	return (
		<details className="run" data-testid="run">
			<summary>
				{[
					runPhaseLabel(run.phase),
					run.startedAt ? formatDateTime(run.startedAt) : "",
					plural(run.steps, "passo", "passi"),
					// Un giro senza costo (GPT con l'abbonamento): «—».
					typeof run.costUsd === "number" ? formatCost(run.costUsd) : "costo —",
					run.ok === false ? "non riuscito" : ""
				]
					.filter(Boolean)
					.join(" · ")}
				<ChevronRight size={14} className="summary-chevron" aria-hidden="true" />
			</summary>
			{run.errore ? <p className="alert">{run.errore}</p> : null}
			<Diary voci={run.voci} empty="Il diario di questo giro non c'è." testId="run-diary" />
		</details>
	);
}

/**
 * «Cosa ha trovato Sofia», in markdown (titoli, elenchi, tabelle, come lo
 * scrive l'agente): oltre i 600 caratteri tagliato, con «Mostra tutto».
 */
function Found({ who, text }: { who: string; text: string }) {
	const [open, setOpen] = useState(false);
	const long = text.length > FOUND_LIMIT;
	return (
		<Card as="section" className="task-box" data-testid="found">
			<h2 className="box-title">{`Cosa ha trovato ${who || "l'agente"}`}</h2>
			<div className="found">
				<MarkdownText text={long && !open ? `${clip(text, FOUND_LIMIT)}…` : text} />
				{long ? (
					<button
						type="button"
						className="link-btn"
						data-testid="found-more"
						aria-expanded={open}
						onClick={() => setOpen(!open)}
					>
						{open ? "Mostra meno" : "Mostra tutto"}
					</button>
				) : null}
			</div>
		</Card>
	);
}

interface ProposalProps {
	task: Task;
	chosen: Set<string>;
	note: string | undefined;
	onToggle: () => void;
	onNote: (value: string) => void;
	onConfirm: (files: string[]) => void;
	onChanges: () => void;
	// Un lettore: i documenti senza caselle né comandi.
	readOnly?: boolean;
}

function Proposal({
	task,
	chosen,
	note,
	onToggle,
	onNote,
	onConfirm,
	onChanges,
	readOnly
}: ProposalProps) {
	const [all, setAll] = useState(false);
	const docs = task.documenti;
	const shown = all || docs.length <= MANY_DOCS ? docs : docs.slice(0, FEW_DOCS);
	const allChosen = docs.length > 0 && docs.every(doc => chosen.has(doc.file));
	if (readOnly)
		return (
			<Card as="section" className="task-box proposal" data-testid="proposal">
				<div className="box-head">
					<h2 className="box-title">Documenti proposti</h2>
					<span className="box-aside" data-testid="doc-count">
						{`${docs.length} da confermare`}
					</span>
				</div>
				<ul className="docs">
					{shown.map(doc => (
						<li key={doc.file}>
							<div className="doc-row doc-row-read" data-testid="doc-row">
								<span className="doc-title">{doc.titolo || doc.file}</span>
								<span className="doc-file" data-testid="doc-file" title={doc.file}>
									{doc.file}
								</span>
							</div>
						</li>
					))}
				</ul>
				{shown.length < docs.length ? (
					<button
						type="button"
						className="link-btn docs-more"
						data-testid="docs-more"
						onClick={() => setAll(true)}
					>
						{`… altri ${docs.length - shown.length}`}
					</button>
				) : null}
			</Card>
		);
	return (
		<Card as="section" className="task-box proposal" data-testid="proposal">
			<div className="box-head">
				<h2 className="box-title">Documenti proposti</h2>
				<span className="box-aside">
					<span data-testid="doc-count">{`${chosen.size} su ${docs.length} scelti`}</span>
					{docs.length > 0 ? (
						<>
							<span aria-hidden="true"> · </span>
							<button
								type="button"
								className="link-btn"
								data-testid="toggle-all"
								onClick={() => {
									if (allChosen) chosen.clear();
									else for (const doc of docs) chosen.add(doc.file);
									onToggle();
								}}
							>
								{allChosen ? "Deseleziona tutti" : "Seleziona tutti"}
							</button>
						</>
					) : null}
				</span>
			</div>
			<ul className="docs">
				{shown.map(doc => (
					<li key={doc.file}>
						<label className="doc-row" data-testid="doc-row">
							<span className="doc-ck">
								<input
									type="checkbox"
									checked={chosen.has(doc.file)}
									onChange={e => {
										if (e.target.checked) chosen.add(doc.file);
										else chosen.delete(doc.file);
										onToggle();
									}}
								/>
								<Check size={12} strokeWidth={3} aria-hidden="true" />
							</span>
							<span className="doc-title">{doc.titolo || doc.file}</span>
							<span className="doc-file" data-testid="doc-file" title={doc.file}>
								{doc.file}
							</span>
						</label>
					</li>
				))}
			</ul>
			{shown.length < docs.length ? (
				<button
					type="button"
					className="link-btn docs-more"
					data-testid="docs-more"
					onClick={() => setAll(true)}
				>
					{`… altri ${docs.length - shown.length}`}
				</button>
			) : null}
			{note !== undefined ? (
				<div className="notes">
					<textarea
						className="field"
						data-testid="notes-field"
						aria-label="Cosa deve cambiare"
						rows={3}
						placeholder="Cosa deve cambiare?"
						value={note}
						onChange={e => onNote(e.target.value)}
					/>
					<div className="actions">
						<Button onClick={onChanges}>Invia le modifiche</Button>
					</div>
				</div>
			) : null}
			<div className="doc-bar">
				<Button
					data-testid="task-confirm"
					disabled={chosen.size === 0}
					onClick={() => onConfirm([...chosen])}
				>
					{`Conferma e scrivi ${plural(chosen.size, "documento", "documenti")}`}
				</Button>
				{note === undefined ? (
					<Button variant="secondary" onClick={() => onNote("")}>
						Chiedi modifiche
					</Button>
				) : null}
			</div>
		</Card>
	);
}

/**
 * Il piano dello sviluppatore, in markdown. Finché aspetta Alessandro ci sono
 * «Dai il via» e «Chiedi modifiche»; dopo resta come promemoria di cosa era
 * stato deciso.
 */
function DevPlan({
	text,
	asking,
	note,
	onNote,
	onConfirm,
	onChanges
}: {
	text: string;
	asking: boolean;
	note: string | undefined;
	onNote: (value: string) => void;
	onConfirm: () => void;
	onChanges: () => void;
}) {
	return (
		<Card as="section" className="task-box proposal" data-testid="dev-plan">
			<h2 className="box-title">Piano</h2>
			<MarkdownText testId="dev-plan-text" text={text} />
			{asking && note !== undefined ? (
				<div className="notes">
					<textarea
						className="field"
						data-testid="notes-field"
						aria-label="Cosa deve cambiare"
						rows={3}
						placeholder="Cosa deve cambiare?"
						value={note}
						onChange={e => onNote(e.target.value)}
					/>
					<div className="actions">
						<Button onClick={onChanges}>Invia le modifiche</Button>
					</div>
				</div>
			) : null}
			{asking ? (
				<div className="doc-bar">
					<Button data-testid="task-confirm" onClick={onConfirm}>
						Dai il via
					</Button>
					{note === undefined ? (
						<Button variant="secondary" onClick={() => onNote("")}>
							Chiedi modifiche
						</Button>
					) : null}
				</div>
			) : null}
		</Card>
	);
}

/**
 * Il lavoro consegnato dallo sviluppatore: il ramo nel repo, i commit, i file
 * toccati, gli avvisi sui file che girano sul Mac di Alessandro e il riassunto.
 */
function DevResult({ info }: { info: DevInfo }) {
	const [copied, setCopied] = useState(false);
	const commits = info.commits ?? [];
	const files = info.file ?? [];
	const warnings = info.avvisi ?? [];
	// In una cartella in scrittura il lavoro è un commit sul ramo, già nella
	// cartella: si guarda con git show. Senza, è un ramo a parte.
	const folder = Boolean(info.cartella);
	let command = `git diff ${info.base}..${info.ramo}`;
	if (folder) command = commits[0] ? `git show ${commits[0].sha}` : "";
	return (
		<Card as="section" className="task-box" data-testid="dev-result">
			<h2 className="box-title">{folder ? "Commit nella cartella" : "Ramo consegnato"}</h2>
			<p className="dev-branch" data-testid="dev-branch">
				{folder ? `${info.cartella} · ramo ${info.ramo}` : info.ramo}
			</p>
			{folder ? (
				<p className="hint" data-testid="dev-folder-hint">
					{commits.length
						? "Le modifiche sono già nella cartella e sul sito che la usa. Se non vanno, annulla il commit con git revert."
						: "Nessuna modifica nella cartella: il programma non ha fatto commit."}
				</p>
			) : null}
			{command ? (
				<div className="dev-cmd">
					<code data-testid="dev-diff">{command}</code>
					<button
						type="button"
						className="link-btn"
						data-testid="dev-copy"
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(command);
								setCopied(true);
							} catch {
								// Senza il permesso sugli appunti il comando resta da selezionare.
							}
						}}
					>
						{copied ? "Copiato" : "Copia"}
					</button>
				</div>
			) : null}

			{warnings.length > 0 ? (
				<div className="alert warn dev-warn" data-testid="dev-warnings">
					<p>Questi file girano sul tuo Mac quando lanci build o test: guardali prima.</p>
					<ul>
						{warnings.map(file => (
							<li key={file}>{file}</li>
						))}
					</ul>
				</div>
			) : null}

			<h3 className="box-title">{plural(commits.length, "commit", "commit")}</h3>
			<ul className="dev-list" data-testid="dev-commits">
				{commits.map(commit => (
					<li key={commit.sha}>
						<code className="dev-sha">{commit.sha.slice(0, 7)}</code>
						<span>{commit.titolo}</span>
					</li>
				))}
			</ul>

			<h3 className="box-title">{plural(files.length, "file", "file")}</h3>
			<ul className="dev-list" data-testid="dev-files">
				{files.map(file => (
					<li key={file.path} data-testid="dev-file">
						<code className="dev-path">{file.path}</code>
						<span className="dev-add">{`+${file.aggiunte}`}</span>
						<span className="dev-del">{`−${file.tolte}`}</span>
					</li>
				))}
			</ul>

			{info.applicazione ? <ApplyResult result={info.applicazione} /> : null}

			{info.riassunto ? (
				<>
					<h3 className="box-title">Riassunto</h3>
					<div className="viewer" data-testid="dev-summary">
						<MarkdownText text={info.riassunto} />
					</div>
				</>
			) : null}
		</Card>
	);
}

// I comandi per applicare lanciati dopo il commit: se sono andati, e l'uscita
// di ognuno (per vedere, per esempio, i contenuti che non hanno applicato).
function ApplyResult({ result }: { result: FolderApply }) {
	return (
		<>
			<h3 className="box-title">Applicato sul sito</h3>
			{result.ok ? (
				<p className="hint" data-testid="dev-apply-ok">
					I comandi per applicare sono andati: le modifiche sono anche sul sito.
				</p>
			) : (
				<div className="alert warn dev-warn" data-testid="dev-apply-error">
					<p>{result.errore}. Il commit resta: guarda l'uscita e rilancia i comandi a mano.</p>
				</div>
			)}
			{result.esiti.map((esito, index) => (
				<details key={index} className="dev-apply" data-testid="dev-apply-step">
					<summary>
						<code>{esito.comando}</code>{" "}
						<span>{esito.codice === 0 ? "riuscito" : `uscito con ${esito.codice ?? "errore"}`}</span>
					</summary>
					<pre>{esito.uscita || "(nessuna uscita)"}</pre>
				</details>
			))}
		</>
	);
}

/**
 * In fondo al dettaglio: elimina il task con la sua cartella (appunti,
 * documenti, copia dello sviluppatore), dopo una conferma. Il ramo già
 * importato nel repo resta, e i giri restano nella spesa.
 */
/**
 * «Ferma»: il task esce dalla coda o il suo giro si chiude, e resta fermo con
 * l'errore finché non lo riprovi o lo elimini. Un giro partito si perde: prima
 * si chiede conferma.
 */
function StopTask({ queued, onStop }: { queued: boolean; onStop: () => Promise<void> }) {
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const stop = async () => {
		setPending(true);
		setError("");
		try {
			await onStop();
			setAsking(false);
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	};
	return (
		<>
			{asking ? (
				<p className="hint">
					Il giro si chiude e il lavoro fatto finora si perde. Poi puoi riprovare o
					eliminare il task.
				</p>
			) : null}
			{error ? <p className="alert">{error}</p> : null}
			<div className="actions">
				{asking ? (
					<>
						<Button
							variant="danger"
							data-testid="stop-task-confirm"
							disabled={pending}
							onClick={stop}
						>
							Ferma davvero
						</Button>
						<Button variant="secondary" onClick={() => setAsking(false)}>
							Annulla
						</Button>
					</>
				) : (
					<Button
						variant="secondary"
						data-testid="stop-task"
						disabled={pending}
						onClick={() => (queued ? stop() : setAsking(true))}
					>
						{queued ? "Togli dalla coda" : "Ferma"}
					</Button>
				)}
			</div>
		</>
	);
}

function DeleteTask({
	working,
	onDelete
}: {
	working: boolean;
	onDelete: () => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	return (
		<Card as="section" className="task-box delete-task" data-testid="delete-task">
			<h2 className="box-title">Elimina task</h2>
			{asking ? (
				<>
					<p className="hint">
						{working ? "Il giro in corso si ferma prima. " : ""}
						Si cancellano il task, i suoi appunti e i documenti. Non si torna indietro.
					</p>
					{error ? <p className="alert">{error}</p> : null}
					<div className="actions">
						<Button
							variant="danger"
							data-testid="delete-task-confirm"
							disabled={pending}
							onClick={async () => {
								setPending(true);
								setError("");
								try {
									await onDelete();
								} catch (failure) {
									setError((failure as Error).message);
									setPending(false);
								}
							}}
						>
							Elimina davvero
						</Button>
						<Button variant="secondary" onClick={() => setAsking(false)}>
							Annulla
						</Button>
					</div>
				</>
			) : (
				<div className="actions">
					<Button
						variant="secondary"
						data-testid="delete-task-open"
						onClick={() => setAsking(true)}
					>
						Elimina task
					</Button>
				</div>
			)}
		</Card>
	);
}
