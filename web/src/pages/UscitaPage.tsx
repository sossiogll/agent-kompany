import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, FilePen, Trash2, Undo2 } from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import {
	agentsUrl,
	api,
	canDo,
	formatoUscitaLabel,
	LINK_MAX,
	pubblicazioniPage,
	pubblicazioniUrl,
	useEvents,
	usePubblicazioni,
	useRefreshEvery,
	useReloadOnNewDay,
	useRole,
	type Agent,
	type Grafica,
	type UscitaDettaglio
} from "../api";
import GraficheStrip, { type Grafici } from "../components/pubblicazioni/GraficheStrip";
import {
	CanaleIcon,
	CopyButton,
	messageOf,
	primoLink,
	quandoLungo,
	titoloUscita
} from "../components/pubblicazioni/shared";
import StatoChip from "../components/pubblicazioni/StatoChip";
import UscitaForm from "../components/pubblicazioni/UscitaForm";
import Button from "../ui/Button";
import Card from "../ui/Card";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

const statusOf = (failure: unknown) => (failure as { status?: number }).status;

// Quando è stata segnata pubblicata, nell'ora di Roma.
const PUBBLICATA = new Intl.DateTimeFormat("it-IT", {
	weekday: "long",
	day: "numeric",
	month: "short",
	hour: "2-digit",
	minute: "2-digit",
	timeZone: "Europe/Rome"
});

/**
 * Il testo con il numero di caratteri, «Consigliato» e «Variante» come schede
 * se c'è la variante, «Copia testo» (quello mostrato) e «Mostra tutto» se è
 * lungo.
 */
function TestoBox({ testo, variante }: { testo: string; variante: string }) {
	const [tab, setTab] = useState<"consigliato" | "variante">("consigliato");
	const [expanded, setExpanded] = useState(false);
	const [long, setLong] = useState(false);
	const pre = useRef<HTMLPreElement>(null);
	const shown = tab === "variante" && variante ? variante : testo;

	// Lungo se non ci sta nel riquadro chiuso: si misura dopo ogni cambio.
	useLayoutEffect(() => {
		const box = pre.current;
		if (!box || expanded) return;
		setLong(box.scrollHeight > box.clientHeight + 1);
	}, [shown, expanded]);

	return (
		<Card as="section" className="pub-box" data-testid="pub-testo">
			<div className="pub-box-head">
				<h2 className="pub-box-title">Testo · {[...shown].length} caratteri</h2>
				{variante ? (
					<div className="tv-switch" role="group" aria-label="Quale testo">
						{(
							[
								["consigliato", "Consigliato", "pub-consigliato"],
								["variante", "Variante", "pub-variante"]
							] as const
						).map(([id, label, testId]) => (
							<button
								key={id}
								type="button"
								className={cx("tv-switch-btn", tab === id && "on")}
								aria-pressed={tab === id}
								data-testid={testId}
								onClick={() => setTab(id)}
							>
								{label}
							</button>
						))}
					</div>
				) : null}
			</div>
			{shown ? (
				<>
					<pre
						ref={pre}
						className={cx("pub-pre", !expanded && "pub-pre-closed", long && !expanded && "pub-fade")}
						data-testid="pub-testo-corpo"
					>
						{shown}
					</pre>
					<div className="actions">
						<CopyButton
							text={shown}
							label="Copia testo"
							testId="pub-copia-testo"
							variant="primary"
						/>
						{long || expanded ? (
							<Button
								variant="secondary"
								data-testid="pub-mostra-tutto"
								aria-expanded={expanded}
								onClick={() => setExpanded(value => !value)}
							>
								{expanded ? "Mostra meno" : "Mostra tutto"}
							</Button>
						) : null}
					</div>
				</>
			) : (
				<p className="hint">Nessun testo.</p>
			)}
		</Card>
	);
}

/** «Pubblicato?»: il link del post uscito e «Segna pubblicato»; dopo, quando, chi, il link e l'annullo. */
function PubblicatoBox({
	orgId,
	uscita,
	canWrite,
	onChanged
}: {
	orgId: string;
	uscita: UscitaDettaglio;
	canWrite: boolean;
	onChanged: (uscita: UscitaDettaglio) => void;
}) {
	const [link, setLink] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	async function act(work: () => Promise<UscitaDettaglio>) {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			onChanged(await work());
			setLink("");
		} catch (failure) {
			setError(messageOf(failure));
		}
		setPending(false);
	}

	const url = `${pubblicazioniUrl(orgId, uscita.id)}/pubblicato`;

	if (uscita.pubblicato)
		return (
			<Card as="section" className="pub-pubbox pub-pubbox-done" data-testid="pub-pubblicato">
				<p className="pub-pubbox-title">
					<Check size={15} aria-hidden="true" />
					Pubblicato
				</p>
				<p className="pub-pubbox-when" data-testid="pub-pubblicato-quando">
					{PUBBLICATA.format(uscita.pubblicato)}
					{uscita.pubblicatoDa ? `, segnato da ${uscita.pubblicatoDa}` : ""}
				</p>
				{uscita.linkPubblicato ? (
					<a
						className="pub-url"
						href={uscita.linkPubblicato}
						target="_blank"
						rel="noopener noreferrer"
						data-testid="pub-pubblicato-link"
					>
						{uscita.linkPubblicato}
					</a>
				) : null}
				{error ? <p className="alert">{error}</p> : null}
				{canWrite ? (
					<div className="actions">
						<Button
							variant="secondary"
							icon={Undo2}
							data-testid="pub-annulla"
							disabled={pending}
							onClick={() => act(() => api<UscitaDettaglio>("DELETE", url))}
						>
							Non ancora pubblicato
						</Button>
					</div>
				) : null}
			</Card>
		);

	if (!canWrite)
		return (
			<Card as="section" className="pub-pubbox" data-testid="pub-pubblicato">
				<p className="pub-pubbox-title">Non ancora pubblicato</p>
			</Card>
		);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		act(() => api<UscitaDettaglio>("POST", url, link.trim() ? { link: link.trim() } : {}));
	};

	return (
		<Card as="section" className="pub-pubbox" data-testid="pub-pubblicato">
			<form className="pub-pubbox-form" onSubmit={submit}>
				<label className="tf">
					<span className="tf-label">Pubblicato?</span>
					<input
						className="field"
						type="url"
						inputMode="url"
						data-testid="pub-link-pubblicato"
						placeholder="Link del post uscito (facoltativo)"
						maxLength={LINK_MAX}
						value={link}
						onChange={event => setLink(event.target.value)}
					/>
				</label>
				{error ? <p className="alert">{error}</p> : null}
				<div className="actions">
					<Button type="submit" icon={Check} data-testid="pub-segna" disabled={pending}>
						{pending ? "Segno…" : "Segna pubblicato"}
					</Button>
				</div>
			</form>
		</Card>
	);
}

export default function UscitaPage() {
	const { orgId = "", id = "" } = useParams();
	const uscitaId = /^\d+$/.test(id) ? Number(id) : NaN;
	const location = useLocation();
	const navigate = useNavigate();
	// Un lettore guarda, copia e scarica; modifica, elimina e segna pubblicato solo un membro.
	const canWrite = canDo(useRole(orgId), "membro");
	const { pubblicazioni } = usePubblicazioni(orgId);
	const [uscita, setUscita] = useState<UscitaDettaglio | null>(null);
	const [loadError, setLoadError] = useState("");
	const [agents, setAgents] = useState<Agent[] | null>(null);
	const [editing, setEditing] = useState(false);
	const [asking, setAsking] = useState(false);
	const [pending, setPending] = useState(false);
	// Un caricamento del modulo non riuscito arriva anche da «Nuova uscita».
	const [actionError, setActionError] = useState(
		() => (location.state as { avviso?: string } | null)?.avviso ?? ""
	);
	const latest = useRef(0);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		if (Number.isNaN(uscitaId)) {
			setLoadError("Uscita non trovata");
			return;
		}
		try {
			const next = await api<UscitaDettaglio>("GET", pubblicazioniUrl(orgId, uscitaId));
			if (turn !== latest.current) return;
			setUscita(next);
			setLoadError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			// Eliminata (anche da un'altra scheda): non c'è più niente da mostrare.
			if (statusOf(failure) === 404) {
				setUscita(null);
				setLoadError(messageOf(failure));
			} else setLoadError(OFFLINE);
		}
	}, [orgId, uscitaId]);

	const loadAgents = useCallback(async () => {
		if (!canWrite) return;
		try {
			setAgents(await api<Agent[]>("GET", agentsUrl(orgId)));
		} catch {
			// senza l'elenco «Chiedi la grafica» aspetta la prossima ricarica
		}
	}, [orgId, canWrite]);

	useEffect(() => {
		setUscita(null);
		setEditing(false);
		setAsking(false);
		load();
	}, [load]);

	useEffect(() => {
		loadAgents();
	}, [loadAgents]);

	useEvents(event => {
		if (event.type === "reconnect") {
			load();
			loadAgents();
		} else if (
			(event.type === "pubblicazioni" || event.type === "documenti") &&
			event.data.orgId === orgId
		)
			load();
		else if (event.type === "agent" && event.data.orgId === orgId) loadAgents();
	});

	// Un'uscita passa in ritardo alla sua ora (o a mezzanotte di Roma) senza
	// eventi: si rilegge ogni minuto a pagina visibile, e a mezzanotte.
	useReloadOnNewDay(load);
	useRefreshEvery(load);

	// Le grafiche di tutte le uscite, per seguire `stessaDi` fino a chi l'ha fatta.
	const tutte = useMemo(
		() => new Map((pubblicazioni?.uscite ?? []).flatMap(u => u.grafiche).map(g => [g.id, g])),
		[pubblicazioni]
	);

	const grafici = useMemo((): Grafici | null => {
		if (!uscita || !canWrite || !agents || uscita.stato === "pubblicato") return null;
		const attivi = agents.filter(a => a.attivo).map(a => a.nome);
		// Di partenza chi ha agganciato le altre grafiche della campagna, il più recente.
		const fatte = (pubblicazioni?.uscite ?? [])
			.filter(u => u.campagnaId === uscita.campagnaId)
			.flatMap(u => u.grafiche)
			.filter(g => g.agganciataTipo === "dipendente" && g.agganciataDa && attivi.includes(g.agganciataDa))
			.sort((a, b) => (b.agganciata ?? 0) - (a.agganciata ?? 0));
		return { agenti: attivi, predefinito: fatte[0]?.agganciataDa ?? attivi[0] ?? "" };
	}, [uscita, canWrite, agents, pubblicazioni]);

	const list = pubblicazioniPage(orgId);
	const campagna = uscita?.campagna ?? null;
	const quante = pubblicazioni?.uscite.filter(u => u.campagnaId === uscita?.campagnaId).length;
	const crumb = (
		<nav className="crumb" aria-label="Percorso" data-testid="crumb">
			<Link to={list} data-testid="pub-back">
				Pubblicazioni
			</Link>
			{uscita ? (
				<>
					<span aria-hidden="true">›</span>
					<span className="crumb-here" aria-current="page">
						{campagna?.nome ?? "Campagna"}
						{quante ? ` · ${quante === 1 ? "1 uscita" : `${quante} uscite`}` : ""}
					</span>
				</>
			) : null}
		</nav>
	);

	if (!uscita)
		return (
			<section className="page pub-page" data-testid="pub-scheda">
				{crumb}
				{loadError ? <ErrorState message={loadError} onRetry={load} /> : <Loading />}
			</section>
		);

	const remove = async () => {
		if (pending) return;
		setPending(true);
		setActionError("");
		try {
			await api("DELETE", pubblicazioniUrl(orgId, uscita.id));
			navigate(list, { replace: true });
		} catch (failure) {
			setActionError(messageOf(failure));
			setPending(false);
		}
	};

	// Chi ha fatto le grafiche, seguendo `stessaDi`.
	const fonte = (g: Grafica) => (g.stessaDi !== null ? (tutte.get(g.stessaDi) ?? g) : g);
	const grafiste = [...new Set(uscita.grafiche.map(g => fonte(g).agganciataDa).filter(Boolean))];
	const formato =
		uscita.formato === "carosello" && uscita.grafiche.length > 1
			? `carosello · ${uscita.grafiche.length} slide`
			: formatoUscitaLabel(uscita.formato).toLowerCase();
	const meta = [
		quandoLungo(uscita),
		formato,
		uscita.autore ? `scritto da ${uscita.autore}` : "",
		grafiste.length ? `grafica di ${grafiste.join(", ")}` : ""
	].filter(Boolean);
	const linkCommento = primoLink(uscita.primoCommento);

	if (canWrite && editing)
		return (
			<section className="page pub-page" data-testid="pub-scheda" data-modifica="">
				{crumb}
				<Card as="section" className="pub-form-box">
					<h1 className="pub-box-title">Modifica · {titoloUscita(uscita)}</h1>
					<UscitaForm
						orgId={orgId}
						campagne={pubblicazioni?.campagne ?? (campagna ? [campagna] : [])}
						uscita={uscita}
						onCancel={() => setEditing(false)}
						onSaved={(next, avviso) => {
							setUscita(next);
							setActionError(avviso);
							setEditing(false);
						}}
					/>
				</Card>
			</section>
		);

	return (
		<section className="page pub-page" data-testid="pub-scheda" data-stato={uscita.stato}>
			{crumb}
			<header className="pub-head" data-testid="pub-head">
				<div className="pub-head-text">
					<h1 className="page-title pub-head-title">
						<CanaleIcon canale={uscita.canale} size="lg" />
						{titoloUscita(uscita)}
					</h1>
					<p className="pub-meta">
						{meta.join(" · ")} <StatoChip uscita={uscita} dettaglio />
					</p>
				</div>
				{canWrite ? (
					<div className="actions">
						<Button
							variant="secondary"
							icon={FilePen}
							data-testid="pub-modifica"
							disabled={pending}
							onClick={() => {
								setAsking(false);
								setEditing(true);
							}}
						>
							Modifica
						</Button>
						<Button
							variant="secondary"
							icon={Trash2}
							data-testid="pub-elimina"
							disabled={pending}
							onClick={() => setAsking(true)}
						>
							Elimina
						</Button>
					</div>
				) : null}
			</header>
			{loadError ? <ErrorState message={loadError} onRetry={load} /> : null}
			{canWrite && asking ? (
				<Card as="section" className="ar-confirm" data-testid="pub-elimina-box">
					<p className="hint">
						Elimini l'uscita «{titoloUscita(uscita)}»? Le sue grafiche restano nell'archivio dei
						documenti.
					</p>
					<div className="actions">
						<Button
							variant="danger"
							icon={Trash2}
							data-testid="pub-elimina-conferma"
							disabled={pending}
							onClick={remove}
						>
							Elimina
						</Button>
						<Button
							variant="secondary"
							data-testid="pub-elimina-annulla"
							disabled={pending}
							onClick={() => setAsking(false)}
						>
							Annulla
						</Button>
					</div>
				</Card>
			) : null}
			{actionError ? <ErrorState message={actionError} /> : null}
			{uscita.avvertenze.length ? (
				<section className="pub-warn" data-testid="pub-avvertenze" aria-label="Prima di pubblicare">
					<b>Prima di pubblicare</b>
					<ul>
						{uscita.avvertenze.map((riga, i) => (
							<li key={i}>{riga}</li>
						))}
					</ul>
				</section>
			) : null}
			<div className="pub-cols">
				<div className="pub-col">
					<TestoBox key={uscita.id} testo={uscita.testo} variante={uscita.variante} />
					{uscita.primoCommento ? (
						<Card as="section" className="pub-box" data-testid="pub-commento">
							<h2 className="pub-box-title">Primo commento</h2>
							<pre className="pub-pre">{uscita.primoCommento}</pre>
							<div className="actions">
								<CopyButton
									text={uscita.primoCommento}
									label="Copia commento"
									testId="pub-copia-commento"
									variant="primary"
								/>
								{linkCommento ? (
									<CopyButton
										text={linkCommento}
										label="Copia solo il link"
										testId="pub-copia-link-commento"
									/>
								) : null}
							</div>
						</Card>
					) : null}
					{uscita.link ? (
						<Card as="section" className="pub-box" data-testid="pub-link-box">
							<h2 className="pub-box-title">
								{uscita.canale === "instagram" ? "Link in bio" : "Link"}
							</h2>
							<p className="pub-url" data-testid="pub-link">
								{uscita.link}
							</p>
							<div className="actions">
								<CopyButton
									text={uscita.link}
									label={uscita.canale === "instagram" ? "Copia link in bio" : "Copia link"}
									testId="pub-copia-link"
								/>
							</div>
						</Card>
					) : null}
				</div>
				<div className="pub-col">
					<GraficheStrip orgId={orgId} uscita={uscita} grafici={grafici} />
					<PubblicatoBox orgId={orgId} uscita={uscita} canWrite={canWrite} onChanged={setUscita} />
				</div>
			</div>
		</section>
	);
}
