/*
 * Nomi e fumetti sopra il canvas: elementi HTML che React riempie di testo e
 * che qui si spostano soltanto, con transform dal CSSOM. Due nomi che si
 * coprono (in sala riunioni sono tutti vicini) si impilano: quello più lontano
 * sale sopra l'altro, scivolando, senza saltare. Se la pila non ci sta nel
 * canvas, i nomi si aprono in orizzontale.
 */

export interface LabelSpot {
	label: HTMLElement;
	// Il punto sopra la testa, in pixel del canvas.
	x: number;
	y: number;
	// La profondità proiettata: più piccola, più vicino.
	depth: number;
}

interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

const GAP = 3;
const EDGE = 4;

export class LabelLayer {
	// Di quanto è salito ogni nome per non coprirne un altro, in pixel.
	private readonly lift = new WeakMap<HTMLElement, number>();

	/**
	 * `width` è la larghezza del canvas: un nome vicino al bordo ci resta
	 * dentro intero. `instant`: con meno movimento i nomi vanno subito al loro posto.
	 */
	place(spots: LabelSpot[], width: number, instant: boolean) {
		const placed: Rect[] = [];
		// I più vicini restano dove sono, gli altri si spostano.
		spots.sort((a, b) => a.depth - b.depth);
		// Prima si misurano tutti, poi si spostano: letture e scritture alternate
		// costringerebbero il browser a ricalcolare gli stili a ogni nome.
		const sizes = spots.map(spot => [spot.label.offsetWidth, spot.label.offsetHeight]);
		spots.forEach((spot, i) => {
			const { label } = spot;
			const [w, height] = sizes[i];
			// Mai sopra il bordo alto del canvas: un nome che esce è un nome perso.
			const floor = height;
			const overlaps = (left: number, bottom: number) =>
				placed.find(
					other =>
						left < other.right &&
						left + w > other.left &&
						bottom - height < other.bottom &&
						bottom > other.top
				);
			let x = Math.min(
				Math.max(spot.x, w / 2 + EDGE),
				Math.max(w / 2 + EDGE, width - w / 2 - EDGE)
			);
			let bottom = Math.max(spot.y, floor);
			for (let tries = 0; tries < spots.length; tries++) {
				const hit = overlaps(x - w / 2, bottom);
				if (!hit) break;
				bottom = hit.top - GAP;
			}
			if (bottom < floor) {
				// L'impilata esce dal canvas: i nomi si aprono in orizzontale, a
				// fianco di quelli già messi, al posto libero più vicino a dove
				// starebbe il nome. Se non c'è posto, resta sopra gli altri
				// ma dentro il canvas.
				bottom = Math.max(spot.y, floor);
				const fits = (cx: number) =>
					cx - w / 2 >= EDGE && cx + w / 2 <= width - EDGE && !overlaps(cx - w / 2, bottom);
				const free = placed
					.flatMap(other => [other.right + GAP + w / 2, other.left - GAP - w / 2])
					.filter(fits)
					.sort((p, q) => Math.abs(p - x) - Math.abs(q - x))[0];
				if (free !== undefined) x = free;
				else bottom = floor;
			}
			placed.push({
				left: x - w / 2,
				right: x + w / 2,
				top: bottom - height,
				bottom
			});

			const wanted = spot.y - bottom;
			const before = this.lift.get(label) ?? wanted;
			const lift = instant ? wanted : before + (wanted - before) * 0.18;
			this.lift.set(label, lift);
			label.style.transform = `translate3d(${x.toFixed(1)}px, ${(spot.y - lift).toFixed(1)}px, 0)`;
			label.style.zIndex = String(Math.round((1 - spot.depth) * 100000));
		});
	}
}
