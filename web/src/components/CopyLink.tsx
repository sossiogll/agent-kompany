import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import Button from "../ui/Button";

/**
 * Un link da passare a mano (invito, password nuova) o un comando da lanciare
 * nel Terminale: il campo da leggere e «Copia». Dove gli appunti non si
 * possono usare, il testo resta selezionato.
 */
export default function CopyLink({
	path = "",
	text,
	testId,
	label
}: {
	// `/invito/<token>`: l'indirizzo intero lo dà la pagina.
	path?: string;
	// Al posto del link: un testo da copiare così com'è.
	text?: string;
	testId: string;
	label: string;
}) {
	const field = useRef<HTMLInputElement>(null);
	const [copied, setCopied] = useState(false);
	const url = text ?? `${window.location.origin}${path}`;

	// «Copiato» solo se la copia è riuscita davvero; altrimenti il link resta
	// selezionato, da copiare a mano.
	async function copy() {
		field.current?.select();
		let done = false;
		try {
			await navigator.clipboard.writeText(url);
			done = true;
		} catch {
			try {
				done = document.execCommand?.("copy") === true;
			} catch {
				done = false;
			}
		}
		if (!done) {
			field.current?.focus();
			field.current?.select();
		}
		setCopied(done);
	}

	return (
		<div className="copy-link">
			<input
				ref={field}
				className="field copy-link-field"
				readOnly
				aria-label={label}
				data-testid={testId}
				value={url}
				onFocus={event => event.target.select()}
			/>
			<Button
				variant="secondary"
				icon={copied ? Check : Copy}
				data-testid={`${testId.replace(/-link$/, "")}-copy`}
				onClick={copy}
			>
				{copied ? "Copiato" : "Copia"}
			</Button>
		</div>
	);
}
