import type { HTMLAttributes } from "react";

import { phaseLabel, type Fase } from "../api";
import Chip, { type ChipTone } from "../ui/Chip";

const PHASE_TONES: Record<Fase, ChipTone> = {
	backlog: "neutral",
	"da-fare": "neutral",
	// Verde come «In lavorazione» nella bozza dell'agente; Fatto verde acqua
	// come il pallino della sua colonna.
	"in-lavorazione": "ok",
	"da-confermare": "warn",
	fatto: "sel"
};

interface Props extends HTMLAttributes<HTMLSpanElement> {
	fase: Fase;
	// Con un errore il chip è rosso, qualunque sia la fase.
	error?: boolean;
	// Un giro aspetta il suo turno: «In coda», grigio.
	queued?: boolean;
}

/**
 * La fase di un task come chip: grigio, verde, arancio, verde acqua; rosso se
 * c'è un errore, «In coda» se un suo giro aspetta il turno.
 */
export default function PhaseChip({ fase, error, queued, ...rest }: Props) {
	if (queued && !error)
		return (
			<Chip tone="neutral" {...rest}>
				In coda
			</Chip>
		);
	return (
		<Chip tone={error ? "err" : PHASE_TONES[fase]} {...rest}>
			{phaseLabel(fase)}
		</Chip>
	);
}
