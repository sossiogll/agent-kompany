import type { HTMLAttributes } from "react";

import { cx } from "./cx";

/**
 * - `neutral`: grigio, per le informazioni («Nessun agente», la fase);
 * - `sel`: sul fondo verde acqua chiaro della bozza;
 * - `warn`: arancio, solo per ciò che aspetta Alessandro;
 * - `ok`: verde, consegnato;
 * - `err`: rosso, un errore.
 */
export type ChipTone = "neutral" | "sel" | "warn" | "ok" | "err";

interface Props extends HTMLAttributes<HTMLSpanElement> {
	tone?: ChipTone;
}

/** Un'etichetta piccola e tonda. */
export default function Chip({ tone = "neutral", className, ...rest }: Props) {
	return <span className={cx("chip", `chip-${tone}`, className)} {...rest} />;
}
