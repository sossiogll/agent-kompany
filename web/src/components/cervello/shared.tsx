import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { StatoNota } from "../../api";
import { cx } from "../../ui/cx";

export const OFFLINE = "La bacheca non risponde: il programma è acceso?";

export const statusOf = (failure: unknown) => (failure as { status?: number }).status;
export const messageOf = (failure: unknown) =>
	(failure as Error).message || "Qualcosa non ha funzionato";

/**
 * Senza accenti né maiuscole, con gli spazi ridotti e gli apostrofi e le
 * virgolette tipografici resi dritti: come il server confronta titoli e
 * argomenti («Città» e «citta», «dell’articolo» e «dell'articolo» sono lo stesso).
 */
export const chiave = (text: string) =>
	text
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.replace(/[‘’ʼ`´]/g, "'")
		.replace(/[“”«»]/g, '"')
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();

// Quanti colori hanno gli argomenti (cervello.css, da --cv-0 a --cv-7).
const COLORI = 8;

/**
 * Il colore di ogni argomento, come classe `cv-c0` … `cv-c7`: nell'ordine
 * degli argomenti (i primi otto tutti diversi), uguale nell'elenco, nella
 * coda e nella mappa. Un argomento che l'elenco non ha (una nota scartata)
 * prende un colore dal suo nome.
 */
export function useColori(argomenti: string[]): (argomento: string) => string {
	return useMemo(() => {
		const indice = new Map(argomenti.map((nome, i) => [chiave(nome), i]));
		return (argomento: string) => {
			const k = chiave(argomento);
			let n = indice.get(k);
			if (n === undefined) {
				n = 0;
				for (const c of k) n = (n * 31 + c.charCodeAt(0)) >>> 0;
			}
			return `cv-c${n % COLORI}`;
		};
	}, [argomenti]);
}

/**
 * Il pallino di una nota: pieno se confermata, vuoto se da rivedere (o
 * scartata), del colore del suo argomento. Solo decorazione: lo stato si
 * scrive anche a parole.
 */
export function PuntoNota({ stato, colore }: { stato: StatoNota; colore: string }) {
	return (
		<span
			className={cx("cv-dot", colore, stato !== "confermata" && "cv-dot-vuoto")}
			aria-hidden="true"
		/>
	);
}

/**
 * Una ricarica che aspetta `ms`: più richieste ravvicinate (le note di un giro
 * arrivano a raffica, una per evento, e i tasti della ricerca) ne fanno una.
 */
export function useRicarica(load: () => unknown, ms = 300) {
	const timer = useRef(0);
	const latest = useRef(load);
	useEffect(() => {
		latest.current = load;
	});
	useEffect(() => () => window.clearTimeout(timer.current), []);
	return useCallback(() => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => latest.current(), ms);
	}, [ms]);
}

// Sotto i 720 px la mappa lascia il posto all'elenco.
const NARROW = "(max-width: 719px)";

export function useNarrow(): boolean {
	return useSyncExternalStore(
		listener => {
			const query = window.matchMedia(NARROW);
			query.addEventListener("change", listener);
			return () => query.removeEventListener("change", listener);
		},
		() => window.matchMedia(NARROW).matches
	);
}
