import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { RotateCw, ShieldCheck } from "lucide-react";

import {
	api,
	comandoAccesso,
	formatDateTime,
	fornitoriUrl,
	NOMI_PERMESSI,
	PROGRAMMI,
	useFornitori,
	useMe,
	verificaRecinto,
	type Fornitore,
	type RecintoCodex
} from "../api";
import CopyLink from "../components/CopyLink";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip, { type ChipTone } from "../ui/Chip";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import { SettingsTabs } from "../layout/SectionTabs";

const CONFERMA_RECINTO =
	"Usa la quota del tuo abbonamento ChatGPT: circa 20 giri brevi, qualche minuto. Procedere?";

const dataDi = (iso: string | null) => {
	const ms = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(ms) ? "" : formatDateTime(ms);
};

/** Lo stato del programma, come nella spec: collegato, senza accesso, non trovato. */
function statoDi(f: Fornitore): { tone: ChipTone; label: string } {
	if (!f.installato) return { tone: "err", label: "Non trovato" };
	if (f.accesso === false) return { tone: "warn", label: "Installato ma senza accesso" };
	if (f.accesso === true) return { tone: "ok", label: "Collegato" };
	return { tone: "neutral", label: "Installato" };
}

/** L'esito della verifica del recinto di Codex, in una parola e una riga. */
function esitoDi(r: RecintoCodex): { tone: ChipTone; label: string; text: string } {
	if (r.inCorso)
		return {
			tone: "warn",
			label: "Verifica in corso",
			text: "Ci vuole qualche minuto: l'esito arriva qui da solo."
		};
	if (r.ok)
		return {
			tone: "ok",
			label: "Passata",
			text: `${[`Per Codex ${r.versione ?? ""}`.trim(), dataDi(r.data)]
				.filter(Boolean)
				.join(", il ")}.`
		};
	if (r.esito === "non passata")
		return {
			tone: "err",
			label: "Non passata",
			text: "I dipendenti GPT non partono."
		};
	if (r.esito === null)
		return {
			tone: "err",
			label: "Nessuna verifica",
			text: "I dipendenti GPT non partono finché la verifica non è passata."
		};
	return {
		tone: "warn",
		label: "Da rifare",
		text: `${r.motivo ? `${r.motivo}. ` : ""}I dipendenti GPT non partono finché non la rifai.`
	};
}

/**
 * Il recinto di Codex: l'esito della verifica, i permessi che non applica e,
 * per il proprietario, «Verifica il recinto» (con la conferma: consuma la
 * quota ChatGPT). Una verifica alla volta.
 */
function Recinto({
	fornitore,
	recinto,
	owner,
	onStarted
}: {
	fornitore: Fornitore;
	recinto: RecintoCodex;
	owner: boolean;
	onStarted: () => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const esito = esitoDi(recinto);
	const nonApplicati = recinto.permessiNonApplicati.map(k => NOMI_PERMESSI[k] ?? k);
	const ultima = recinto.ultima;

	async function start() {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await verificaRecinto();
			setAsking(false);
			await onStarted();
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<div
			className="ai-recinto"
			data-testid="ai-recinto"
			data-esito={recinto.ok ? "ok" : (recinto.esito ?? "")}
		>
			<div className="ai-recinto-head">
				<span className="ai-label">Recinto di Codex</span>
				<Chip tone={esito.tone} data-testid="ai-recinto-esito">
					{esito.label}
				</Chip>
			</div>
			<p className="hint">{esito.text}</p>
			{nonApplicati.length > 0 ? (
				<p className="hint" data-testid="ai-recinto-non-applicati">
					{`Con GPT restano spenti: ${nonApplicati.join(", ")}.`}
				</p>
			) : null}
			{ultima && ultima.esito === "non conclusa" && !recinto.inCorso ? (
				<p className="alert warn ai-alert" data-testid="ai-recinto-ultima" role="status">
					{ultima.messaggio || "La verifica non si è conclusa"}
				</p>
			) : null}
			{owner ? (
				<div className="ai-recinto-actions">
					{asking && !recinto.inCorso ? (
						<div className="ai-confirm" data-testid="ai-verifica-recinto-domanda">
							<p className="hint">{CONFERMA_RECINTO}</p>
							<div className="ai-actions">
								<Button
									data-testid="ai-verifica-recinto-conferma"
									disabled={pending}
									onClick={start}
								>
									Procedi
								</Button>
								<Button
									variant="secondary"
									disabled={pending}
									onClick={() => setAsking(false)}
								>
									Annulla
								</Button>
							</div>
						</div>
					) : (
						<Button
							variant="secondary"
							icon={ShieldCheck}
							data-testid="ai-verifica-recinto"
							disabled={recinto.inCorso || !fornitore.installato}
							onClick={() => {
								setError("");
								setAsking(true);
							}}
						>
							{recinto.inCorso ? "Verifica in corso…" : "Verifica il recinto"}
						</Button>
					)}
					{!fornitore.installato ? (
						<p className="hint">Prima serve Codex installato.</p>
					) : null}
				</div>
			) : null}
			{error ? (
				<p className="alert ai-alert" role="alert" data-testid="ai-recinto-errore">
					{error}
				</p>
			) : null}
		</div>
	);
}

/** La scheda di un'AI: stato, versione, accesso, modelli, programma, «Verifica», «Usabile». */
function FornitoreCard({
	fornitore,
	orgId,
	owner,
	checking,
	onCheck,
	onChanged
}: {
	fornitore: Fornitore;
	orgId: string;
	owner: boolean;
	checking: boolean;
	onCheck: () => void;
	onChanged: () => Promise<void>;
}) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	// Spegnere un'AI ferma i dipendenti che la usano: prima si chiede.
	const [askingOff, setAskingOff] = useState(false);
	// L'interruttore cambia subito; se il server dice di no torna com'era.
	const [usabile, setUsabile] = useState(fornitore.usabile);
	useEffect(() => setUsabile(fornitore.usabile), [fornitore.usabile]);
	const stato = statoDi(fornitore);
	const programma = PROGRAMMI[fornitore.id] ?? fornitore.nome;
	const comando =
		fornitore.installato && fornitore.accesso === false
			? comandoAccesso(fornitore.dettaglio)
			: "";

	async function toggle(next: boolean) {
		if (pending) return;
		setAskingOff(false);
		setPending(true);
		setError("");
		setUsabile(next);
		try {
			await api("PUT", fornitoriUrl(orgId, fornitore.id), { usabile: next });
			await onChanged();
		} catch (failure) {
			setUsabile(fornitore.usabile);
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<Card
			as="section"
			className="ai-card"
			data-testid="ai-fornitore"
			data-id={fornitore.id}
			aria-labelledby={`ai-${fornitore.id}`}
		>
			<div className="ai-card-head">
				<h2 className="box-title ai-name" id={`ai-${fornitore.id}`}>
					{fornitore.nome}
				</h2>
				<Chip tone={stato.tone} data-testid="ai-stato">
					{stato.label}
				</Chip>
			</div>
			<dl className="kv ai-kv">
				<dt>Versione</dt>
				<dd data-testid="ai-versione">
					{fornitore.versione ? `${programma} ${fornitore.versione}` : "—"}
				</dd>
				<dt>Accesso</dt>
				<dd data-testid="ai-accesso">
					{!fornitore.installato
						? "—"
						: fornitore.accesso === true
							? "Fatto"
							: fornitore.accesso === false
								? "Manca"
								: "Non si legge"}
				</dd>
				<dt>Modelli</dt>
				<dd data-testid="ai-modelli">
					{fornitore.modelli.length > 0
						? fornitore.modelli.map(m => m.nome).join(", ")
						: "—"}
				</dd>
				<dt>Programma</dt>
				<dd>
					<span className="mono ai-path" data-testid="ai-programma">
						{fornitore.programma ?? "Non trovato"}
					</span>
				</dd>
			</dl>
			{!fornitore.installato ? (
				<p className="hint" data-testid="ai-dettaglio">
					{`${fornitore.dettaglio}: installa ${programma} o indica il percorso del programma nelle impostazioni dell'app per Mac (${fornitore.variabile}).`}
				</p>
			) : fornitore.accesso === true ? null : (
				<p className="hint" data-testid="ai-dettaglio">
					{comando ? `${programma} non ha l'accesso: apri Terminale e lancia` : fornitore.dettaglio}
				</p>
			)}
			{comando ? (
				<CopyLink
					text={comando}
					testId="ai-login-comando"
					label={`Comando per l'accesso di ${programma}`}
				/>
			) : null}
			{fornitore.installato ? (
				<p className="hint">
					{`Il percorso lo cambi nelle impostazioni dell'app per Mac (${fornitore.variabile}).`}
				</p>
			) : null}
			<div className="ai-actions">
				<Button
					variant="secondary"
					icon={RotateCw}
					data-testid="ai-verifica"
					disabled={checking}
					onClick={onCheck}
				>
					{checking ? "Verifico…" : "Verifica"}
				</Button>
				<label
					className={cx("switch-chip", usabile ? "switch-on" : "switch-off")}
					data-testid="ai-usabile-box"
				>
					<input
						type="checkbox"
						data-testid="ai-usabile"
						aria-label={`${fornitore.nome} usabile dai dipendenti`}
						checked={usabile}
						disabled={pending || askingOff}
						onChange={event => {
							setError("");
							if (event.target.checked) toggle(true);
							else setAskingOff(true);
						}}
					/>
					<span className="switch-dot" aria-hidden="true" />
					{usabile ? "Usabile dai dipendenti" : "Spenta per i dipendenti"}
				</label>
			</div>
			{askingOff ? (
				<div className="ai-confirm" data-testid="ai-spegni-domanda">
					<p className="hint">{`I dipendenti che usano ${fornitore.nome} si fermano. Spegnere?`}</p>
					<div className="ai-actions">
						<Button
							data-testid="ai-spegni-conferma"
							disabled={pending}
							onClick={() => toggle(false)}
						>
							Spegni
						</Button>
						<Button
							variant="secondary"
							data-testid="ai-spegni-annulla"
							disabled={pending}
							onClick={() => setAskingOff(false)}
						>
							Annulla
						</Button>
					</div>
				</div>
			) : null}
			{usabile ? null : (
				<p className="hint" data-testid="ai-spenta">
					{`I dipendenti con ${fornitore.nome} si fermano con un avviso, e il modulo non la offre.`}
				</p>
			)}
			{error ? (
				<p className="alert ai-alert" role="alert" data-testid="ai-errore">
					{error}
				</p>
			) : null}
			{fornitore.recinto ? (
				<Recinto
					fornitore={fornitore}
					recinto={fornitore.recinto}
					owner={owner}
					onStarted={onChanged}
				/>
			) : null}
		</Card>
	);
}

/**
 * Impostazioni → AI collegate (amministratori): per ogni AI il suo programma
 * (dove sta, versione, accesso, modelli) e se i dipendenti la possono usare.
 * I programmi li indica l'app per Mac: qui si vedono soltanto. Per GPT anche
 * l'esito della verifica del recinto di Codex.
 */
export default function AiPage() {
	const { orgId = "" } = useParams();
	const me = useMe();
	const owner = Boolean(me?.utente.proprietario);
	const { fornitori, error, reload } = useFornitori(orgId);
	// «Verifica» rilancia i controlli di tutte: quale scheda l'ha chiesto.
	const [checking, setChecking] = useState("");

	async function check(id: string) {
		setChecking(id);
		await reload();
		setChecking("");
	}

	return (
		<section className="page settings-page ai-page" data-testid="ai-page">
			<SettingsTabs orgId={orgId} />
			<p className="hint ai-intro">
				Le AI con cui lavorano i dipendenti: ognuno ne usa una, scelta nel suo modulo.
				L'accesso si fa con il programma dell'AI; ai-company lo legge soltanto.
			</p>
			{error ? <ErrorState message={error} onRetry={reload} /> : null}
			{!fornitori && !error ? <Loading label="Controllo i programmi…" /> : null}
			{fornitori ? (
				<div className="ai-grid">
					{fornitori.map(fornitore => (
						<FornitoreCard
							key={fornitore.id}
							fornitore={fornitore}
							orgId={orgId}
							owner={owner}
							checking={checking === fornitore.id}
							onCheck={() => check(fornitore.id)}
							onChanged={reload}
						/>
					))}
				</div>
			) : null}
		</section>
	);
}
