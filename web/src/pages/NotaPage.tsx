import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check, GitCompare, Pencil, Pin, PinOff, TriangleAlert } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";

import {
	api,
	canDo,
	cervelloPage,
	cervelloUrl,
	notaPage,
	noteUrl,
	statoNotaLabel,
	taskPage,
	tasksUrl,
	tipoNotaLabel,
	useEvents,
	useRole,
	type ArgomentoNote,
	type Nota,
	type NotaRiassunto,
	type Task
} from "../api";
import NotaEditor from "../components/cervello/NotaEditor";
import NotaTesto from "../components/cervello/NotaTesto";
import {
	messageOf,
	OFFLINE,
	PuntoNota,
	statusOf,
	useColori,
	useRicarica
} from "../components/cervello/shared";
import { dateTime } from "../components/taskviews/shared";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

/** Un'altra nota della pagina: il nome come link, con lo stato se non è confermata. */
function AltraNota({ orgId, nota }: { orgId: string; nota: NotaRiassunto }) {
	return (
		<>
			<Link to={notaPage(orgId, nota.id)}>{nota.titolo}</Link>
			{nota.stato !== "confermata" ? (
				<span className="hint"> · {statoNotaLabel(nota.stato).toLowerCase()}</span>
			) : null}
		</>
	);
}

/** Le note che questa cita e quelle che la citano. */
function Collegamenti({ orgId, nota }: { orgId: string; nota: Nota }) {
	return (
		<Card as="section" className="cv-links" aria-label="Collegamenti">
			<div>
				<h2 className="box-title">Cita</h2>
				{nota.collegate.length || nota.nonTrovati.length ? (
					<ul className="cv-link-list" data-testid="nota-cita">
						{nota.collegate.map(c => (
							<li key={c.id}>
								<AltraNota orgId={orgId} nota={c} />
							</li>
						))}
						{nota.nonTrovati.map(titolo => (
							<li key={titolo}>
								<span className="cv-link-mancante">{titolo}</span>
								<span className="hint"> · nessuna nota con questo titolo</span>
							</li>
						))}
					</ul>
				) : (
					<p className="hint">Nessun collegamento nel testo.</p>
				)}
			</div>
			<div data-testid="nota-citata-da">
				<h2 className="box-title">Citata da</h2>
				{nota.citataDa.length ? (
					<ul className="cv-link-list">
						{nota.citataDa.map(c => (
							<li key={c.id}>
								<AltraNota orgId={orgId} nota={c} />
							</li>
						))}
					</ul>
				) : (
					<p className="hint">Nessuna nota la cita.</p>
				)}
			</div>
		</Card>
	);
}

export default function NotaPage() {
	const { orgId = "", id = "" } = useParams();
	const notaId = Number(id);
	const navigate = useNavigate();
	// Un lettore legge: niente Modifica, Conferma, Scarta, Fissa né Applica.
	const canWrite = canDo(useRole(orgId), "membro");
	const [nota, setNota] = useState<Nota | null>(null);
	// Per una proposta di aggiornamento: la nota che vuole cambiare, com'è adesso.
	const [bersaglio, setBersaglio] = useState<Nota | null>(null);
	const [bersaglioError, setBersaglioError] = useState("");
	// La confermata che questa contraddice.
	const [contrasto, setContrasto] = useState<Nota | null>(null);
	const [argomenti, setArgomenti] = useState<ArgomentoNote[]>([]);
	const [loadError, setLoadError] = useState("");
	const [actionError, setActionError] = useState("");
	const [pending, setPending] = useState(false);
	const [editing, setEditing] = useState(false);
	const [taskGone, setTaskGone] = useState<boolean | null>(null);
	// Cambia quando cambia il task d'origine: si riguarda se c'è ancora.
	const [taskTurn, setTaskTurn] = useState(0);
	const latest = useRef(0);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [next, elenco] = await Promise.all([
				api<Nota>("GET", noteUrl(orgId, notaId)),
				api<{ argomenti: ArgomentoNote[] }>("GET", cervelloUrl(orgId))
			]);
			// Le note collegate: se non ci sono più, la pagina lo dice e va avanti.
			const [altra, opposta] = await Promise.all([
				next.sostituisce !== null
					? api<Nota>("GET", noteUrl(orgId, next.sostituisce)).catch(
							(failure: unknown) => failure as Error
						)
					: null,
				next.contrasto !== null
					? api<Nota>("GET", noteUrl(orgId, next.contrasto)).catch(() => null)
					: null
			]);
			if (turn !== latest.current) return;
			setNota(next);
			setArgomenti(elenco.argomenti);
			setBersaglio(altra instanceof Error ? null : altra);
			setBersaglioError(altra instanceof Error ? messageOf(altra) : "");
			setContrasto(opposta);
			setLoadError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			// Eliminata (anche da un'altra scheda): non c'è più niente da mostrare.
			if (statusOf(failure) === 404) {
				setNota(null);
				setLoadError(messageOf(failure));
			} else {
				const status = statusOf(failure);
				setLoadError(status !== undefined && status < 500 ? messageOf(failure) : OFFLINE);
			}
		}
	}, [orgId, notaId]);

	useEffect(() => {
		setNota(null);
		setBersaglio(null);
		setContrasto(null);
		setEditing(false);
		setActionError("");
		load();
	}, [load]);

	// Le note di un giro arrivano a raffica: una lettura sola alla fine.
	const ricarica = useRicarica(load);
	useEvents(event => {
		if (event.type === "reconnect") ricarica();
		else if (event.type === "cervello" && event.data.orgId === orgId) ricarica();
		else if (
			event.type === "task" &&
			event.data.orgId === orgId &&
			nota?.fonte?.taskId &&
			event.data.id === nota.fonte.taskId
		)
			setTaskTurn(n => n + 1);
	});

	// Il task d'origine c'è ancora? Se no, il suo titolo resta come testo.
	const taskId = nota?.fonte?.taskId ?? null;
	useEffect(() => {
		setTaskGone(null);
		if (!taskId) return;
		let gone = false;
		api<Task>("GET", tasksUrl(orgId, taskId)).then(
			() => {
				if (!gone) setTaskGone(false);
			},
			failure => {
				if (!gone) setTaskGone(statusOf(failure) === 404 ? true : null);
			}
		);
		return () => {
			gone = true;
		};
	}, [orgId, taskId, taskTurn]);

	const colore = useColori(argomenti.map(a => a.argomento));

	const crumb = (
		<nav className="crumb" aria-label="Percorso" data-testid="crumb">
			<Link to={cervelloPage(orgId)} data-testid="nota-back">
				Cervello
			</Link>
			{nota ? (
				<>
					<span aria-hidden="true">›</span>
					<Link to={cervelloPage(orgId, { argomento: nota.argomento })}>{nota.argomento}</Link>
					<span aria-hidden="true">›</span>
					<span className="crumb-here" aria-current="page">
						{nota.titolo}
					</span>
				</>
			) : null}
		</nav>
	);

	if (!nota)
		return (
			<section className="page cv-nota-page" data-testid="nota-page">
				{crumb}
				{loadError ? <ErrorState message={loadError} onRetry={load} /> : <Loading />}
			</section>
		);

	const proposta = nota.sostituisce !== null;
	const fonte = nota.fonte ?? { tipo: "persona" as const, nome: "" };

	async function act(work: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setActionError("");
		try {
			await work();
		} catch (failure) {
			setActionError(messageOf(failure));
		}
		setPending(false);
	}

	const cambia = (campi: Record<string, unknown>) =>
		act(async () => {
			await api("PATCH", noteUrl(orgId, nota.id), campi);
			await load();
		});

	// La proposta si elimina: si va alla nota che resta (quella aggiornata, o
	// questa diventata una nota normale se l'altra non c'è più).
	const applica = () =>
		act(async () => {
			const resta = await api<Nota>("POST", `${noteUrl(orgId, nota.id)}/applica`);
			if (resta.id === nota.id) await load();
			else navigate(notaPage(orgId, resta.id), { replace: true });
		});

	const actions = canWrite ? (
		<div className="actions cv-actions" data-testid="nota-azioni">
			{!editing ? (
				<Button
					variant="secondary"
					icon={Pencil}
					data-testid="nota-modifica"
					disabled={pending}
					onClick={() => setEditing(true)}
				>
					Modifica
				</Button>
			) : null}
			{!proposta && nota.stato !== "confermata" ? (
				<Button
					icon={Check}
					data-testid="nota-conferma"
					disabled={pending}
					onClick={() => cambia({ stato: "confermata" })}
				>
					Conferma
				</Button>
			) : null}
			{!proposta && nota.stato === "confermata" ? (
				<Button
					variant="secondary"
					icon={nota.fissata ? PinOff : Pin}
					data-testid="nota-fissa"
					data-fissata={nota.fissata ? "1" : "0"}
					disabled={pending}
					onClick={() => cambia({ fissata: !nota.fissata })}
				>
					{nota.fissata ? "Togli dal prompt" : "Fissa nel prompt"}
				</Button>
			) : null}
			{nota.stato !== "scartata" ? (
				<Button
					variant="secondary"
					icon={Ban}
					data-testid="nota-scarta"
					disabled={pending}
					onClick={() => cambia({ stato: "scartata" })}
				>
					Scarta
				</Button>
			) : null}
		</div>
	) : null;

	const statoTone =
		nota.stato === "confermata" ? "ok" : nota.stato === "da-rivedere" ? "warn" : "neutral";

	return (
		<section className="page cv-nota-page" data-testid="nota-page">
			{crumb}
			<header className="cv-nota-head">
				<h1 className="page-title" data-testid="nota-titolo">
					<PuntoNota stato={nota.stato} colore={colore(nota.argomento)} />
					{nota.titolo}
				</h1>
				<div className="cv-nota-chips">
					<Chip tone={statoTone} data-testid="nota-stato">
						{proposta ? "Proposta di aggiornamento" : statoNotaLabel(nota.stato)}
					</Chip>
					{nota.fissata ? (
						<span className="cv-chip-pin" title="Sempre nel prompt dei dipendenti">
							<Pin size={12} aria-hidden="true" />
							Nel prompt
						</span>
					) : null}
				</div>
				{actions}
			</header>
			{actionError ? <ErrorState message={actionError} data-testid="nota-errore" /> : null}
			{loadError ? <ErrorState message={loadError} onRetry={load} /> : null}

			<Card as="section" className="cv-meta" data-testid="nota-meta">
				<dl className="ar-meta-list">
					<div>
						<dt>Argomento</dt>
						<dd>
							<Link to={cervelloPage(orgId, { argomento: nota.argomento })}>{nota.argomento}</Link>
						</dd>
					</div>
					<div>
						<dt>Tipo</dt>
						<dd data-testid="nota-tipo">{tipoNotaLabel(nota.tipo)}</dd>
					</div>
					<div>
						<dt>Fonte</dt>
						<dd data-testid="nota-fonte">
							{fonte.nome || "—"}
							<span className="hint">
								{fonte.tipo === "dipendente" ? " · dipendente" : " · persona"}
							</span>
							{fonte.taskId ? (
								<>
									<br />
									{taskGone === false ? (
										<Link data-testid="nota-task" to={taskPage(orgId, fonte.taskId)}>
											{fonte.taskTitolo || fonte.taskId}
										</Link>
									) : (
										<span data-testid="nota-task">
											{fonte.taskTitolo || fonte.taskId}
											{taskGone ? <span className="hint"> · eliminato</span> : null}
										</span>
									)}
								</>
							) : null}
						</dd>
					</div>
					<div>
						<dt>Creata</dt>
						<dd>{nota.creato ? dateTime(nota.creato) : "—"}</dd>
					</div>
					<div>
						<dt>Modificata</dt>
						<dd>
							{nota.modificato ? dateTime(nota.modificato) : "—"}
							{nota.modificatoDa ? ` · ${nota.modificatoDa}` : ""}
						</dd>
					</div>
				</dl>
			</Card>

			{contrasto || nota.contrasto !== null ? (
				<p className="cv-flag cv-flag-warn cv-flag-box" data-testid="nota-contrasto">
					<TriangleAlert size={15} aria-hidden="true" />
					<span>
						Contraddice{" "}
						{contrasto ? (
							<Link to={notaPage(orgId, contrasto.id)}>«{contrasto.titolo}»</Link>
						) : (
							<Link to={notaPage(orgId, nota.contrasto!)}>una nota confermata</Link>
						)}
						. Confermala se è giusta questa; scartala se resta valida l'altra.
					</span>
				</p>
			) : null}

			{canWrite && editing ? (
				<Card as="section" className="cv-edit-card">
					<NotaEditor
						iniziale={{
							titolo: nota.titolo,
							argomento: nota.argomento,
							tipo: nota.tipo,
							testo: nota.testo
						}}
						argomenti={argomenti.map(a => a.argomento)}
						proposta={proposta}
						saveLabel="Salva"
						onCancel={() => setEditing(false)}
						onSave={async campi => {
							await api(
								"PATCH",
								noteUrl(orgId, nota.id),
								proposta ? { tipo: campi.tipo, testo: campi.testo } : campi
							);
							setEditing(false);
							await load();
						}}
					/>
				</Card>
			) : proposta ? (
				<Card as="section" className="cv-compare" data-testid="nota-confronto">
					<div className="box-head">
						<h2 className="box-title">
							<GitCompare size={15} aria-hidden="true" />
							{bersaglio ? (
								<>
									Proposta di aggiornamento di{" "}
									<Link to={notaPage(orgId, bersaglio.id)}>«{bersaglio.titolo}»</Link>
								</>
							) : (
								"Proposta di aggiornamento"
							)}
						</h2>
					</div>
					<div className="cv-compare-cols">
						<div className="cv-compare-col" data-testid="nota-confronto-adesso">
							<h3 className="cv-compare-title">
								Adesso
								{bersaglio ? (
									<span className="hint"> · {tipoNotaLabel(bersaglio.tipo).toLowerCase()}</span>
								) : null}
							</h3>
							{bersaglio ? (
								<NotaTesto orgId={orgId} nota={bersaglio} testId="nota-confronto-testo" />
							) : (
								<p className="hint">{bersaglioError || "Caricamento…"}</p>
							)}
						</div>
						<div className="cv-compare-col cv-compare-new" data-testid="nota-confronto-proposta">
							<h3 className="cv-compare-title">
								Con la proposta
								<span className="hint"> · {tipoNotaLabel(nota.tipo).toLowerCase()}</span>
							</h3>
							<NotaTesto orgId={orgId} nota={nota} />
						</div>
					</div>
					{canWrite ? (
						<div className="cv-compare-foot">
							<p className="hint">
								Applicando, la nota prende testo e tipo della proposta; titolo, argomento,
								fonte e posto nel prompt restano suoi. La proposta si elimina.
							</p>
							<div className="actions">
								<Button
									icon={Check}
									data-testid="nota-applica"
									disabled={pending}
									onClick={applica}
								>
									Applica
								</Button>
							</div>
						</div>
					) : null}
				</Card>
			) : (
				<Card as="section" className="cv-text-card">
					<NotaTesto orgId={orgId} nota={nota} />
				</Card>
			)}

			<Collegamenti orgId={orgId} nota={nota} />
		</section>
	);
}
