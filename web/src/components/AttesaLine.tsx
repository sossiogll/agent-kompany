import { Clock, Hand, Link as LinkIcon, type LucideIcon } from "lucide-react";

import { pendingAttese, type AttesaVista, type Task, type TipoAttesa } from "../api";
import { cx } from "../ui/cx";

/** L'icona di ogni tipo: l'orologio, l'anello di catena, la mano. */
export const ATTESA_ICON: Record<TipoAttesa, LucideIcon> = {
	data: Clock,
	task: LinkIcon,
	condizione: Hand
};

const DAY = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat("it-IT", {
	day: "numeric",
	month: "short",
	year: "numeric"
});
// Oltre sei mesi da oggi il giorno porta anche l'anno.
const FAR = 183 * 86_400_000;

/** «15 gen» da «2027-01-15»; con l'anno se è lontano o se lo si chiede. */
export function giorno(data: string | undefined, withYear = false): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(data ?? "");
	if (!match) return data ?? "";
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	const far = Math.abs(date.getTime() - Date.now()) > FAR;
	return (withYear || far ? DAY_YEAR : DAY).format(date);
}

/** Il testo breve di un'attesa: «dal 15 gen», «dopo «…»», «task eliminato», la condizione. */
export function attesaShort(attesa: AttesaVista): string {
	if (attesa.tipo === "data") return `dal ${giorno(attesa.data)}`;
	if (attesa.tipo === "task")
		return attesa.eliminato ? "task eliminato" : `dopo «${attesa.titolo ?? "un altro task"}»`;
	return attesa.testo ?? "";
}

const RANK: Record<TipoAttesa, number> = { condizione: 0, task: 1, data: 2 };

/** Le attese dalla più vincolante: prima le condizioni, poi i task, poi la data più lontana. */
export function byBinding(attese: AttesaVista[]): AttesaVista[] {
	return [...attese].sort(
		(a, b) =>
			RANK[a.tipo] - RANK[b.tipo] ||
			(a.tipo === "data" ? (b.data ?? "").localeCompare(a.data ?? "") : 0)
	);
}

/** La domanda prima di spostare in Da fare un task che aspetta ancora. */
export function moveQuestion(task: Pick<Task, "attese">): string {
	const list = byBinding(pendingAttese(task)).map(attesaShort).join("; ");
	return `Questo task aspetta ancora: ${list}. Avviarlo lo stesso?`;
}

/**
 * Una riga per l'attesa più vincolante fra quelle che mancano, con «+N» se ce
 * ne sono altre: sulla scheda della bacheca e nell'Elenco. Il testo lungo si
 * accorcia con i puntini; tutte le attese nel `title`.
 */
export default function AttesaLine({
	attese,
	testId = "card-attesa",
	className
}: {
	attese: AttesaVista[];
	testId?: string;
	className?: string;
}) {
	if (attese.length === 0) return null;
	const [first] = byBinding(attese);
	const Icon = ATTESA_ICON[first.tipo];
	const more = attese.length - 1;
	return (
		<p
			className={cx("attesa-line", className)}
			data-testid={testId}
			title={byBinding(attese).map(attesaShort).join(" · ")}
		>
			<Icon size={13} aria-hidden="true" />
			<span className="sr-only">In attesa: </span>
			<span className="attesa-line-text">{attesaShort(first)}</span>
			{more > 0 ? <span className="attesa-line-more">+{more}</span> : null}
		</p>
	);
}
