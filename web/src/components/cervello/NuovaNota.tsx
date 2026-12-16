import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useNavigate } from "react-router";

import { api, notaPage, noteUrl, type Nota } from "../../api";
import Button from "../../ui/Button";
import NotaEditor, { NOTA_VUOTA } from "./NotaEditor";

/**
 * «Nuova nota»: il modulo in una finestra. La nota di una persona nasce
 * confermata, con la persona come fonte; salvata, si apre la sua pagina.
 */
export default function NuovaNota({
	orgId,
	argomenti,
	argomentoAperto
}: {
	orgId: string;
	argomenti: string[];
	// L'argomento scelto nell'elenco: quello di partenza.
	argomentoAperto: string;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const navigate = useNavigate();
	// Ogni apertura riparte da un modulo vuoto.
	const [turn, setTurn] = useState(0);

	function open() {
		setTurn(n => n + 1);
		dialog.current?.showModal();
	}

	return (
		<>
			<Button icon={Plus} data-testid="cervello-nuova" onClick={open}>
				Nuova nota
			</Button>
			<dialog
				ref={dialog}
				className="dialog cv-dialog"
				data-testid="cervello-nuova-box"
				aria-labelledby="cv-nuova-titolo"
			>
				<div className="dialog-body">
					<h2 className="dialog-title" id="cv-nuova-titolo">
						Nuova nota
					</h2>
					<p className="hint cv-dialog-hint">
						Una nota scritta da te nasce confermata: i dipendenti la leggono come
						certa.
					</p>
					<NotaEditor
						key={turn}
						iniziale={{ ...NOTA_VUOTA, argomento: argomentoAperto }}
						argomenti={argomenti}
						saveLabel="Salva"
						testId="cervello-nuova-form"
						onCancel={() => dialog.current?.close()}
						onSave={async campi => {
							const nota = await api<Nota>("POST", noteUrl(orgId), campi);
							dialog.current?.close();
							navigate(notaPage(orgId, nota.id));
						}}
					/>
				</div>
			</dialog>
		</>
	);
}
