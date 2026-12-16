import {
	BoxGeometry,
	CanvasTexture,
	CapsuleGeometry,
	CircleGeometry,
	CylinderGeometry,
	IcosahedronGeometry,
	MeshBasicMaterial,
	MeshLambertMaterial,
	PlaneGeometry,
	RepeatWrapping,
	RingGeometry,
	SphereGeometry,
	SRGBColorSpace,
	type BufferGeometry,
	type Color,
	type Material,
	type Texture
} from "three";

import { mix, type Palette } from "./palette";

/**
 * Geometrie, materiali e tele condivisi da tutta la scena: dieci personaggi e
 * dieci scrivanie usano gli stessi pochi oggetti, e all'uscita si liberano
 * tutti da qui.
 */
export interface Kit {
	palette: Palette;
	box: BoxGeometry;
	cylinder: CylinderGeometry;
	plane: PlaneGeometry;
	torso: CapsuleGeometry;
	limb: CapsuleGeometry;
	arm: CapsuleGeometry;
	head: SphereGeometry;
	eye: SphereGeometry;
	tuft: SphereGeometry;
	foliage: IcosahedronGeometry;
	shadow: CircleGeometry;
	ring: RingGeometry;
	// Materiali a tinta unita, uno per colore.
	solid(color: Color): MeshLambertMaterial;
	// Il corpo, la testa e gli arti di un personaggio del colore `index`.
	avatar(index: number): {
		body: MeshLambertMaterial;
		head: MeshLambertMaterial;
		limbs: MeshLambertMaterial;
		tuft: MeshLambertMaterial;
	};
	foliageMaterial: MeshLambertMaterial[];
	glass: MeshLambertMaterial;
	contactShadow: MeshBasicMaterial;
	hoverRing: MeshBasicMaterial;
	// Il monitor acceso: righe di codice che scorrono sul verde acqua.
	screenOn: MeshBasicMaterial;
	screenWait: MeshBasicMaterial;
	screenOff: MeshLambertMaterial;
	// Il pavimento a piastrelle: uno solo, anche quando si allunga.
	floor: MeshLambertMaterial;
	// Un oggetto in più da liberare all'uscita, restituito così com'è.
	track<T extends Material | BufferGeometry | Texture>(item: T): T;
	dispose(): void;
}

/** Una tela 2D: `draw` la riempie, la scena la usa come texture. */
export function canvasTexture(
	width: number,
	height: number,
	draw: (ctx: CanvasRenderingContext2D) => void
) {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d");
	if (ctx) draw(ctx);
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = SRGBColorSpace;
	texture.anisotropy = 4;
	return texture;
}

export function createKit(palette: Palette): Kit {
	const owned = new Set<Material | BufferGeometry | Texture>();
	const track = <T extends Material | BufferGeometry | Texture>(item: T): T => {
		owned.add(item);
		return item;
	};
	const css = palette.css;

	const solids = new Map<string, MeshLambertMaterial>();
	const solid = (color: Color) => {
		const key = color.getHexString();
		let material = solids.get(key);
		if (!material) {
			material = track(new MeshLambertMaterial({ color }));
			solids.set(key, material);
		}
		return material;
	};

	const avatars = new Map<number, ReturnType<Kit["avatar"]>>();
	const avatar = (index: number) => {
		let set = avatars.get(index);
		if (!set) {
			const base = palette.avatars[index % palette.avatars.length];
			set = {
				body: solid(base),
				// La testa è il colore dell'avatar schiarito verso il bianco della superficie.
				head: solid(mix(base, palette.surf, 0.72)),
				limbs: solid(mix(base, palette.txt, 0.25)),
				tuft: solid(mix(base, palette.txt, 0.45))
			};
			avatars.set(index, set);
		}
		return set;
	};

	// L'ombra morbida sotto i personaggi: un tondo sfumato, niente ombre vere.
	const shadowTexture = track(
		canvasTexture(128, 128, ctx => {
			const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
			gradient.addColorStop(0, css.txt);
			gradient.addColorStop(1, "transparent");
			ctx.globalAlpha = 0.32;
			ctx.fillStyle = gradient;
			ctx.fillRect(0, 0, 128, 128);
		})
	);

	// Il pavimento: piastrelle chiare con la fuga sottile del bordo delle schede.
	const floorTexture = track(
		canvasTexture(256, 256, ctx => {
			ctx.fillStyle = css.bg;
			ctx.fillRect(0, 0, 256, 256);
			ctx.fillStyle = css.line;
			ctx.fillRect(0, 0, 256, 3);
			ctx.fillRect(0, 0, 3, 256);
		})
	);
	floorTexture.wrapS = RepeatWrapping;
	floorTexture.wrapT = RepeatWrapping;

	const codeTexture = track(
		canvasTexture(128, 128, ctx => {
			ctx.fillStyle = css.pri;
			ctx.fillRect(0, 0, 128, 128);
			ctx.fillStyle = css.sel;
			// Righe di «codice» di lunghezza diversa, rientrate a caso ma sempre uguali.
			const widths = [70, 48, 92, 30, 64, 84, 40, 56, 100, 36, 76, 52];
			widths.forEach((w, i) => {
				const indent = ((i * 37) % 3) * 12;
				ctx.globalAlpha = i % 4 === 0 ? 0.95 : 0.6;
				ctx.fillRect(10 + indent, 6 + i * 10, Math.min(w, 108 - indent), 4);
			});
		})
	);
	codeTexture.wrapT = RepeatWrapping;

	const kit: Kit = {
		palette,
		box: track(new BoxGeometry(1, 1, 1)),
		cylinder: track(new CylinderGeometry(0.5, 0.5, 1, 20)),
		plane: track(new PlaneGeometry(1, 1)),
		torso: track(new CapsuleGeometry(0.25, 0.28, 6, 14)),
		limb: track(new CapsuleGeometry(0.085, 0.26, 4, 8)),
		arm: track(new CapsuleGeometry(0.065, 0.24, 4, 8)),
		head: track(new SphereGeometry(0.23, 20, 14)),
		eye: track(new SphereGeometry(0.032, 8, 6)),
		tuft: track(new SphereGeometry(0.235, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.42)),
		foliage: track(new IcosahedronGeometry(0.5, 0)),
		shadow: track(new CircleGeometry(0.5, 24)),
		ring: track(new RingGeometry(0.36, 0.46, 32)),
		solid,
		avatar,
		foliageMaterial: [
			track(new MeshLambertMaterial({ color: palette.live, flatShading: true })),
			track(new MeshLambertMaterial({ color: palette.ok, flatShading: true })),
			track(
				new MeshLambertMaterial({
					color: mix(palette.ok, palette.pri, 0.5),
					flatShading: true
				})
			)
		],
		glass: track(
			new MeshLambertMaterial({
				color: palette.sel,
				transparent: true,
				opacity: 0.38,
				depthWrite: false
			})
		),
		contactShadow: track(
			new MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false })
		),
		hoverRing: track(
			new MeshBasicMaterial({
				color: palette.pri,
				transparent: true,
				opacity: 0.85,
				depthWrite: false
			})
		),
		screenOn: track(new MeshBasicMaterial({ map: codeTexture })),
		screenWait: track(new MeshBasicMaterial({ color: palette.warnbg })),
		screenOff: track(new MeshLambertMaterial({ color: mix(palette.txt, palette.mut, 0.25) })),
		floor: track(new MeshLambertMaterial({ map: floorTexture })),
		track,
		dispose() {
			for (const item of owned) item.dispose();
			owned.clear();
			solids.clear();
			avatars.clear();
		}
	};
	return kit;
}
