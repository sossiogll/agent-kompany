import type { ReactNode } from "react";

/**
 * Le pagine senza sessione (Accedi, Crea il proprietario, l'invito): un
 * riquadro al centro con il marchio della bacheca e il titolo.
 */
export default function AuthCard({
	title,
	testId,
	children
}: {
	title: string;
	testId: string;
	children: ReactNode;
}) {
	return (
		<main className="auth" data-testid={testId}>
			<section className="box auth-box" aria-labelledby="auth-title">
				<p className="auth-brand">
					<img src="/icone/192.png" alt="" width={28} height={28} />
					Bacheca agenti
				</p>
				<h1 className="auth-title" id="auth-title">
					{title}
				</h1>
				{children}
			</section>
		</main>
	);
}

/** Un campo con l'etichetta sopra e, se serve, una riga di spiegazione sotto. */
export function AuthField({
	label,
	hint,
	children
}: {
	label: string;
	hint?: string;
	children: ReactNode;
}) {
	return (
		<label className="auth-field">
			<span className="auth-label">{label}</span>
			{children}
			{hint ? <span className="auth-hint">{hint}</span> : null}
		</label>
	);
}
