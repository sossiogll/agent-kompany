import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { api, signedIn } from "../api";
import AuthCard, { AuthField } from "../components/AuthCard";
import Button from "../ui/Button";
import Loading from "../ui/Loading";
import type { StatoAccesso } from "./LoginPage";

/**
 * «Crea il proprietario»: si apre dal link che il server stampa all'avvio,
 * con il codice nella query. Vale finché non esiste un utente.
 */
export default function SetupPage() {
	const [params] = useSearchParams();
	const codice = params.get("codice") ?? "";
	const navigate = useNavigate();
	const [stato, setStato] = useState<StatoAccesso | null>(null);
	const [offline, setOffline] = useState(false);
	const [nome, setNome] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	useEffect(() => {
		api<StatoAccesso>("GET", "/api/accesso/stato").then(setStato, () => setOffline(true));
	}, []);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await api("POST", "/api/accesso/proprietario", { codice, nome, email, password });
			await signedIn();
			navigate("/", { replace: true });
		} catch (failure) {
			// Il codice cambia a ogni avvio senza utenti: vale solo l'ultimo link.
			setError(
				(failure as { status?: number }).status === 403
					? "Questo codice non vale: apri il link stampato all'ultimo avvio del server."
					: (failure as Error).message
			);
			setPending(false);
		}
	}

	if (offline)
		return (
			<AuthCard title="Crea il proprietario" testId="setup-page">
				<p className="alert auth-alert">La bacheca non risponde: il programma è acceso?</p>
			</AuthCard>
		);
	if (!stato)
		return (
			<AuthCard title="Crea il proprietario" testId="setup-page">
				<Loading />
			</AuthCard>
		);
	if (stato.proprietario)
		return (
			<AuthCard title="Il proprietario c'è già" testId="setup-page">
				<p className="auth-text" data-testid="setup-done">
					Questo link serviva solo al primo avvio. Entra con la tua email e la tua password.
				</p>
				<Link className="btn auth-submit" to="/entra">
					Accedi
				</Link>
			</AuthCard>
		);
	if (!codice)
		return (
			<AuthCard title="Crea il proprietario" testId="setup-page">
				<p className="auth-text" data-testid="setup-no-code">
					Apri il link stampato nel terminale all'avvio del server: contiene il codice per
					creare il proprietario.
				</p>
			</AuthCard>
		);

	return (
		<AuthCard title="Crea il proprietario" testId="setup-page">
			<p className="auth-text">
				Il proprietario gestisce il server: crea le organizzazioni e invita le persone. Le
				organizzazioni che ci sono già diventano sue.
			</p>
			<form className="auth-form" onSubmit={submit}>
				<AuthField label="Nome">
					<input
						className="field"
						name="nome"
						autoComplete="name"
						required
						maxLength={60}
						data-testid="setup-nome"
						value={nome}
						onChange={e => setNome(e.target.value)}
					/>
				</AuthField>
				<AuthField label="Email">
					<input
						className="field"
						type="email"
						name="email"
						autoComplete="username"
						required
						maxLength={254}
						data-testid="setup-email"
						value={email}
						onChange={e => setEmail(e.target.value)}
					/>
				</AuthField>
				<AuthField label="Password" hint="Almeno 12 caratteri.">
					<input
						className="field"
						type="password"
						name="password"
						autoComplete="new-password"
						required
						minLength={12}
						maxLength={200}
						data-testid="setup-password"
						value={password}
						onChange={e => setPassword(e.target.value)}
					/>
				</AuthField>
				{error ? (
					<p className="alert auth-alert" role="alert" data-testid="setup-error">
						{error}
					</p>
				) : null}
				<Button type="submit" className="auth-submit" data-testid="setup-submit" disabled={pending}>
					Crea il proprietario
				</Button>
			</form>
		</AuthCard>
	);
}
