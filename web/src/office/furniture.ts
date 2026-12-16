import {
	CanvasTexture,
	Group,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	type Color,
	type Material,
	type Object3D
} from "three";

import { canvasTexture, type Kit } from "./kit";
import { BACK, COFFEE, HALF_WIDTH, LIBRARY, meetingChairs, ROOM, TABLE } from "./layout";
import { mix } from "./palette";

/*
 * I mobili dell'ufficio, fatti di scatole e cilindri condivisi (kit.ts) e
 * scalati: pavimento, pareti, sala riunioni, lavagna, angolo del caffè,
 * piante, la libreria del Cervello e le scrivanie degli agenti.
 */

/** Una scatola `w × h × d` con la base a `y`, del colore dato. */
function block(
	kit: Kit,
	material: Material,
	w: number,
	h: number,
	d: number,
	x: number,
	y: number,
	z: number
) {
	const mesh = new Mesh(kit.box, material);
	mesh.scale.set(w, h, d);
	mesh.position.set(x, y + h / 2, z);
	return mesh;
}

function cylinder(
	kit: Kit,
	material: Material,
	r: number,
	h: number,
	x: number,
	y: number,
	z: number
) {
	const mesh = new Mesh(kit.cylinder, material);
	mesh.scale.set(r * 2, h, r * 2);
	mesh.position.set(x, y + h / 2, z);
	return mesh;
}

/** Un piano orizzontale appena sopra il pavimento (tappeti, zone). */
function rug(kit: Kit, material: Material, w: number, d: number, x: number, z: number) {
	const mesh = new Mesh(kit.plane, material);
	mesh.rotation.x = -Math.PI / 2;
	mesh.scale.set(w, d, 1);
	mesh.position.set(x, 0.004, z);
	return mesh;
}

/** Una sedia girata verso `facing`: lo schienale sta dietro chi siede. */
export function createChair(kit: Kit, color: Color) {
	const p = kit.palette;
	const chair = new Group();
	const shell = kit.solid(color);
	const metal = kit.solid(p.lineStrong);
	chair.add(block(kit, shell, 0.46, 0.07, 0.44, 0, 0.4, 0));
	chair.add(block(kit, shell, 0.46, 0.44, 0.07, 0, 0.48, -0.22));
	chair.add(cylinder(kit, metal, 0.035, 0.36, 0, 0.04, 0));
	chair.add(cylinder(kit, metal, 0.22, 0.04, 0, 0, 0));
	return chair;
}

/** Una pianta in vaso: due o tre forme verdi sfaccettate, di altezza `size`. */
export function createPlant(kit: Kit, size = 1, seed = 0) {
	const p = kit.palette;
	const plant = new Group();
	plant.add(cylinder(kit, kit.solid(p.surf), 0.2 * size, 0.36 * size, 0, 0, 0));
	plant.add(cylinder(kit, kit.solid(p.lineStrong), 0.215 * size, 0.05 * size, 0, 0.34 * size, 0));
	const leaves: [number, number, number, number][] = [
		[0, 0.62, 0, 0.42],
		[0.12, 0.92, 0.05, 0.32],
		[-0.1, 1.12, -0.04, 0.24]
	];
	leaves.forEach(([x, y, z, r], i) => {
		const leaf = new Mesh(
			kit.foliage,
			kit.foliageMaterial[(i + seed) % kit.foliageMaterial.length]
		);
		leaf.scale.setScalar(r * 2 * size);
		leaf.position.set(x * size, y * size, z * size);
		leaf.rotation.set(seed + i, seed * 2 + i * 0.7, 0);
		plant.add(leaf);
	});
	return plant;
}

/** Le parti che dipendono da quante file di scrivanie ci sono: pavimento e parete sinistra. */
export function buildShell(kit: Kit, front: number) {
	const p = kit.palette;
	const group = new Group();
	const depth = front - BACK;
	const midZ = (front + BACK) / 2;
	const width = HALF_WIDTH * 2;

	// Il plinto sotto il pavimento: l'ufficio è un plastico.
	// Sotto il pavimento di un centimetro: due facce alla stessa altezza tremolano.
	group.add(
		block(
			kit,
			kit.solid(mix(p.line, p.lineStrong, 0.5)),
			width + 0.5,
			0.45,
			depth + 0.5,
			0,
			-0.46,
			midZ
		)
	);
	// Una piastrella ogni due metri.
	kit.floor.map?.repeat.set(width / 2, depth / 2);
	const floor = new Mesh(kit.plane, kit.floor);
	floor.rotation.x = -Math.PI / 2;
	floor.scale.set(width, depth, 1);
	floor.position.set(0, 0, midZ);
	group.add(floor);

	const wall = kit.solid(p.surf);
	const base = kit.solid(p.line);
	group.add(block(kit, wall, 0.16, 2.4, depth, -HALF_WIDTH - 0.08, 0, midZ));
	group.add(block(kit, base, 0.04, 0.09, depth, -HALF_WIDTH + 0.02, 0, midZ));

	// Finestre sulla parete sinistra, nella parte dello spazio aperto.
	const pane = kit.solid(mix(p.sel, p.pri, 0.12));
	const frame = kit.solid(p.lineStrong);
	for (let z = ROOM.front + 1.6; z < front - 1; z += 2.6) {
		group.add(block(kit, frame, 0.03, 1.32, 1.92, -HALF_WIDTH + 0.01, 0.84, z));
		group.add(block(kit, pane, 0.04, 1.2, 1.8, -HALF_WIDTH + 0.02, 0.9, z));
		group.add(block(kit, frame, 0.05, 1.2, 0.04, -HALF_WIDTH + 0.03, 0.9, z));
	}

	const left = createPlant(kit, 1.15, 1);
	left.position.set(-HALF_WIDTH + 0.5, 0, front - 0.5);
	const right = createPlant(kit, 1.3, 2);
	right.position.set(HALF_WIDTH - 0.5, 0, front - 0.5);
	group.add(left, right);
	return group;
}

/** Una tela per la lavagna o lo schermo, con la texture che la mostra. */
export interface Board {
	ctx: CanvasRenderingContext2D | null;
	texture: CanvasTexture;
}

function board(kit: Kit, width: number, height: number): Board {
	const texture = kit.track(canvasTexture(width, height, () => {}));
	return { ctx: (texture.image as HTMLCanvasElement).getContext("2d"), texture };
}

/** Il vapore che sale dalla macchinetta del caffè, al tempo `t` (secondi). */
export function puffSteam(steam: Mesh[], t: number) {
	steam.forEach((mesh, i) => {
		const phase = (t * 0.45 + i / steam.length) % 1;
		mesh.position.y = 1.6 + phase * 0.7;
		mesh.position.x = COFFEE.machineX + Math.sin((t + i) * 2.1) * 0.05;
		mesh.scale.setScalar(Math.sin(phase * Math.PI) * 0.45);
	});
}

/** Le lancette dell'orologio a muro, da girare con l'ora vera. */
export interface Clock {
	hours: Object3D;
	minutes: Object3D;
}

/** Tutto quello che sta in fondo: parete, sala riunioni, lavagna, orologio, caffè. */
export function buildFixtures(kit: Kit) {
	const p = kit.palette;
	const group = new Group();
	const width = HALF_WIDTH * 2;

	group.add(block(kit, kit.solid(p.surf), width + 0.16, 2.4, 0.16, -0.08, 0, BACK - 0.08));
	group.add(block(kit, kit.solid(p.line), width, 0.09, 0.04, 0, 0, BACK + 0.02));

	// La sala riunioni: tappeto, pareti di vetro basse con la porta, tavolo, sedie.
	const roomW = ROOM.right - ROOM.left;
	const roomD = ROOM.front - ROOM.back;
	group.add(
		rug(
			kit,
			kit.solid(p.sel),
			roomW - 0.3,
			roomD - 0.2,
			(ROOM.left + ROOM.right) / 2,
			(ROOM.back + ROOM.front) / 2
		)
	);
	const rail = kit.solid(p.lineStrong);
	const frontW = ROOM.door[0] - ROOM.left;
	const frontX = (ROOM.left + ROOM.door[0]) / 2;
	group.add(block(kit, kit.glass, frontW, 1.5, 0.04, frontX, 0, ROOM.front));
	group.add(block(kit, rail, frontW, 0.05, 0.07, frontX, 1.5, ROOM.front));
	group.add(block(kit, kit.glass, 0.04, 1.5, roomD, ROOM.right, 0, (ROOM.back + ROOM.front) / 2));
	group.add(block(kit, rail, 0.07, 0.05, roomD, ROOM.right, 1.5, (ROOM.back + ROOM.front) / 2));
	for (const [x, z] of [
		[ROOM.door[0], ROOM.front],
		[ROOM.right, ROOM.front]
	])
		group.add(block(kit, rail, 0.07, 1.55, 0.07, x, 0, z));

	const tableTop = kit.solid(p.surf);
	group.add(block(kit, tableTop, TABLE.width, 0.06, TABLE.depth, TABLE.x, 0.7, TABLE.z));
	group.add(
		block(kit, rail, 0.12, 0.7, TABLE.depth * 0.6, TABLE.x - TABLE.width / 2 + 0.4, 0, TABLE.z)
	);
	group.add(
		block(kit, rail, 0.12, 0.7, TABLE.depth * 0.6, TABLE.x + TABLE.width / 2 - 0.4, 0, TABLE.z)
	);
	// Taccuini e una caraffa sul tavolo.
	group.add(block(kit, kit.solid(p.line), 0.3, 0.02, 0.22, TABLE.x - 0.8, 0.76, TABLE.z + 0.3));
	group.add(block(kit, kit.solid(p.line), 0.3, 0.02, 0.22, TABLE.x + 0.8, 0.76, TABLE.z - 0.3));
	group.add(cylinder(kit, kit.glass, 0.07, 0.24, TABLE.x, 0.76, TABLE.z));
	for (const spot of meetingChairs()) {
		const seat = spot.path[spot.path.length - 1];
		const chair = createChair(kit, p.priStrong);
		chair.position.set(seat.x, 0, seat.z);
		chair.rotation.y = spot.facing;
		group.add(chair);
	}

	// Lo schermo della sala, sulla parete di fondo: l'ultimo punto della situazione.
	const screen = board(kit, 1024, 576);
	group.add(block(kit, kit.solid(p.txt), 2.72, 1.58, 0.08, TABLE.x, 0.78, BACK + 0.04));
	const screenFace = new Mesh(
		kit.plane,
		kit.track(new MeshBasicMaterial({ map: screen.texture }))
	);
	screenFace.scale.set(2.6, 1.46, 1);
	screenFace.position.set(TABLE.x, 1.57, BACK + 0.085);
	group.add(screenFace);

	// La lavagna con la missione e gli obiettivi.
	const whiteboard = board(kit, 1024, 576);
	const boardX = 1.6;
	group.add(block(kit, rail, 3.34, 1.94, 0.06, boardX, 0.5, BACK + 0.03));
	const boardFace = new Mesh(
		kit.plane,
		kit.track(new MeshLambertMaterial({ map: whiteboard.texture }))
	);
	boardFace.scale.set(3.2, 1.8, 1);
	boardFace.position.set(boardX, 1.47, BACK + 0.065);
	group.add(boardFace);
	group.add(block(kit, rail, 2.4, 0.04, 0.12, boardX, 0.5, BACK + 0.1));
	[p.pri, p.warn, p.txt].forEach((color, i) =>
		group.add(
			block(
				kit,
				kit.solid(color),
				0.16,
				0.035,
				0.035,
				boardX - 0.5 + i * 0.32,
				0.54,
				BACK + 0.1
			)
		)
	);

	// L'orologio a muro, fra la sala e la lavagna: segna l'ora vera.
	const clockX = -0.95;
	const clockY = 1.85;
	const face = new Mesh(kit.shadow, kit.solid(p.surf));
	face.scale.setScalar(0.66);
	face.position.set(clockX, clockY, BACK + 0.02);
	const rim = new Mesh(kit.ring, kit.solid(p.txt));
	rim.scale.setScalar(0.74);
	rim.position.set(clockX, clockY, BACK + 0.03);
	group.add(face, rim);
	const hand = (length: number, thick: number) => {
		const pivot = new Group();
		pivot.position.set(clockX, clockY, BACK + 0.04);
		const stick = block(kit, kit.solid(p.txt), thick, length, 0.01, 0, 0, 0);
		pivot.add(stick);
		group.add(pivot);
		return pivot;
	};
	const clock: Clock = { hours: hand(0.17, 0.035), minutes: hand(0.25, 0.022) };

	// L'angolo del caffè: bancone, macchinetta, tazze dei colori degli avatar, pensili.
	const counterW = COFFEE.right - COFFEE.left;
	const counterX = (COFFEE.left + COFFEE.right) / 2;
	group.add(rug(kit, kit.solid(mix(p.sel, p.pri, 0.06)), counterW + 0.2, 2.5, counterX, -5.15));
	group.add(
		block(kit, kit.solid(mix(p.surf, p.line, 0.6)), counterW, 0.88, 0.62, counterX, 0, COFFEE.z)
	);
	group.add(
		block(kit, kit.solid(p.mutStrong), counterW + 0.06, 0.05, 0.68, counterX, 0.88, COFFEE.z)
	);
	group.add(block(kit, kit.solid(p.surf), counterW, 0.6, 0.36, counterX, 1.78, BACK + 0.18));
	group.add(block(kit, kit.solid(p.line), counterW, 0.03, 0.36, counterX, 1.77, BACK + 0.18));
	const machine = kit.solid(p.txt);
	group.add(block(kit, machine, 0.5, 0.62, 0.42, COFFEE.machineX, 0.93, COFFEE.z - 0.05));
	group.add(
		block(
			kit,
			kit.solid(p.lineStrong),
			0.36,
			0.05,
			0.12,
			COFFEE.machineX,
			1.13,
			COFFEE.z + 0.17
		)
	);
	const light = new Mesh(kit.box, kit.track(new MeshBasicMaterial({ color: p.pri })));
	light.scale.set(0.12, 0.05, 0.02);
	light.position.set(COFFEE.machineX, 1.38, COFFEE.z + 0.165);
	group.add(light);
	group.add(cylinder(kit, kit.solid(p.surf), 0.06, 0.09, COFFEE.machineX, 0.93, COFFEE.z + 0.1));
	// Il vapore della macchinetta: tre sbuffi che salgono (li muove la scena).
	const puff = kit.track(
		new MeshLambertMaterial({
			color: p.surf,
			transparent: true,
			opacity: 0.75,
			depthWrite: false
		})
	);
	const steam = [0, 1, 2].map(() => {
		const mesh = new Mesh(kit.head, puff);
		mesh.position.set(COFFEE.machineX, 1.6, COFFEE.z + 0.02);
		mesh.scale.setScalar(0);
		group.add(mesh);
		return mesh;
	});
	p.avatars
		.slice(0, 5)
		.forEach((color, i) =>
			group.add(
				cylinder(
					kit,
					kit.solid(color),
					0.055,
					0.11,
					COFFEE.left + 0.35 + i * 0.3,
					0.93,
					COFFEE.z + 0.05
				)
			)
		);

	const plants: [number, number, number][] = [
		// Fra la libreria e il bancone del caffè.
		[4.62, BACK + 0.4, 0.8],
		[-0.95, BACK + 0.4, 0.9],
		[ROOM.right - 0.4, BACK + 0.4, 0.85]
	];
	plants.forEach(([x, z, size], i) => {
		const plant = createPlant(kit, size, i + 3);
		plant.position.set(x, 0, z);
		group.add(plant);
	});

	return { group, screen, whiteboard, clock, steam };
}

export type DeskMode = "lavoro" | "attesa" | "libera" | "spenta";

/**
 * La scrivania di un agente: piano, fianchi, monitor, tastiera, la sua tazza,
 * la sedia. Il monitor si accende col lavoro, la scrivania si spegne in
 * grigio con la sedia spinta sotto quando l'agente è disattivato.
 */
export class Desk {
	readonly group = new Group();
	private readonly top: Mesh;
	private readonly screens: Mesh[] = [];
	private readonly topOn: Material;
	private readonly topOff: Material;
	private readonly mug: Mesh;
	private readonly chair: Group;
	private readonly kit: Kit;
	private chairTarget = { z: 0.72, turn: 0 };
	private readonly idleTurn: number;

	constructor(kit: Kit, index: number) {
		this.kit = kit;
		const p = kit.palette;
		this.idleTurn = ((index * 7) % 5) * 0.12 - 0.24;
		const panel = kit.solid(p.lineStrong);
		this.topOn = kit.solid(p.surf);
		this.topOff = kit.solid(mix(p.lineStrong, p.line, 0.35));
		this.top = block(kit, this.topOn, 1.5, 0.05, 0.76, 0, 0.68, 0);
		this.group.add(this.top);
		this.group.add(block(kit, panel, 0.05, 0.68, 0.7, -0.7, 0, 0));
		this.group.add(block(kit, panel, 0.05, 0.68, 0.7, 0.7, 0, 0));
		this.group.add(block(kit, panel, 1.36, 0.3, 0.03, 0, 0.36, -0.33));
		// Due monitor un po' girati verso chi siede: da dietro le spalle almeno
		// uno si vede sempre, acceso o spento.
		const dark = kit.solid(p.txt);
		for (const side of [-1, 1]) {
			const monitor = new Group();
			monitor.position.set(side * 0.3, 0, -0.2);
			monitor.rotation.y = -side * 0.22;
			monitor.add(block(kit, dark, 0.2, 0.02, 0.14, 0, 0.73, 0));
			monitor.add(block(kit, dark, 0.04, 0.18, 0.04, 0, 0.74, -0.02));
			monitor.add(block(kit, dark, 0.54, 0.34, 0.035, 0, 0.88, -0.01));
			const screen = new Mesh(kit.plane, kit.screenOff);
			screen.scale.set(0.49, 0.29, 1);
			screen.position.set(0, 1.05, 0.009);
			monitor.add(screen);
			this.screens.push(screen);
			this.group.add(monitor);
		}
		this.group.add(block(kit, kit.solid(p.lineStrong), 0.46, 0.02, 0.14, 0, 0.73, 0.1));
		this.mug = cylinder(kit, kit.solid(p.surf), 0.05, 0.1, 0.58, 0.73, 0.16);
		this.group.add(this.mug);
		if (index % 3 === 1) {
			const plant = createPlant(kit, 0.32, index);
			plant.position.set(-0.6, 0.73, 0.18);
			this.group.add(plant);
		}
		this.chair = createChair(kit, p.mutStrong);
		this.chair.rotation.y = Math.PI;
		this.chair.position.z = 0.72;
		this.group.add(this.chair);
	}

	/** La tazza del colore dell'avatar di chi siede qui. */
	setOwner(colorIndex: number) {
		this.mug.material = this.kit.avatar(colorIndex).body;
	}

	setMode(mode: DeskMode, seated: boolean) {
		this.top.material = mode === "spenta" ? this.topOff : this.topOn;
		const screen =
			mode === "lavoro"
				? this.kit.screenOn
				: mode === "attesa"
					? this.kit.screenWait
					: this.kit.screenOff;
		for (const face of this.screens) face.material = screen;
		this.mug.visible = mode !== "spenta";
		// Sedia sotto il tavolo se nessuno la usa più, un po' girata se chi siede è in giro.
		this.chairTarget =
			mode === "spenta"
				? { z: 0.36, turn: 0 }
				: seated
					? { z: 0.72, turn: 0 }
					: { z: 0.82, turn: this.idleTurn };
	}

	/** La sedia scivola verso il suo posto; `instant` con meno movimento. */
	update(dt: number, instant: boolean) {
		const k = instant ? 1 : 1 - Math.exp(-dt * 4);
		this.chair.position.z += (this.chairTarget.z - this.chair.position.z) * k;
		const turn = Math.PI + this.chairTarget.turn;
		this.chair.rotation.y += (turn - this.chair.rotation.y) * k;
	}
}

/** Un libro della libreria: il colore del suo argomento, e se la nota è da rivedere. */
export interface LibraryBook {
	// L'indice del colore (avatarColor del nome dell'argomento).
	colore: number;
	daRivedere: boolean;
}

const SHELVES = 4;
const SHELF_STEP = 0.44;
const BOOK_PITCH = 0.052;
const SIDE = 0.04;
const PER_SHELF = Math.floor((LIBRARY.width - SIDE * 2 - 0.02) / BOOK_PITCH);
export const LIBRARY_CAPACITY = PER_SHELF * SHELVES;

/**
 * Quali libri stanno sugli scaffali: tutti se ci stanno, se no per ogni
 * argomento una parte proporzionale (almeno uno), le note da rivedere per
 * prime così restano in vista.
 */
export function shelveBooks(books: LibraryBook[], capacity = LIBRARY_CAPACITY): LibraryBook[] {
	if (books.length <= capacity) return books;
	const groups = new Map<number, LibraryBook[]>();
	for (const book of books) {
		const group = groups.get(book.colore) ?? [];
		group.push(book);
		groups.set(book.colore, group);
	}
	const out: LibraryBook[] = [];
	for (const group of groups.values()) {
		group.sort((a, b) => Number(b.daRivedere) - Number(a.daRivedere));
		const share = Math.max(1, Math.floor((group.length * capacity) / books.length));
		out.push(...group.slice(0, share));
	}
	return out.slice(0, capacity);
}

/**
 * La libreria del Cervello: fianchi, schienale e quattro ripiani, un libro
 * per nota del colore del suo argomento. Quelli da rivedere sporgono un poco
 * e sono un po' inclinati, come appena rimessi a posto.
 */
export class Library {
	readonly group = new Group();
	// Quello che il clic e il passaggio del mouse colpiscono.
	readonly pickables: Mesh[] = [];
	private readonly books: Mesh[] = [];
	private readonly kit: Kit;

	constructor(kit: Kit) {
		this.kit = kit;
		const p = kit.palette;
		const wood = kit.solid(mix(p.lineStrong, p.mutStrong, 0.35));
		const back = kit.solid(mix(p.surf, p.line, 0.5));
		const { width, depth, height } = LIBRARY;
		const parts = [
			block(kit, back, width, height, 0.02, 0, 0, -depth / 2 + 0.01),
			block(kit, wood, SIDE, height, depth, -width / 2 + SIDE / 2, 0, 0),
			block(kit, wood, SIDE, height, depth, width / 2 - SIDE / 2, 0, 0),
			block(kit, wood, width, 0.04, depth, 0, height - 0.04, 0)
		];
		for (let i = 0; i < SHELVES; i++)
			parts.push(block(kit, wood, width - SIDE * 2, 0.03, depth - 0.02, 0, 0.06 + i * SHELF_STEP, 0));
		for (const part of parts) {
			this.group.add(part);
			this.pickables.push(part);
		}
		for (let i = 0; i < LIBRARY_CAPACITY; i++) {
			const book = new Mesh(kit.box, wood);
			book.visible = false;
			this.group.add(book);
			this.books.push(book);
			this.pickables.push(book);
		}
		this.group.position.set(LIBRARY.x, 0, LIBRARY.z);
	}

	/**
	 * Un libro per nota, in ordine, divisi in parti uguali fra i ripiani dal
	 * basso (con poche note nessun ripiano resta vuoto), da sinistra a destra.
	 */
	setBooks(list: LibraryBook[]) {
		const shelved = shelveBooks(list);
		const perShelf = Math.max(1, Math.ceil(shelved.length / SHELVES));
		this.books.forEach((book, i) => {
			const item = shelved[i];
			book.visible = Boolean(item);
			if (!item) return;
			const shelf = Math.floor(i / perShelf);
			const slot = i % perShelf;
			// Altezze e spessori un po' diversi, sempre uguali per lo stesso posto.
			const h = 0.25 + ((i * 37) % 9) * 0.013;
			const w = 0.036 + ((i * 13) % 4) * 0.003;
			book.material = this.kit.avatar(item.colore).body;
			book.scale.set(w, h, 0.22);
			book.position.set(
				-LIBRARY.width / 2 + SIDE + 0.02 + slot * BOOK_PITCH + w / 2,
				0.09 + shelf * SHELF_STEP + h / 2,
				item.daRivedere ? 0.08 : -0.01
			);
			book.rotation.z = item.daRivedere ? 0.06 : 0;
		});
	}
}
