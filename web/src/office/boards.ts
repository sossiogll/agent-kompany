import { formatDateTime, ultimoPunto, valoreLabel, type Azienda } from "../api";
import type { Palette } from "./palette";

/*
 * La lavagna e lo schermo della sala riunioni: testo semplice disegnato su una
 * tela 2D (mai HTML), ridisegnato quando cambiano i dati.
 */

export interface BoardData {
	missione: string;
	// I titoli degli obiettivi attivi, con la scadenza già a parole se c'è.
	obiettivi: string[];
	// L'ultimo punto della situazione: l'obiettivo, «31 / 50» (vuoto se non misurato) e quando.
	punto: { titolo: string; valore: string; quando: string } | null;
	pausa: boolean;
}

const SCADENZA = new Intl.DateTimeFormat("it-IT", {
	day: "numeric",
	month: "short",
	timeZone: "UTC"
});
// «2026-12-31» → «31 dic», senza passare dal fuso del browser (come la Dashboard).
const scadenzaLabel = (giorno: string) => {
	const [y, m, d] = giorno.split("-").map(Number);
	return SCADENZA.format(Date.UTC(y, m - 1, d, 12));
};

/** Quello che lavagna e schermo mostrano dell'azienda: il punto più recente fra gli obiettivi. */
export function boardData(azienda: Azienda): BoardData {
	const latest = ultimoPunto(azienda);
	return {
		missione: azienda.missione,
		obiettivi: azienda.obiettivi
			.filter(o => o.stato === "attivo")
			.map(o =>
				o.scadenza ? `${o.titolo} · entro il ${scadenzaLabel(o.scadenza)}` : o.titolo
			),
		punto: latest
			? {
					titolo: latest.obiettivo.titolo,
					valore:
						latest.punto.valore === null
							? ""
							: valoreLabel(latest.punto.valore, latest.obiettivo.traguardo),
					quando: formatDateTime(Date.parse(latest.punto.at))
				}
			: null,
		pausa: azienda.pausa
	};
}

const FONT = '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

/**
 * Il markdown della missione come righe di testo: niente enfasi, link o
 * elenchi, e niente titoli se c'è anche altro (la lavagna ha già il suo).
 */
function plainLines(markdown: string): string[] {
	const lines = markdown
		.split("\n")
		.map(line => ({
			heading: /^\s{0,3}#{1,6}\s/.test(line),
			text: line
				.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
				.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
				.replace(/[*_`~]+/g, "")
				.replace(/\|/g, " ")
				.trim()
		}))
		.filter(line => line.text && !/^[-=:\s]+$/.test(line.text));
	const body = lines.filter(line => !line.heading);
	return (body.length ? body : lines).map(line => line.text);
}

/** Le parole di `text` in righe larghe al più `width`; l'ultima con «…» se ne restano. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
	const lines: string[] = [];
	let current = "";
	const words = text.split(/\s+/).filter(Boolean);
	for (let i = 0; i < words.length; i++) {
		const next = current ? `${current} ${words[i]}` : words[i];
		if (ctx.measureText(next).width <= width || !current) {
			current = next;
			continue;
		}
		lines.push(current);
		current = words[i];
		if (lines.length === max) {
			current = "";
			break;
		}
	}
	if (current) lines.push(current);
	const shown = lines.slice(0, max);
	const cut = words.join(" ").length > shown.join(" ").length;
	// L'ultima riga di un testo tagliato, o una parola sola più larga della riga.
	return shown.map((line, i) => {
		if (!(cut && i === shown.length - 1) && ctx.measureText(line).width <= width) return line;
		let short = line;
		while (short && ctx.measureText(`${short}…`).width > width) short = short.slice(0, -1);
		return `${short.trimEnd()}…`;
	});
}

/** La lavagna: la missione (le prime righe) e gli obiettivi attivi. */
export function drawWhiteboard(ctx: CanvasRenderingContext2D, data: BoardData, palette: Palette) {
	const { width, height } = ctx.canvas;
	const css = palette.css;
	ctx.clearRect(0, 0, width, height);
	ctx.fillStyle = css.surf;
	ctx.fillRect(0, 0, width, height);
	// Lettere grandi: la lavagna si legge anche dalla vista di partenza.
	const pad = 54;
	const inner = width - pad * 2;
	let y = 84;

	ctx.fillStyle = css.priStrong;
	ctx.font = `700 58px ${FONT}`;
	ctx.fillText("Missione", pad, y);
	// Un tratto di pennarello sotto il titolo.
	ctx.fillStyle = css.pri;
	ctx.fillRect(pad, y + 16, 150, 8);
	y += 82;

	const mission = plainLines(data.missione).join(" ");
	ctx.font = `500 44px ${FONT}`;
	ctx.fillStyle = mission ? css.txt : css.mut;
	for (const line of mission
		? wrap(ctx, mission, inner, 3)
		: ["Da scrivere nella pagina Azienda."]) {
		ctx.fillText(line, pad, y);
		y += 56;
	}

	y += 42;
	ctx.fillStyle = css.priStrong;
	ctx.font = `700 50px ${FONT}`;
	ctx.fillText("Obiettivi", pad, y);
	y += 64;
	ctx.font = `500 42px ${FONT}`;
	if (data.obiettivi.length === 0) {
		ctx.fillStyle = css.mut;
		ctx.fillText("Nessun obiettivo attivo.", pad, y);
		return;
	}
	const step = 58;
	const room = Math.max(1, Math.floor((height - y) / step) + 1);
	const shown = data.obiettivi.length > room ? data.obiettivi.slice(0, room - 1) : data.obiettivi;
	for (const goal of shown) {
		ctx.strokeStyle = css.pri;
		ctx.lineWidth = 6;
		ctx.beginPath();
		ctx.arc(pad + 14, y - 14, 13, 0, Math.PI * 2);
		ctx.stroke();
		ctx.fillStyle = css.txt;
		ctx.fillText(wrap(ctx, goal, inner - 50, 1)[0] ?? "", pad + 50, y);
		y += step;
	}
	const rest = data.obiettivi.length - shown.length;
	if (rest > 0) {
		ctx.fillStyle = css.mut;
		ctx.fillText(rest === 1 ? "e un altro" : `e altri ${rest}`, pad + 50, y);
	}
}

/** Lo schermo della sala riunioni: l'ultimo punto della situazione, con una striscia se l'azienda è in pausa. */
export function drawScreen(ctx: CanvasRenderingContext2D, data: BoardData, palette: Palette) {
	const { width, height } = ctx.canvas;
	const css = palette.css;
	ctx.clearRect(0, 0, width, height);
	ctx.fillStyle = css.txt;
	ctx.fillRect(0, 0, width, height);
	const pad = 60;

	ctx.fillStyle = css.pri;
	ctx.font = `700 30px ${FONT}`;
	ctx.fillText("ULTIMO PUNTO", pad, 92);

	if (data.punto) {
		ctx.fillStyle = css.surf;
		ctx.font = `700 60px ${FONT}`;
		let y = 170;
		for (const line of wrap(ctx, data.punto.titolo, width - pad * 2, 2)) {
			ctx.fillText(line, pad, y);
			y += 74;
		}
		if (data.punto.valore) {
			ctx.fillStyle = css.pri;
			ctx.font = `700 76px ${FONT}`;
			ctx.fillText(data.punto.valore, pad, y + 20);
			y += 90;
		}
		ctx.fillStyle = css.lineStrong;
		ctx.font = `500 30px ${FONT}`;
		ctx.fillText(data.punto.quando, pad, y + 14);
	} else {
		ctx.fillStyle = css.lineStrong;
		ctx.font = `600 52px ${FONT}`;
		ctx.fillText("Nessun punto", pad, 190);
		ctx.font = `500 30px ${FONT}`;
		ctx.fillText("Si fanno dalla pagina Azienda.", pad, 248);
	}

	if (data.pausa) {
		ctx.fillStyle = css.warn;
		ctx.fillRect(0, height - 84, width, 84);
		ctx.fillStyle = css.surf;
		ctx.font = `700 36px ${FONT}`;
		ctx.fillText("Azienda in pausa · riunione di tutti", pad, height - 30);
	}
}
