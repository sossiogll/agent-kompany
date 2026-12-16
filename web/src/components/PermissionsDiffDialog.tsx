import { useEffect, useRef } from "react";

import type { Permissions } from "../api";
import Button from "../ui/Button";

const LISTS: [keyof Permissions, string][] = [
	["read", "Cartelle da leggere"],
	["domains", "Siti ammessi"],
	["credentials", "Credenziali"]
];

interface Props {
	aggiunti: Permissions;
	tolti: Permissions;
	// Una riga prima delle liste: «Nuova organizzazione…», un nome che cambia.
	intro?: string;
	pending: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

const isEmpty = (side: Permissions) => LISTS.every(([key]) => side[key].length === 0);

/** Una metà del riepilogo: le voci con qualcosa dentro, ognuna con i suoi valori. */
function Side({ title, side, testId }: { title: string; side: Permissions; testId: string }) {
	return (
		<section className="diff-side" data-testid={testId}>
			<h3 className="diff-title">{title}</h3>
			{isEmpty(side) ? <p className="hint">Nessuno</p> : null}
			{LISTS.filter(([key]) => side[key].length > 0).map(([key, label]) => (
				<div key={key} className="diff-group">
					<p className="label">{label}</p>
					<ul className="diff-list">
						{side[key].map(item => (
							<li key={item} className="mono">
								{item}
							</li>
						))}
					</ul>
				</div>
			))}
		</section>
	);
}

/**
 * «Cosa cambia»: i permessi aggiunti e tolti, prima di salvarli. Solo
 * «Conferma» salva; Annulla ed Esc tornano al modulo così com'è.
 */
export default function PermissionsDiffDialog({
	aggiunti,
	tolti,
	intro,
	pending,
	onConfirm,
	onCancel
}: Props) {
	const dialog = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		const box = dialog.current;
		if (box && !box.open) box.showModal();
		return () => box?.close();
	}, []);

	return (
		<dialog
			ref={dialog}
			className="dialog"
			data-testid="permissions-diff"
			onCancel={event => {
				event.preventDefault();
				if (!pending) onCancel();
			}}
		>
			<div className="dialog-body">
				<h2 className="dialog-title">Cosa cambia</h2>
				{intro ? <p className="text">{intro}</p> : null}
				<div className="diff">
					<Side title="Aggiunti" side={aggiunti} testId="diff-added" />
					<Side title="Tolti" side={tolti} testId="diff-removed" />
				</div>
				<div className="actions">
					<Button disabled={pending} onClick={onConfirm}>
						Conferma
					</Button>
					<Button variant="secondary" disabled={pending} onClick={onCancel}>
						Annulla
					</Button>
				</div>
			</div>
		</dialog>
	);
}
