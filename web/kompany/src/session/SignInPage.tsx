import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";

import Button from "@shared/ui/Button";

import { ROUTES } from "../routes";
import AccessCard from "../shell/AccessCard";
import FailureAlert from "../ui/FailureAlert";
import Field from "../ui/Field";
import { useAccount, useSetupState, useSignIn } from "./session";

/** Where the person was going when they were asked to sign in. Kept out of the address, so no link can choose it. */
export interface SignInState {
	from?: string;
}

export default function SignInPage() {
	const account = useAccount();
	const setup = useSetupState();
	const signIn = useSignIn();
	const from = (useLocation().state as SignInState | null)?.from ?? ROUTES.home;
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");

	if (account.data) return <Navigate to={from} replace />;

	function submit(event: FormEvent) {
		event.preventDefault();
		signIn.mutate({ email, password });
	}

	return (
		<AccessCard title="Accedi">
			{setup.data?.owner_exists === false ? (
				<p className="alert warn auth-alert">
					Il server non ha ancora un proprietario. <Link to={ROUTES.setup}>Crealo</Link> con il codice stampato
					all'avvio.
				</p>
			) : null}
			<form className="auth-form" onSubmit={submit}>
				<Field
					label="Email"
					type="email"
					name="email"
					autoComplete="username"
					required
					value={email}
					onChange={setEmail}
				/>
				<Field
					label="Password"
					type="password"
					name="password"
					autoComplete="current-password"
					required
					value={password}
					onChange={setPassword}
				/>
				<FailureAlert failure={signIn.error ?? account.error} />
				<Button type="submit" className="auth-submit" disabled={signIn.isPending}>
					Accedi
				</Button>
			</form>
		</AccessCard>
	);
}
