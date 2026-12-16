import { Brain } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import {
	agentPage,
	cervelloPage,
	STATE_LABELS,
	useAzienda,
	type Agent,
	type ArgomentoNote
} from "../api";
import { boardData } from "../office/boards";
import type { LibraryBook } from "../office/furniture";
import { Office } from "../office/Office";
import { useOffice } from "../office/useOffice";
import Avatar from "../ui/Avatar";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import { reducedMotion } from "../ui/motion";
import { avatarColor } from "../ui/names";
import StatusDot from "../ui/StatusDot";
import "../styles/office.css";

// Il fumetto non è il diario: una riga, tagliata.
const BUBBLE_MAX = 90;

const short = (text: string) =>
	text.length > BUBBLE_MAX ? `${text.slice(0, BUBBLE_MAX - 1).trimEnd()}…` : text;

/** Cosa dice il fumetto sopra la testa: l'ultima riga del diario, «…» in coda, «!» se aspetta te. */
function bubbleOf(agent: Agent, line: string | undefined): { text: string; kind: string } | null {
	if (agent.stato === "al-lavoro")
		return {
			text: short(line || agent.lavoro?.titolo || STATE_LABELS["al-lavoro"]),
			kind: "lavoro"
		};
	if (agent.stato === "in-coda") return { text: "…", kind: "coda" };
	if (agent.stato === "aspetta-te") return { text: "!", kind: "aspetta" };
	return null;
}

/** «Al lavoro · Legge la sitemap», «In coda», «Aspetta una tua conferma», «Disattivato». */
function stateText(agent: Agent, line: string | undefined) {
	if (agent.stato === "aspetta-te") return "Aspetta una tua conferma";
	const label = STATE_LABELS[agent.stato] ?? agent.stato;
	if (agent.stato !== "al-lavoro" || !agent.lavoro) return label;
	return `${label} su «${agent.lavoro.titolo || agent.lavoro.taskId}»${line ? ` · ${short(line)}` : ""}`;
}

/** «42 note · 3 da rivedere», «1 nota», «Nessuna nota». */
function cervelloText(argomenti: ArgomentoNote[]) {
	const note = argomenti.reduce((n, a) => n + a.confermate + a.daRivedere, 0);
	const rivedere = argomenti.reduce((n, a) => n + a.daRivedere, 0);
	const quante = note === 0 ? "Nessuna nota" : note === 1 ? "1 nota" : `${note} note`;
	return { note, rivedere, testo: rivedere ? `${quante} · ${rivedere} da rivedere` : quante };
}

/** Un libro per nota, raggruppati per argomento, del colore dell'argomento. */
function booksOf(argomenti: ArgomentoNote[]): LibraryBook[] {
	return argomenti.flatMap(a => {
		const colore = avatarColor(a.argomento);
		return [
			...Array.from({ length: a.confermate }, () => ({ colore, daRivedere: false })),
			...Array.from({ length: a.daRivedere }, () => ({ colore, daRivedere: true }))
		];
	});
}

/**
 * L'ufficio in 3D (spec §5): una scrivania per agente, la sala riunioni con
 * l'ultimo punto della situazione, la lavagna con missione e obiettivi, la macchinetta del
 * caffè, la libreria del Cervello con un libro per nota. I personaggi seguono lo stato degli agenti dal vivo; nomi e fumetti
 * sono elementi HTML che la scena sposta sopra il canvas. Accanto (sotto, sul
 * telefono) l'elenco degli agenti, per chi non vede il 3D o usa un lettore di
 * schermo; senza WebGL resta solo quello.
 */
export default function OfficePage() {
	const { orgId = "" } = useParams();
	const navigate = useNavigate();
	const { agents, lines, cervello, error, reload } = useOffice(orgId);
	const { azienda } = useAzienda(orgId);
	const host = useRef<HTMLDivElement>(null);
	const office = useRef<Office | null>(null);
	const labels = useRef(new Map<string, HTMLElement>());
	const [webgl, setWebgl] = useState<"attesa" | "si" | "no">("attesa");
	const libraryLabel = useRef<HTMLDivElement>(null);
	const open = useRef((nome: string) => navigate(agentPage(orgId, nome)));
	const cervelloInfo = cervello ? cervelloText(cervello) : null;
	// Con note da rivedere il Cervello si apre su quelle.
	const cervelloLink = cervelloPage(
		orgId,
		cervelloInfo?.rivedere ? { vista: "da-rivedere" } : {}
	);
	const openLibrary = useRef(() => navigate(cervelloLink));
	const books = useMemo(() => (cervello ? booksOf(cervello) : null), [cervello]);

	useEffect(() => {
		open.current = nome => navigate(agentPage(orgId, nome));
		openLibrary.current = () => navigate(cervelloLink);
	}, [navigate, orgId, cervelloLink]);

	useEffect(() => {
		if (!host.current) return;
		if (!Office.supported()) {
			setWebgl("no");
			return;
		}
		let scene: Office;
		try {
			scene = new Office({
				host: host.current,
				labels: labels.current,
				reducedMotion: reducedMotion(),
				onPick: nome => open.current(nome),
				libraryLabel,
				onPickLibrary: () => openLibrary.current()
			});
		} catch {
			setWebgl("no");
			return;
		}
		office.current = scene;
		setWebgl("si");
		return () => {
			office.current = null;
			scene.dispose();
		};
	}, []);

	useEffect(() => {
		if (webgl !== "si" || !agents) return;
		office.current?.setAgents(
			agents.map(a => ({ nome: a.nome, stato: a.stato, colore: avatarColor(a.nome) }))
		);
	}, [agents, webgl]);

	useEffect(() => {
		if (webgl === "si" && books) office.current?.setLibrary(books);
	}, [books, webgl]);

	useEffect(() => {
		if (webgl === "si" && azienda) office.current?.setBoard(boardData(azienda));
	}, [azienda, webgl]);

	const list = agents ?? [];

	return (
		<section
			className="page office-page"
			data-testid="office"
			data-webgl={webgl}
			data-agenti={list.map(a => a.nome).join(",")}
			data-stati={list.map(a => `${a.nome}:${a.stato}`).join(",")}
			data-note={cervelloInfo ? String(cervelloInfo.note) : undefined}
		>
			<header className="office-head">
				<div>
					<h1 className="page-title">Ufficio</h1>
					<p className="hint office-hint">
						Trascina per girare la vista, rotella o due dita per avvicinarti: un clic su
						un agente apre la sua pagina, uno sulla libreria il Cervello.
					</p>
				</div>
				{azienda?.pausa ? (
					<p className="office-pausa" data-testid="office-pausa">
						<StatusDot state="in-pausa" />
						In pausa: tutti in sala riunioni
					</p>
				) : null}
			</header>

			<div className="office-body">
				{webgl === "no" ? (
					<p className="office-no3d" data-testid="office-no3d">
						Questo browser non mostra il 3D: la squadra è nell'elenco.
					</p>
				) : (
					<div className="office-stage">
						<div
							className="office-gl"
							ref={host}
							role="img"
							aria-label="L'ufficio in 3D con gli agenti: l'elenco accanto dice chi fa cosa"
						/>
						<div className="office-labels" aria-hidden="true">
							{cervelloInfo ? (
								<div
									className="office-label office-label-cervello"
									data-testid="office-cervello"
									ref={libraryLabel}
								>
									<div className="office-label-inner">
										{cervelloInfo.rivedere ? (
											<p className="office-bubble office-bubble-rivedere">
												<span className="office-bubble-text">
													{cervelloInfo.rivedere} da rivedere
												</span>
											</p>
										) : null}
										<span className="office-name">
											<Brain size={12} aria-hidden="true" />
											Cervello
										</span>
									</div>
								</div>
							) : null}
							{list.map(agent => {
								const bubble = bubbleOf(agent, lines[agent.nome]);
								return (
									<div
										key={agent.nome}
										className="office-label"
										data-testid="office-label"
										data-agente={agent.nome}
										data-stato={agent.stato}
										ref={el => {
											if (!el) return;
											labels.current.set(agent.nome, el);
											return () => {
												if (labels.current.get(agent.nome) === el)
													labels.current.delete(agent.nome);
											};
										}}
									>
										<div className="office-label-inner">
											{bubble ? (
												<p
													className={cx(
														"office-bubble",
														`office-bubble-${bubble.kind}`
													)}
													data-testid="office-bubble"
												>
													<span className="office-bubble-text">
														{bubble.text}
													</span>
												</p>
											) : null}
											<span className="office-name">
												<StatusDot state={agent.stato} />
												{agent.nome}
											</span>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				)}

				<section className="office-list" aria-labelledby="office-list-title">
					<h2 className="office-list-title" id="office-list-title">
						Chi c'è in ufficio
					</h2>
					{error && !agents ? (
						<ErrorState message={error} onRetry={reload} />
					) : !agents ? (
						<Loading />
					) : list.length === 0 ? (
						<p className="hint">
							Nessun agente: le scrivanie si riempiono dalla pagina{" "}
							<Link to={`/o/${encodeURIComponent(orgId)}/agents`}>Dipendenti</Link>.
						</p>
					) : (
						<ul className="office-rows">
							{list.map(agent => (
								<li key={agent.nome}>
									<Link
										className={cx("office-row", !agent.attivo && "off")}
										data-testid="office-row"
										to={agentPage(orgId, agent.nome)}
									>
										<Avatar name={agent.nome} state={agent.stato} />
										<span className="office-row-text">
											<span className="office-row-name">{agent.nome}</span>
											<span className="office-row-state">
												{stateText(agent, lines[agent.nome])}
											</span>
										</span>
									</Link>
								</li>
							))}
						</ul>
					)}
					{cervelloInfo ? (
						<Link
							className="office-row office-row-cervello"
							data-testid="office-row-cervello"
							to={cervelloLink}
						>
							<span className="office-row-icon" aria-hidden="true">
								<Brain size={16} />
							</span>
							<span className="office-row-text">
								<span className="office-row-name">Cervello</span>
								<span className="office-row-state">{cervelloInfo.testo}</span>
							</span>
						</Link>
					) : null}
				</section>
			</div>
		</section>
	);
}
