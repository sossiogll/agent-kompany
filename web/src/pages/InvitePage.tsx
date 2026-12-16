import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";

import {
	api,
	logout,
	rememberOrg,
	ruoloLabel,
	signedIn,
	type Me,
	type Ruolo
} from "../api";
import AuthCard, { AuthField } from "../components/AuthCard";
import Button from "../ui/Button";
import Loading from "../ui/Loading";
import type { StatoAccesso } from "./LoginPage";

/** Che cosa apre il link: un invito in un'organizzazione o una password nuova. */
interface Link {
	tipo: "invito" | "password";
	orgNome: string | null;
	email: string;
	ruolo: Ruolo | null;
	// L'email ha già un account: si entra con la sua password, non se ne crea uno.
	account: boolean;
}

const tokenUrl = (token: string) => `/api/accesso/invito/${encodeURIComponent(token)}`;

/**
 * Il link di un invito, o quello per scegliere una password nuova. Chi non ha
 * un account sceglie nome e password; chi ce l'ha entra con la sua password,
 * o con la sessione già aperta di quell'account.
 */
export default function InvitePage() {
	const { token = "" } = useParams();
	const navigate = useNavigate();
	const [link, setLink] = useState<Link | null>(null);
	const [stato, setStato] = useState<StatoAccesso | null>(null);
	const [gone, setGone] = useState("");
	const [nome, setNome] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	// 403: l'invito è per un altro account, e questo browser è dentro con un altro.
	const [wrongAccount, setWrongAccount] = useState(false);
	// 409 per chi ha già l'account: il suo nome è quello di un agente, e qui non
	// c'è il campo per cambiarlo.
	const [nameTaken, setNameTaken] = useState(false);
	const [pending, setPending] = useState(false);

	const load = useCallback(async () => {
		try {
			const [found, current] = await Promise.all([
				api<Link>("GET", tokenUrl(token)),
				api<StatoAccesso>("GET", "/api/accesso/stato")
			]);
			setLink(found);
			setStato(current);
			setGone("");
		} catch (failure) {
			const status = (failure as { status?: number }).status;
			setGone(status ? (failure as Error).message : "La bacheca non risponde: il programma è acceso?");
		}
	}, [token]);

	useEffect(() => {
		load();
	}, [load]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending || !link) return;
		setPending(true);
		setError("");
		setWrongAccount(false);
		setNameTaken(false);
		try {
			const before = stato?.utente ? Object.keys((await api<Me>("GET", "/api/me")).ruoli) : [];
			await api("POST", tokenUrl(token), link.account ? { password } : { nome, password });
			const me = await signedIn();
			// Si apre l'organizzazione appena raggiunta, se si riconosce.
			const joined = me ? Object.keys(me.ruoli).find(id => !before.includes(id)) : undefined;
			if (joined) rememberOrg(joined);
			navigate(joined ? `/o/${encodeURIComponent(joined)}/tasks` : "/", { replace: true });
		} catch (failure) {
			setError((failure as Error).message);
			const status = (failure as { status?: number }).status;
			setWrongAccount(status === 403);
			setNameTaken(status === 409 && link.account && link.tipo === "invito");
			setPending(false);
		}
	}

	async function leave() {
		await logout();
		setError("");
		setWrongAccount(false);
		await load();
	}

	if (gone)
		return (
			<AuthCard title="Link non valido" testId="invite-page">
				<p className="alert auth-alert" role="alert" data-testid="invite-error">
					{gone}
				</p>
				<Link className="btn secondary auth-submit" to="/entra">
					Vai ad Accedi
				</Link>
			</AuthCard>
		);
	if (!link || !stato)
		return (
			<AuthCard title="Invito" testId="invite-page">
				<Loading />
			</AuthCard>
		);

	const forPassword = link.tipo === "password";
	const signedAs = stato.utente;
	const someoneElse = signedAs !== null && signedAs.email !== link.email.toLowerCase();
	// Un invito aperto con la sessione di un altro account: prima si esce. Il
	// link della password no: non guarda la sessione, e chi lo usa entra con
	// l'account del link.
	const otherAccount = link.account && !forPassword && someoneElse;
	const sameAccount = link.account && signedAs !== null && !otherAccount;

	const title = forPassword ? "Scegli una password nuova" : "Accetta l'invito";
	return (
		<AuthCard title={title} testId="invite-page">
			{forPassword ? (
				<>
					<p className="auth-text">
						Per l'account <strong>{link.email}</strong>. Le sessioni aperte si chiudono.
					</p>
					{someoneElse ? (
						<p className="alert warn auth-alert" data-testid="invite-switch">
							Sei dentro come {signedAs.nome}: salvando, entri come {link.email}.
						</p>
					) : null}
				</>
			) : (
				<>
					<p className="auth-text" data-testid="invite-org">
						Entri in <strong>{link.orgNome}</strong> come{" "}
						<strong>{link.ruolo ? ruoloLabel(link.ruolo).toLowerCase() : ""}</strong>, con
						l'email <strong data-testid="invite-email">{link.email}</strong>.
					</p>
					{/* Un account nuovo: accettando si esce da quello di adesso. */}
					{!link.account && someoneElse ? (
						<p className="alert warn auth-alert" data-testid="invite-switch">
							Sei dentro come {signedAs.nome}: salvando, entri come {link.email}.
						</p>
					) : null}
				</>
			)}
			{otherAccount ? (
				<div className="auth-form" data-testid="invite-other">
					<p className="alert warn auth-alert">
						Sei dentro come {signedAs.nome}. L'invito è per {link.email}: esci, poi entra con
						la password di quell'account.
					</p>
					<Button
						variant="secondary"
						className="auth-submit"
						data-testid="invite-esci"
						onClick={leave}
					>
						Esci da {signedAs.nome}
					</Button>
				</div>
			) : (
				<form className="auth-form" onSubmit={submit}>
					{!link.account ? (
						<AuthField
							label="Il tuo nome"
							hint="Lo vedono le persone e gli agenti dell'organizzazione."
						>
							<input
								className="field"
								name="nome"
								autoComplete="name"
								required
								maxLength={60}
								data-testid="invite-nome"
								value={nome}
								onChange={e => setNome(e.target.value)}
							/>
						</AuthField>
					) : null}
					{sameAccount && !forPassword ? (
						<p className="auth-text">Sei già dentro come {signedAs?.nome}.</p>
					) : (
						<AuthField
							label={
								forPassword
									? "Password nuova"
									: link.account
										? "La password del tuo account"
										: "Scegli una password"
							}
							hint={link.account && !forPassword ? undefined : "Almeno 12 caratteri."}
						>
							<input
								className="field"
								type="password"
								name="password"
								autoComplete={link.account && !forPassword ? "current-password" : "new-password"}
								required
								minLength={link.account && !forPassword ? undefined : 12}
								maxLength={200}
								data-testid="invite-password"
								value={password}
								onChange={e => setPassword(e.target.value)}
							/>
						</AuthField>
					)}
					{error ? (
						<p className="alert auth-alert" role="alert" data-testid="invite-error">
							{error}
						</p>
					) : null}
					{nameTaken ? (
						<Link
							className="btn secondary auth-submit"
							to="/account"
							data-testid="invite-account"
						>
							Vai ad Account
						</Link>
					) : null}
					{wrongAccount ? (
						<Button variant="secondary" className="auth-submit" onClick={leave}>
							Esci e riprova
						</Button>
					) : null}
					<Button
						type="submit"
						className="auth-submit"
						data-testid="invite-submit"
						disabled={pending}
					>
						{forPassword
							? "Salva la password"
							: sameAccount
								? `Entra in ${link.orgNome}`
								: "Accetta l'invito"}
					</Button>
				</form>
			)}
		</AuthCard>
	);
}
