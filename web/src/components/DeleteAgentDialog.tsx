import { useEffect, useRef } from "react";

import Button from "../ui/Button";

interface Props {
	nome: string;
	// Il modulo ha modifiche non salvate: eliminando l'agente si perdono.
	unsaved: boolean;
	pending: boolean;
	onConfirm: () => void;
	onClose: () => void;
}

/** «Elimina agente» chiede conferma; il server dice di no se l'agente ha lavoro. */
export default function DeleteAgentDialog({ nome, unsaved, pending, onConfirm, onClose }: Props) {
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
			data-testid="delete-dialog"
			onCancel={event => {
				event.preventDefault();
				if (!pending) onClose();
			}}
		>
			<div className="dialog-body">
				<h2 className="dialog-title">{`Eliminare ${nome}?`}</h2>
				<p className="text">
					I task passati tengono il suo nome. Non si può eliminare un agente con task in
					corso o in coda.
				</p>
				{unsaved ? (
					<p className="alert warn dialog-alert" data-testid="delete-unsaved">
						Nel modulo ci sono modifiche non salvate: eliminando l'agente si perdono.
					</p>
				) : null}
				<div className="actions">
					<Button variant="danger" disabled={pending} onClick={onConfirm}>
						Elimina
					</Button>
					<Button variant="secondary" disabled={pending} onClick={onClose}>
						Annulla
					</Button>
				</div>
			</div>
		</dialog>
	);
}
