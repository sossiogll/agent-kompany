import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import Button from "../ui/Button";

interface Props {
	nome: string;
	pending: boolean;
	// Il messaggio del server («Esiste già un agente con questo nome», …).
	error: string;
	onConfirm: (nuovo: string) => void;
	onClose: () => void;
}

/**
 * «Rinomina» chiede il nome nuovo e dice cosa cambia e cosa resta com'era; il
 * server dice di no se il nome non va o se il dipendente sta lavorando.
 */
export default function RenameAgentDialog({ nome, pending, error, onConfirm, onClose }: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const [nuovo, setNuovo] = useState(nome);
	const label = useId();

	useEffect(() => {
		const box = dialog.current;
		if (box && !box.open) box.showModal();
		field.current?.select();
		return () => box?.close();
	}, []);

	function submit(event: FormEvent) {
		event.preventDefault();
		if (!pending) onConfirm(nuovo.trim());
	}

	return (
		<dialog
			ref={dialog}
			className="dialog"
			data-testid="rinomina-dialog"
			onCancel={event => {
				event.preventDefault();
				if (!pending) onClose();
			}}
		>
			<form className="dialog-body" onSubmit={submit}>
				<h2 className="dialog-title">{`Rinominare ${nome}?`}</h2>
				<p className="text">
					Cambia il nome nei task, nel diario, nei documenti (l'autore), nelle istruzioni degli
					altri dipendenti e nei @ delle richieste.
				</p>
				<p className="text">
					Non cambia il testo dei documenti consegnati né i resoconti. Mentre lavora non si può
					rinominare: si aspetta la fine del giro.
				</p>
				<label className="rename-label" htmlFor={label}>
					Nome nuovo
				</label>
				<input
					id={label}
					ref={field}
					className="rename-field"
					data-testid="rinomina-nome"
					autoComplete="off"
					autoCapitalize="off"
					spellCheck={false}
					value={nuovo}
					readOnly={pending}
					onChange={event => setNuovo(event.target.value)}
				/>
				{error ? (
					<p className="alert dialog-alert" data-testid="rinomina-errore" role="alert">
						{error}
					</p>
				) : null}
				<div className="actions">
					<Button type="submit" data-testid="rinomina-conferma" disabled={pending}>
						Rinomina
					</Button>
					<Button variant="secondary" disabled={pending} onClick={onClose}>
						Annulla
					</Button>
				</div>
			</form>
		</dialog>
	);
}
