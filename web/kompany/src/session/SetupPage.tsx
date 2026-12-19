import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";

import Button from "@shared/ui/Button";

import { ROUTES } from "../routes";
import AccessCard from "../shell/AccessCard";
import FailureAlert from "../ui/FailureAlert";
import Field from "../ui/Field";
import QueryView from "../ui/QueryView";
import { useAccount, useCreateOwner, useSetupState, useSignIn } from "./session";

const EMPTY = { code: "", name: "", email: "", password: "" };

/** The form that creates the owner and signs them in. */
function OwnerForm() {
	const createOwner = useCreateOwner();
	const signIn = useSignIn();
	const [values, setValues] = useState(EMPTY);
	const set = (field: keyof typeof EMPTY) => (value: string) => setValues(now => ({ ...now, [field]: value }));

	async function submit(event: FormEvent) {
		event.preventDefault();
		try {
			await createOwner.mutateAsync(values);
			await signIn.mutateAsync(values);
		} catch {
			// The form shows the failure of the step that did not go through.
		}
	}

	return (
		<>
			<p className="auth-text">
				Il proprietario gestisce il server: crea le organizzazioni e ne approva gli statuti.
			</p>
			<form className="auth-form" onSubmit={submit}>
				<Field
					label="Codice di avvio"
					hint="Lo stampa il server all'avvio, finché non c'è un proprietario."
					name="code"
					autoComplete="off"
					spellCheck={false}
					required
					value={values.code}
					onChange={set("code")}
				/>
				<Field label="Nome" name="name" autoComplete="name" required value={values.name} onChange={set("name")} />
				<Field
					label="Email"
					type="email"
					name="email"
					autoComplete="username"
					required
					value={values.email}
					onChange={set("email")}
				/>
				<Field
					label="Password"
					hint="Almeno 12 caratteri."
					type="password"
					name="password"
					autoComplete="new-password"
					required
					value={values.password}
					onChange={set("password")}
				/>
				<FailureAlert failure={createOwner.error ?? signIn.error} />
				<Button
					type="submit"
					className="auth-submit"
					disabled={createOwner.isPending || signIn.isPending}
				>
					Crea il proprietario
				</Button>
			</form>
		</>
	);
}

export default function SetupPage() {
	const account = useAccount();
	const setup = useSetupState();

	if (account.data) return <Navigate to={ROUTES.home} replace />;
	return (
		<AccessCard title="Crea il proprietario">
			<QueryView query={setup}>
				{({ owner_exists }) =>
					owner_exists ? (
						<>
							<p className="auth-text">Il proprietario c'è già: entra con la tua email e la tua password.</p>
							<Link className="btn auth-submit" to={ROUTES.signIn}>
								Accedi
							</Link>
						</>
					) : (
						<OwnerForm />
					)
				}
			</QueryView>
		</AccessCard>
	);
}
