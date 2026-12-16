import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { LogOut } from "lucide-react";

import { api, logout, renamed, useMe, type Utente } from "../api";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Loading from "../ui/Loading";
import Section from "../ui/Section";

/** Un modulo piccolo con il suo esito: «Salvato.» o l'errore del server. */
function useSubmit() {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [done, setDone] = useState(false);
	async function run(fn: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setError("");
		setDone(false);
		try {
			await fn();
			setDone(true);
		} catch (failure) {
			setError((failure as Error).message);
		}
		setPending(false);
	}
	return { pending, error, done, run };
}

function NameForm({ utente }: { utente: Utente }) {
	const [nome, setNome] = useState(utente.nome);
	const { pending, error, done, run } = useSubmit();

	function submit(event: FormEvent) {
		event.preventDefault();
		run(async () => {
			const saved = await api<{ utente: Utente }>("PUT", "/api/me/nome", { nome });
			renamed(saved.utente);
			setNome(saved.utente.nome);
		});
	}

	return (
		<form className="account-form" onSubmit={submit}>
			<input
				className="field"
				name="nome"
				autoComplete="name"
				required
				maxLength={60}
				aria-label="Nome"
				data-testid="account-nome"
				value={nome}
				onChange={e => setNome(e.target.value)}
			/>
			{error ? (
				<p className="alert form-alert" role="alert">
					{error}
				</p>
			) : null}
			{done ? (
				<p className="alert ok form-alert" data-testid="account-saved">
					Salvato.
				</p>
			) : null}
			<div className="actions">
				<Button
					type="submit"
					data-testid="account-nome-save"
					disabled={pending || nome.trim() === utente.nome}
				>
					Salva il nome
				</Button>
			</div>
		</form>
	);
}

function PasswordForm() {
	const [attuale, setAttuale] = useState("");
	const [nuova, setNuova] = useState("");
	const { pending, error, done, run } = useSubmit();

	function submit(event: FormEvent) {
		event.preventDefault();
		run(async () => {
			await api("PUT", "/api/me/password", { attuale, nuova });
			setAttuale("");
			setNuova("");
		});
	}

	return (
		<form className="account-form" onSubmit={submit}>
			<label className="account-field">
				<span className="label">Password attuale</span>
				<input
					className="field"
					type="password"
					autoComplete="current-password"
					required
					maxLength={200}
					data-testid="password-attuale"
					value={attuale}
					onChange={e => setAttuale(e.target.value)}
				/>
			</label>
			<label className="account-field">
				<span className="label">Password nuova, almeno 12 caratteri</span>
				<input
					className="field"
					type="password"
					autoComplete="new-password"
					required
					minLength={12}
					maxLength={200}
					data-testid="password-nuova"
					value={nuova}
					onChange={e => setNuova(e.target.value)}
				/>
			</label>
			{error ? (
				<p className="alert form-alert" role="alert">
					{error}
				</p>
			) : null}
			{done ? (
				<p className="alert ok form-alert" data-testid="password-saved">
					Password cambiata. Le altre sessioni sono chiuse.
				</p>
			) : null}
			<div className="actions">
				<Button type="submit" data-testid="password-save" disabled={pending}>
					Cambia la password
				</Button>
			</div>
		</form>
	);
}

/** Account: nome, email, password, «Esci da tutti i dispositivi». */
export default function AccountPage() {
	const me = useMe();
	const navigate = useNavigate();
	const [error, setError] = useState("");

	if (!me) return <Loading />;

	return (
		<section className="page settings-page account-page" data-testid="account-page">
			<header className="page-head">
				<h1 className="page-title">Account</h1>
			</header>
			<Card as="section" className="sections">
				<Section title="Nome" hint="Lo vedono le persone e gli agenti delle tue organizzazioni.">
					<NameForm utente={me.utente} />
				</Section>
				<Section title="Email" hint="Serve per entrare. Non si cambia da qui.">
					<p className="account-email" data-testid="account-email">
						{me.utente.email}
					</p>
				</Section>
				<Section title="Password" hint="Cambiandola, le sessioni sugli altri dispositivi si chiudono.">
					<PasswordForm />
				</Section>
				<Section
					title="Sessioni"
					hint="Chiude la sessione qui e su tutti gli altri dispositivi: poi si rientra con la password."
				>
					<div className="actions">
						<Button
							variant="secondary"
							icon={LogOut}
							data-testid="account-esci-ovunque"
							onClick={async () => {
								setError("");
								try {
									await api("POST", "/api/me/esci-ovunque");
									await logout();
									navigate("/entra");
								} catch (failure) {
									setError((failure as Error).message);
								}
							}}
						>
							Esci da tutti i dispositivi
						</Button>
					</div>
					{error ? (
						<p className="alert form-alert" role="alert">
							{error}
						</p>
					) : null}
				</Section>
			</Card>
		</section>
	);
}
