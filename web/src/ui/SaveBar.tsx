import type { ReactNode } from "react";

import Button from "./Button";

interface Props {
	// A sinistra: «2 modifiche non salvate», o niente.
	message?: ReactNode;
	// «Annulla»: senza, il pulsante non c'è.
	onReset?: () => void;
	resetDisabled?: boolean;
	// Il pulsante pieno, che manda il modulo («Rivedi e salva»).
	submitLabel: string;
	submitDisabled?: boolean;
	submitTestId?: string;
}

/**
 * La barra in fondo a un modulo, ferma in basso mentre si scorre. Va messa
 * dentro il `<form>`: il pulsante pieno lo manda, come Invio.
 */
export default function SaveBar({
	message,
	onReset,
	resetDisabled,
	submitLabel,
	submitDisabled,
	submitTestId
}: Props) {
	return (
		<div className="save-bar" data-testid="save-bar">
			<span className="save-count" data-testid="save-count" aria-live="polite">
				{message}
			</span>
			{onReset ? (
				<Button
					variant="secondary"
					data-testid="save-reset"
					disabled={resetDisabled}
					onClick={onReset}
				>
					Annulla
				</Button>
			) : null}
			<Button type="submit" data-testid={submitTestId} disabled={submitDisabled}>
				{submitLabel}
			</Button>
		</div>
	);
}
