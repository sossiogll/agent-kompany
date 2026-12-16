import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { KeyRound, UserMinus, UserPlus, X } from "lucide-react";

import {
	api,
	orgUrl,
	reloadMe,
	RUOLI,
	ruoloLabel,
	useEvents,
	useMe,
	type Ruolo
} from "../api";
import CopyLink from "../components/CopyLink";
import Avatar from "../ui/Avatar";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import Section from "../ui/Section";
import { SettingsTabs } from "../layout/SectionTabs";

interface Persona {
	utenteId: string;
	nome: string;
	email: string;
	ruolo: Ruolo;
	proprietario: boolean;
}

interface InvitoAperto {
	id: string;
	email: string;
	ruolo: Ruolo;
	// In millisecondi.
	scade: number;
}

interface Persone {
	iscritti: Persona[];
	inviti: InvitoAperto[];
}

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

const DAY = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long" });

function RoleSelect({
	value,
	onChange,
	testId,
	label,
	disabled
}: {
	value: Ruolo;
	onChange: (ruolo: Ruolo) => void;
	testId: string;
	label: string;
	disabled?: boolean;
}) {
	return (
		<select
			className="field role-select"
			data-testid={testId}
			aria-label={label}
			value={value}
			disabled={disabled}
			onChange={event => onChange(event.target.value as Ruolo)}
		>
			{RUOLI.map(([ruolo, text]) => (
				<option key={ruolo} value={ruolo}>
					{text}
				</option>
			))}
		</select>
	);
}

/** Un iscritto: nome, email, ruolo da cambiare, «Togli»; per il proprietario, il link della password. */
function PersonRow({
	persona,
	orgId,
	owner,
	onChanged
}: {
	persona: Persona;
	orgId: string;
	// Chi guarda è il proprietario: può dare un link per la password.
	owner: boolean;
	onChanged: () => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [passwordLink, setPasswordLink] = useState("");
	const url = `${orgUrl(orgId)}/persone/${encodeURIComponent(persona.utenteId)}`;

	async function act(fn: () => Promise<unknown>) {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await fn();
			await onChanged();
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<li className="person" data-testid="person-row">
			<div className="person-who">
				<Avatar name={persona.nome} size="lg" />
				<span className="person-text">
					<span className="person-name">{persona.nome}</span>
					<span className="person-email">{persona.email}</span>
				</span>
			</div>
			<div className="person-actions">
				{persona.proprietario ? (
					<Chip tone="sel" className="person-owner">
						Proprietario
					</Chip>
				) : (
					<>
						<RoleSelect
							value={persona.ruolo}
							testId="person-role"
							label={`Ruolo di ${persona.nome}`}
							disabled={pending}
							onChange={ruolo => act(() => api("PUT", url, { ruolo }))}
						/>
						{owner ? (
							<Button
								variant="ghost"
								icon={KeyRound}
								data-testid="person-password"
								disabled={pending}
								onClick={() =>
									act(async () => {
										const { link } = await api<{ link: string }>(
											"POST",
											`/api/utenti/${encodeURIComponent(persona.utenteId)}/link-password`
										);
										setPasswordLink(link);
									})
								}
							>
								Link per la password
							</Button>
						) : null}
						{asking ? null : (
							<Button
								variant="ghost"
								icon={UserMinus}
								className="person-remove"
								data-testid="person-remove"
								disabled={pending}
								onClick={() => setAsking(true)}
							>
								Togli
							</Button>
						)}
					</>
				)}
			</div>
			{asking ? (
				<div className="person-confirm">
					<span className="hint">
						Togli {persona.nome} dall'organizzazione? Il suo account resta.
					</span>
					<Button
						variant="danger"
						data-testid="person-remove-confirm"
						disabled={pending}
						onClick={() => act(() => api("DELETE", url))}
					>
						Togli
					</Button>
					<Button variant="secondary" onClick={() => setAsking(false)}>
						Annulla
					</Button>
				</div>
			) : null}
			{passwordLink ? (
				<div className="person-link">
					<p className="hint">
						Mandalo a {persona.nome}: vale 7 giorni, una volta sola, e chiude le sue sessioni.
					</p>
					<CopyLink
						path={passwordLink}
						testId="password-link"
						label={`Link per la password di ${persona.nome}`}
					/>
				</div>
			) : null}
			{error ? <ErrorState message={error} className="person-error" /> : null}
		</li>
	);
}

/** Il modulo «Invita»: email e ruolo, poi il link da copiare. */
function InviteForm({ orgId, onSent }: { orgId: string; onSent: () => Promise<void> }) {
	const [email, setEmail] = useState("");
	const [ruolo, setRuolo] = useState<Ruolo>("membro");
	const [link, setLink] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			const created = await api<{ link: string }>("POST", `${orgUrl(orgId)}/inviti`, {
				email,
				ruolo
			});
			setLink(created.link);
			setEmail("");
			await onSent();
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}

	return (
		<form className="invite-form" data-testid="invite-form" onSubmit={submit}>
			<div className="invite-fields">
				<input
					className="field"
					type="email"
					required
					maxLength={254}
					placeholder="nome@esempio.it"
					aria-label="Email da invitare"
					data-testid="invite-email-field"
					value={email}
					onChange={e => setEmail(e.target.value)}
				/>
				<RoleSelect value={ruolo} onChange={setRuolo} testId="invite-role" label="Ruolo" />
				<Button type="submit" icon={UserPlus} data-testid="invite-create" disabled={pending}>
					Crea il link
				</Button>
			</div>
			{error ? (
				<p className="alert form-alert" role="alert" data-testid="invite-error">
					{error}
				</p>
			) : null}
			{link ? (
				<div className="invite-result" data-testid="invite-result">
					<p className="hint">
						Mandalo a chi inviti: vale 7 giorni e si usa una volta sola.
					</p>
					<CopyLink path={link} testId="invite-link" label="Link dell'invito" />
				</div>
			) : null}
		</form>
	);
}

/**
 * Persone (solo per gli amministratori): chi è iscritto e con che ruolo, gli
 * inviti ancora aperti, il modulo per invitare.
 */
export default function PeoplePage() {
	const { orgId = "" } = useParams();
	const me = useMe();
	const [persone, setPersone] = useState<Persone | null>(null);
	const [error, setError] = useState("");
	const [cancelError, setCancelError] = useState("");
	const latest = useRef(0);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const next = await api<Persone>("GET", `${orgUrl(orgId)}/persone`);
			if (turn !== latest.current) return;
			setPersone(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 403 || status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setPersone(null);
		load();
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
	});

	// Cambiando il proprio ruolo cambiano anche i comandi che si vedono.
	const changed = useCallback(async () => {
		await Promise.all([load(), reloadMe()]);
	}, [load]);

	async function cancel(id: string) {
		setCancelError("");
		try {
			await api("DELETE", `${orgUrl(orgId)}/inviti/${encodeURIComponent(id)}`);
			await load();
		} catch (failure) {
			setCancelError((failure as Error).message);
		}
	}

	return (
		<section className="page settings-page people-page" data-testid="people-page">
			<SettingsTabs orgId={orgId} />
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{!persone && !error ? <Loading /> : null}
			{persone ? (
				<Card as="section" className="sections">
					<Section
						title="Iscritti"
						hint="Amministratore: tutto, anche agenti, impostazioni e persone. Membro: crea e sposta task, conferma e chiede modifiche. Lettore: guarda e basta."
					>
						<ul className="people-list">
							{persone.iscritti.map(persona => (
								<PersonRow
									key={persona.utenteId}
									persona={persona}
									orgId={orgId}
									owner={Boolean(me?.utente.proprietario)}
									onChanged={changed}
								/>
							))}
						</ul>
					</Section>
					<Section title="Inviti aperti" hint="Un link vale 7 giorni e si usa una volta sola.">
						{persone.inviti.length === 0 ? (
							<p className="hint sec-empty" data-testid="invites-empty">
								Nessun invito aperto.
							</p>
						) : (
							<ul className="people-list">
								{persone.inviti.map(invito => (
									<li key={invito.id} className="person invite" data-testid="invite-row">
										<span className="person-text">
											<span className="person-name">{invito.email}</span>
											<span className="person-email">
												Scade il {DAY.format(invito.scade)}
											</span>
										</span>
										<div className="person-actions">
											<Chip>{ruoloLabel(invito.ruolo)}</Chip>
											<Button
												variant="ghost"
												icon={X}
												data-testid="invite-cancel"
												aria-label={`Annulla l'invito a ${invito.email}`}
												onClick={() => cancel(invito.id)}
											>
												Annulla
											</Button>
										</div>
									</li>
								))}
							</ul>
						)}
						{cancelError ? <ErrorState message={cancelError} /> : null}
					</Section>
					<Section
						title="Invita"
						hint="Nasce un link da copiare e mandare. Chi ha già un account entra con la sua password."
					>
						<InviteForm orgId={orgId} onSent={load} />
					</Section>
				</Card>
			) : null}
		</section>
	);
}
