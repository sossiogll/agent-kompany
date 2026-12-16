import { useState, type FormEvent } from "react";
import { errorLines, type Permissions } from "../api";
import Card from "../ui/Card";
import SaveBar from "../ui/SaveBar";
import Section from "../ui/Section";
import { Globe } from "lucide-react";

import PathList from "../ui/PathList";
import PermissionsDiffDialog from "./PermissionsDiffDialog";


export interface OrgValue extends Permissions {
	name: string;
}

/** Il riepilogo da mostrare prima di salvare; con `errors` non si mostra. */
export interface Review {
	aggiunti: Permissions;
	tolti: Permissions;
	errors?: string[];
	intro?: string;
}

interface Props {
	initial: OrgValue;
	// In modifica: l'identificativo, che non cambia più. Senza, è una nuova
	// organizzazione: la barra dice «Crea organizzazione» e non conta le modifiche.
	orgId?: string;
	// Che cosa cambierebbe: non salva nulla.
	review: (value: OrgValue) => Promise<Review>;
	// Solo dopo «Conferma».
	save: (value: OrgValue) => Promise<void>;
}

// Un sito come lo salva il server: in minuscolo, senza http:// né la barra in
// fondo. Così la barra conta proprio quello che cambierà.
const domainOf = (row: string) =>
	row
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/\/$/, "");
const clean = (rows: string[]) => [...new Set(rows.map(domainOf).filter(Boolean))];

// Le voci aggiunte più quelle tolte: un percorso cambiato conta due.
function changesIn(before: string[], after: string[]) {
	const was = new Set(clean(before));
	const now = new Set(clean(after));
	let count = 0;
	for (const item of now) if (!was.has(item)) count++;
	for (const item of was) if (!now.has(item)) count++;
	return count;
}

const unsavedLabel = (count: number) =>
	count === 0
		? "Nessuna modifica"
		: count === 1
			? "1 modifica non salvata"
			: `${count} modifiche non salvate`;

/**
 * Il modulo dell'organizzazione (bozza dettagli-A.html, §3): nome e siti
 * ammessi (per tutti gli agenti, uno per riga), in sezioni. Cartelle e credenziali non sono più qui: si danno a ogni
 * agente, nei permessi del suo modulo. La barra in fondo conta le
 * modifiche; «Rivedi e salva» (o Invio) chiede il riepilogo «Cosa cambia» e
 * solo «Conferma» salva, proprio i valori riepilogati. Gli errori del server
 * compaiono sopra il modulo, una riga per errore.
 */
export default function PermissionsForm({ initial, orgId, review, save }: Props) {
	const [name, setName] = useState(initial.name);
	const [domains, setDomains] = useState(initial.domains);
	const [errors, setErrors] = useState<string[]>([]);
	const [pending, setPending] = useState(false);
	// Il riepilogo aperto e i valori che «Conferma» salverà.
	const [open, setOpen] = useState<{ review: Review; value: OrgValue } | null>(null);

	const value = (): OrgValue => ({
		name: name.trim(),
		read: [],
		domains: clean(domains),
		credentials: []
	});

	const editing = orgId !== undefined;
	const changes =
		(name.trim() !== initial.name.trim() ? 1 : 0) + changesIn(initial.domains, domains);

	function reset() {
		setName(initial.name);
		setDomains(initial.domains);
		setErrors([]);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setErrors([]);
		const current = value();
		try {
			const result = await review(current);
			if (result.errors?.length) setErrors(result.errors);
			else setOpen({ review: result, value: current });
		} catch (failure) {
			setErrors(errorLines(failure));
		}
		setPending(false);
	}

	async function confirm() {
		if (!open || pending) return;
		setPending(true);
		try {
			await save(open.value);
			setOpen(null);
		} catch (failure) {
			setOpen(null);
			setErrors(errorLines(failure));
		}
		setPending(false);
	}

	return (
		<>
			{errors.length > 0 ? (
				<div className="alert form-alert" data-testid="form-errors" role="alert">
					{errors.map((line, index) => (
						<p key={index} className="error-line">
							{line}
						</p>
					))}
				</div>
			) : null}
			<form className="sections-form" data-testid="org-form" onSubmit={submit}>
				<Card className="sections">
					<Section
						title="Nome"
						hint={
							editing
								? `Identificativo: ${orgId} (non cambia)`
								: "L'identificativo si ricava dal nome e non cambia più."
						}
					>
						<input
							className="field"
							data-testid="org-name-field"
							aria-label="Nome"
							value={name}
							onChange={event => setName(event.target.value)}
						/>
					</Section>
					<Section
						title="Siti ammessi"
						hint="Domini che tutti gli agenti possono raggiungere dalla shell, uno per riga. Per tutti i sottodomini scrivi *.esempio.it."
					>
						<PathList
							rows={domains}
							onChange={setDomains}
							icon={Globe}
							label="Sito ammesso"
							addLabel="+ Aggiungi sito"
							placeholder="esempio.it"
							testId="list-domains"
							addTestId="list-domains-add"
						/>
					</Section>
					<p className="hint" data-testid="org-accessi-hint">
						Valgono per tutti gli agenti. Siti locali e siti web in più, cartelle e
						credenziali di un solo agente si danno nei permessi del suo modulo.
					</p>
				</Card>
				{editing ? (
					<SaveBar
						message={unsavedLabel(changes)}
						onReset={reset}
						resetDisabled={pending || changes === 0}
						submitLabel="Rivedi e salva"
						submitDisabled={pending || changes === 0}
						submitTestId="org-save"
					/>
				) : (
					<SaveBar
						submitLabel="Crea organizzazione"
						submitDisabled={pending}
						submitTestId="org-save"
					/>
				)}
			</form>
			{open ? (
				<PermissionsDiffDialog
					aggiunti={open.review.aggiunti}
					tolti={open.review.tolti}
					intro={open.review.intro}
					pending={pending}
					onConfirm={confirm}
					onCancel={() => setOpen(null)}
				/>
			) : null}
		</>
	);
}
