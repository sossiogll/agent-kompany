import { useEffect, useRef, useState } from "react";
import { Check, Copy, Film } from "lucide-react";

import {
	canaleLabel,
	documentoFileUrl,
	formatoUscitaLabel,
	romeDay,
	type Canale,
	type Grafica,
	type Uscita
} from "../../api";
import Button from "../../ui/Button";
import { cx } from "../../ui/cx";

// Le immagini che il browser mostra e i video che il suo player riproduce.
export const IMAGES = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];
export const VIDEOS = ["mp4", "mov", "webm"];

export const isImage = (formato: string | undefined) => IMAGES.includes(formato ?? "");
export const isVideo = (formato: string | undefined) => VIDEOS.includes(formato ?? "");

export const messageOf = (failure: unknown) =>
	(failure as Error).message || "Qualcosa non ha funzionato";

// Le sigle dei canali nel quadratino colorato, come nelle bozze.
const SIGLE: Record<Canale, string> = {
	linkedin: "in",
	facebook: "f",
	instagram: "ig",
	youtube: "▶",
	tiktok: "tt",
	altro: "•"
};

/** Il quadratino del canale; il nome lo legge solo lo schermo (accanto c'è già il testo). */
export function CanaleIcon({ canale, size }: { canale: Canale; size?: "lg" }) {
	return (
		<span className="pub-net-box">
			<span
				className={cx("pub-net", `pub-net-${canale}`, size === "lg" && "pub-net-lg")}
				aria-hidden="true"
			>
				{SIGLE[canale] ?? "•"}
			</span>
			<span className="sr-only">{canaleLabel(canale)}</span>
		</span>
	);
}

// I giorni sono di Roma, come «2026-11-25»: si leggono a mezzogiorno UTC, così
// il fuso del Mac non sposta il giorno.
const fromDay = (day: string) => new Date(`${day}T12:00:00Z`);

const SHORT = new Intl.DateTimeFormat("it-IT", {
	weekday: "short",
	day: "numeric",
	month: "short",
	timeZone: "UTC"
});
const SHORT_YEAR = new Intl.DateTimeFormat("it-IT", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC"
});
const LONG = new Intl.DateTimeFormat("it-IT", {
	weekday: "long",
	day: "numeric",
	month: "short",
	timeZone: "UTC"
});

/** «mer 25 nov · 10:30», «17 nov 2025» se è di un altro anno, «Senza data». */
export function quandoBreve(uscita: Pick<Uscita, "data" | "ora">, now = Date.now()): string {
	if (!uscita.data) return "Senza data";
	const sameYear = uscita.data.slice(0, 4) === romeDay(now).slice(0, 4);
	const day = (sameYear ? SHORT : SHORT_YEAR).format(fromDay(uscita.data));
	return uscita.ora ? `${day} · ${uscita.ora}` : day;
}

/** «mercoledì 25 nov · 10:30», o «Senza data». */
export function quandoLungo(uscita: Pick<Uscita, "data" | "ora">): string {
	if (!uscita.data) return "Senza data";
	const day = LONG.format(fromDay(uscita.data));
	return uscita.ora ? `${day} · ${uscita.ora}` : day;
}

/** «Pagina QRevely», «Pagina QRevely · Carosello · 7 slide»: l'account e, se non è un post, il formato. */
export function rigaTitolo(uscita: Pick<Uscita, "account" | "formato" | "grafiche">): string {
	if (uscita.formato === "post") return uscita.account;
	const formato = formatoUscitaLabel(uscita.formato);
	const slide =
		uscita.formato === "carosello" && uscita.grafiche.length > 1
			? ` · ${uscita.grafiche.length} slide`
			: "";
	return `${uscita.account} · ${formato}${slide}`;
}

/** «LinkedIn · Pagina QRevely»: il titolo della scheda. */
export const titoloUscita = (uscita: Pick<Uscita, "canale" | "account">) =>
	`${canaleLabel(uscita.canale)} · ${uscita.account}`;

/** La miniatura: la prima grafica con un'immagine, un video o il segnaposto a righe. */
export function Miniatura({
	orgId,
	grafiche,
	className
}: {
	orgId: string;
	grafiche: Grafica[];
	className?: string;
}) {
	const prima = grafiche.find(g => g.documento)?.documento;
	if (prima && isImage(prima.formato))
		return (
			<img
				className={cx("pub-thumb", className)}
				src={documentoFileUrl(orgId, prima.id)}
				alt=""
				loading="lazy"
				data-testid="pub-thumb"
			/>
		);
	// Un video non si carica in un elenco: basta l'icona.
	if (prima)
		return (
			<span className={cx("pub-thumb pub-thumb-file", className)} data-testid="pub-thumb">
				{isVideo(prima.formato) ? <Film size={16} aria-hidden="true" /> : prima.formato}
			</span>
		);
	return (
		<span className={cx("pub-thumb pub-thumb-vuota", className)} data-testid="pub-thumb-vuota" />
	);
}

/**
 * Copia negli appunti; dove `navigator.clipboard` manca (una pagina non
 * sicura) prova con un campo nascosto. Vero se è riuscita.
 */
export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const area = document.createElement("textarea");
		area.value = text;
		area.setAttribute("readonly", "");
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		let done = false;
		try {
			done = document.execCommand?.("copy") === true;
		} catch {
			done = false;
		}
		area.remove();
		return done;
	}
}

/**
 * Un pulsante «Copia …»: per due secondi dice «Copiato» (anche a voce, per chi
 * legge con lo schermo), o «Non copiato» se gli appunti non si possono usare.
 */
export function CopyButton({
	text,
	label,
	testId,
	variant = "secondary"
}: {
	text: string;
	label: string;
	testId: string;
	variant?: "primary" | "secondary";
}) {
	const [esito, setEsito] = useState<"" | "ok" | "no">("");
	const timer = useRef(0);
	useEffect(() => () => window.clearTimeout(timer.current), []);

	async function copy() {
		const done = await copyText(text);
		setEsito(done ? "ok" : "no");
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setEsito(""), 2000);
	}

	return (
		<>
			<Button
				variant={variant}
				icon={esito === "ok" ? Check : Copy}
				data-testid={testId}
				data-copiato={esito === "ok" ? "" : undefined}
				onClick={copy}
			>
				{esito === "ok" ? "Copiato" : esito === "no" ? "Non copiato" : label}
			</Button>
			<span className="sr-only" role="status">
				{esito === "ok" ? "Copiato" : esito === "no" ? "Copia non riuscita: selezionalo a mano" : ""}
			</span>
		</>
	);
}

/** Il primo indirizzo `https://…` di un testo, senza il punto della frase; vuoto se non ce n'è. */
export const primoLink = (text: string) =>
	(/https:\/\/[^\s<>"«»]+/.exec(text)?.[0] ?? "").replace(/[.,;:!?)\]]+$/, "");
