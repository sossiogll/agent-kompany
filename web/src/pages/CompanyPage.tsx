import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { useLocation, useParams } from "react-router";

import {
	agentsUrl,
	api,
	canDo,
	setPausa,
	useAzienda,
	useEvents,
	useRole,
	type Agent,
	type Azienda
} from "../api";
import AziendaForm from "../components/AziendaForm";
import MarkdownText from "../components/MarkdownText";
import ObiettivoCard from "../components/ObiettivoCard";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import Section from "../ui/Section";
import { SettingsTabs } from "../layout/SectionTabs";

/** Per chi non amministra: la pausa a parole, senza l'interruttore. */
function PausaState({ pausa }: { pausa: boolean }) {
	return (
		<Card as="section" className={cx("pausa-box", pausa && "pausa-on")} data-testid="pausa-box">
			<div className="pausa-top">
				<div className="pausa-text">
					<h2 className="box-title">Pausa</h2>
					<p className="hint">
						{pausa
							? "L'azienda è ferma: nessun giro parte e i task in coda aspettano."
							: "L'azienda lavora: la ferma e la riprende chi la amministra."}
					</p>
				</div>
				<Chip tone={pausa ? "warn" : "ok"} data-testid="pausa-stato">
					{pausa ? "In pausa" : "Al lavoro"}
				</Chip>
			</div>
		</Card>
	);
}

/** La missione da leggere: la cambia chi amministra. */
function MissioneView({ azienda }: { azienda: Azienda }) {
	return (
		<Card as="section" className="sections" data-testid="azienda-view">
			<Section title="Missione" hint="Per che cosa lavora l'azienda. Ogni agente la legge all'inizio di ogni giro.">
				{azienda.missione.trim() ? (
					<MarkdownText text={azienda.missione} testId="missione-text" />
				) : (
					<p className="hint sec-empty">Nessuna missione scritta.</p>
				)}
			</Section>
		</Card>
	);
}

/** Gli obiettivi da leggere: la misura, chi li segue e i punti della situazione. */
function ObiettiviView({
	orgId,
	azienda,
	admin,
	onChanged
}: {
	orgId: string;
	azienda: Azienda;
	admin: boolean;
	onChanged: () => void;
}) {
	// Chi amministra ha già l'elenco nel modulo: qui compare se c'è qualcosa da leggere.
	if (azienda.obiettivi.length === 0 && admin) return null;
	return (
		<Card as="section" className="obj-view" data-testid="obiettivi-view">
			<h2 className="box-title">Obiettivi e punti della situazione</h2>
			{azienda.obiettivi.length === 0 ? (
				<p className="hint sec-empty" data-testid="obiettivi-vuoto">
					Nessun obiettivo.
				</p>
			) : (
				<ul className="obj-list">
					{azienda.obiettivi.map(o => (
						<ObiettivoCard key={o.id} orgId={orgId} obiettivo={o} canEdit={admin} onChanged={onChanged} />
					))}
				</ul>
			)}
		</Card>
	);
}

/**
 * La pausa con i pulsanti: «Ferma l'azienda» chiede conferma (i giri in corso
 * si interrompono); in pausa ci sono i due modi di riprendere. La pagina si
 * aggiorna da sola con l'evento `org`.
 */
function PausaBox({ orgId, pausa, onChanged }: { orgId: string; pausa: boolean; onChanged: () => void }) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [confirming, setConfirming] = useState(false);

	async function change(next: boolean, rilancia = false) {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await setPausa(orgId, next, rilancia);
			setConfirming(false);
			onChanged();
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<Card as="section" className={cx("pausa-box", pausa && "pausa-on")} data-testid="pausa-box">
			<div className="pausa-top">
				<div className="pausa-text">
					<h2 className="box-title">Pausa</h2>
					<p className="hint">
						{pausa
							? "L'azienda è ferma: nessun giro parte e i task in coda aspettano."
							: "Ferma l'azienda: i giri in corso si interrompono (il task va in errore, con «Riprova») e non ne parte nessun altro."}
					</p>
				</div>
				<span className={cx("pausa-state", pausa && "on")} data-testid="pausa-stato">
					<span className="pausa-dot" aria-hidden="true" />
					{pausa ? "In pausa" : "Al lavoro"}
				</span>
			</div>
			{/* Una chiave per gruppo: un pulsante non diventa un altro sfumando il colore. */}
			{pausa ? (
				<div key="riprendi" className="actions pausa-actions">
					<Button
						icon={Play}
						data-testid="pausa-rilancia"
						disabled={pending}
						onClick={() => change(false, true)}
					>
						Riprendi e rilancia i fermati
					</Button>
					<Button
						variant="secondary"
						data-testid="pausa-riprendi"
						disabled={pending}
						onClick={() => change(false)}
					>
						Riprendi
					</Button>
				</div>
			) : confirming ? (
				<div
					key="conferma"
					className="actions pausa-actions pausa-confirm"
					data-testid="pausa-conferma-box"
				>
					<span className="hint">Fermo davvero? I giri in corso si interrompono.</span>
					<Button
						variant="danger"
						icon={Pause}
						data-testid="pausa-conferma"
						disabled={pending}
						onClick={() => change(true)}
					>
						Ferma
					</Button>
					<Button
						variant="secondary"
						data-testid="pausa-annulla"
						disabled={pending}
						onClick={() => setConfirming(false)}
					>
						Annulla
					</Button>
				</div>
			) : (
				<div key="ferma" className="actions pausa-actions">
					<Button
						variant="secondary"
						icon={Pause}
						data-testid="pausa-ferma"
						disabled={pending}
						onClick={() => setConfirming(true)}
					>
						Ferma l'azienda
					</Button>
				</div>
			)}
			{error ? (
				<p className="alert" role="alert">
					{error}
				</p>
			) : null}
		</Card>
	);
}

/** Azienda: pausa, missione e obiettivi (modulo, misura e punti della situazione). */
export default function CompanyPage() {
	const { orgId = "" } = useParams();
	// Pausa, missione, obiettivi e punti: li cambiano gli amministratori.
	const admin = canDo(useRole(orgId), "amministratore");
	const { hash } = useLocation();
	const { azienda, error, reload } = useAzienda(orgId);
	const [agents, setAgents] = useState<Agent[]>([]);
	const latest = useRef(0);
	const scrolled = useRef("");

	const loadAgents = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const list = await api<Agent[]>("GET", agentsUrl(orgId));
			if (turn === latest.current) setAgents(list);
		} catch {
			// la pagina mostra l'errore dell'azienda; i destinatari restano quelli di prima
		}
	}, [orgId]);

	useEffect(() => {
		setAgents([]);
		loadAgents();
	}, [loadAgents]);

	useEvents(event => {
		if (event.type === "reconnect") loadAgents();
		else if ((event.type === "agent" && event.data.orgId === orgId) || (event.type === "org" && event.data.id === orgId))
			loadAgents();
	});

	// I task proposti da un punto cambiano colonna: la lista dei punti li segue
	// (con un attimo di respiro, i task cambiano spesso).
	const refresh = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEvents(event => {
		if (event.type !== "task" || event.data.orgId !== orgId) return;
		if (refresh.current) clearTimeout(refresh.current);
		refresh.current = setTimeout(reload, 600);
	});
	useEffect(
		() => () => {
			if (refresh.current) clearTimeout(refresh.current);
		},
		[]
	);

	// Il link di un task a «il suo obiettivo»: una volta caricata la lista, si scorre fin lì.
	useEffect(() => {
		if (!azienda || !hash || scrolled.current === hash) return;
		// Un indirizzo storto come #% non deve far crollare la pagina: si ignora.
		let id: string;
		try {
			id = decodeURIComponent(hash.slice(1));
		} catch {
			return;
		}
		const target = document.getElementById(id);
		if (!target) return;
		scrolled.current = hash;
		target.scrollIntoView({ block: "start" });
	}, [azienda, hash]);

	return (
		<section className="page azienda-page" data-testid="azienda">
			<SettingsTabs orgId={orgId} />
			{error && !azienda ? <ErrorState message={error} onRetry={reload} /> : null}
			{!azienda && !error ? <Loading /> : null}
			{azienda ? (
				<>
					{admin ? (
						<>
							<PausaBox orgId={orgId} pausa={azienda.pausa} onChanged={reload} />
							{/* Una volta sola: i valori di partenza non si rileggono, per non cancellare ciò che si scrive. */}
							<AziendaForm key={orgId} orgId={orgId} initial={azienda} agents={agents} />
						</>
					) : (
						<>
							<PausaState pausa={azienda.pausa} />
							<MissioneView azienda={azienda} />
						</>
					)}
					<ObiettiviView orgId={orgId} azienda={azienda} admin={admin} onChanged={reload} />
				</>
			) : null}
		</section>
	);
}
