import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { api, safeNext, signedIn, type Utente } from "../api";
import AuthCard, { AuthField } from "../components/AuthCard";
import Button from "../ui/Button";

export interface StatoAccesso {
	// Esiste almeno un utente: il proprietario è stato creato.
	proprietario: boolean;
	utente: Utente | null;
}

/**
 * «Accedi»: email e password. Dopo l'accesso si torna alla pagina di prima
 * (`?dopo=`). Chi ha già una sessione ci passa senza fermarsi.
 */
export default function LoginPage() {
	const [params] = useSearchParams();
	const next = safeNext(params.get("dopo"));
	const navigate = useNavigate();
	const [stato, setStato] = useState<StatoAccesso | null>(null);
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	useEffect(() => {
		let gone = false;
		api<StatoAccesso>("GET", "/api/accesso/stato").then(
			async found => {
				if (gone) return;
				if (found.utente) {
					await signedIn();
					navigate(next, { replace: true });
				} else setStato(found);
			},
			() => {}
		);
		return () => {
			gone = true;
		};
	}, [navigate, next]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await api("POST", "/api/accesso/entra", { email, password });
			await signedIn();
			navigate(next, { replace: true });
		} catch (failure) {
			setError((failure as Error).message);
			setPending(false);
		}
	}

	return (
		<AuthCard title="Accedi" testId="login-page">
			{stato && !stato.proprietario ? (
				<p className="alert warn auth-alert" data-testid="login-hint">
					Il server non ha ancora un proprietario: crealo dal link stampato nel terminale
					all'avvio.
				</p>
			) : null}
			<form className="auth-form" onSubmit={submit}>
				<AuthField label="Email">
					<input
						className="field"
						type="email"
						name="email"
						autoComplete="username"
						required
						maxLength={254}
						data-testid="login-email"
						value={email}
						onChange={e => setEmail(e.target.value)}
					/>
				</AuthField>
				<AuthField label="Password">
					<input
						className="field"
						type="password"
						name="password"
						autoComplete="current-password"
						required
						maxLength={200}
						data-testid="login-password"
						value={password}
						onChange={e => setPassword(e.target.value)}
					/>
				</AuthField>
				{error ? (
					<p className="alert auth-alert" role="alert" data-testid="login-error">
						{error}
					</p>
				) : null}
				<Button type="submit" className="auth-submit" data-testid="login-submit" disabled={pending}>
					Accedi
				</Button>
			</form>
			<p className="auth-note">
				Password dimenticata? Il proprietario del server può darti un link per sceglierne una
				nuova.
			</p>
		</AuthCard>
	);
}
