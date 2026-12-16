import { Color } from "three";

/**
 * I colori dell'ufficio, letti dai token dello stile A (tokens.css) e dalle
 * classi degli avatar (ui.css) quando la scena nasce: un colore cambiato lì
 * cambia anche qui, e nessun colore della scena sta fuori dalla tavolozza.
 */
export interface Palette {
	bg: Color;
	surf: Color;
	soft: Color;
	line: Color;
	lineStrong: Color;
	txt: Color;
	mut: Color;
	mutStrong: Color;
	pri: Color;
	priStrong: Color;
	sel: Color;
	live: Color;
	ok: Color;
	warn: Color;
	warnbg: Color;
	// I sette colori degli avatar, nell'ordine di avatarColor().
	avatars: Color[];
	// Gli stessi, come stringhe CSS, per i disegni sulle tele 2D.
	css: Record<
		| "bg"
		| "surf"
		| "line"
		| "lineStrong"
		| "txt"
		| "mut"
		| "pri"
		| "priStrong"
		| "sel"
		| "warn"
		| "warnbg",
		string
	>;
}

const AVATARS = 7;

// Un token mancante (un foglio non ancora caricato) non deve rompere la scena:
// il grigio della bozza al suo posto.
const FALLBACK = "#94a3b8";

function token(style: CSSStyleDeclaration, name: string): string {
	return style.getPropertyValue(name).trim() || FALLBACK;
}

/** Il colore `--avatar` di `.avatar-cN`, letto da un elemento di prova fuori vista. */
function avatarColors(): string[] {
	const probe = document.createElement("span");
	probe.setAttribute("aria-hidden", "true");
	document.body.append(probe);
	const colors: string[] = [];
	for (let i = 0; i < AVATARS; i++) {
		probe.className = `avatar avatar-c${i}`;
		colors.push(getComputedStyle(probe).getPropertyValue("--avatar").trim() || FALLBACK);
	}
	probe.remove();
	return colors;
}

export function readPalette(): Palette {
	const style = getComputedStyle(document.documentElement);
	const css = {
		bg: token(style, "--bg"),
		surf: token(style, "--surf"),
		line: token(style, "--line"),
		lineStrong: token(style, "--line-strong"),
		txt: token(style, "--txt"),
		mut: token(style, "--mut"),
		pri: token(style, "--pri"),
		priStrong: token(style, "--pri-strong"),
		sel: token(style, "--sel"),
		warn: token(style, "--warn"),
		warnbg: token(style, "--warnbg")
	};
	return {
		bg: new Color(css.bg),
		surf: new Color(css.surf),
		soft: new Color(token(style, "--soft")),
		line: new Color(css.line),
		lineStrong: new Color(css.lineStrong),
		txt: new Color(css.txt),
		mut: new Color(css.mut),
		mutStrong: new Color(token(style, "--mut-strong")),
		pri: new Color(css.pri),
		priStrong: new Color(css.priStrong),
		sel: new Color(css.sel),
		live: new Color(token(style, "--live")),
		ok: new Color(token(style, "--ok")),
		warn: new Color(css.warn),
		warnbg: new Color(css.warnbg),
		avatars: avatarColors().map(c => new Color(c)),
		css
	};
}

/** `a` spostato verso `b` di `t` (0…1): le sfumature restano dentro la tavolozza. */
export const mix = (a: Color, b: Color, t: number) => a.clone().lerp(b, t);
