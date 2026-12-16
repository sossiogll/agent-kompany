/*
 * La pianta dell'ufficio, in metri (x verso destra, z verso chi guarda): dove
 * stanno scrivanie, sala riunioni e macchinetta del caffè, e le strade per
 * andare da un posto all'altro senza passare attraverso i mobili.
 *
 * Ogni posto ha la sua strada dal corridoio (la linea z = CORRIDOR fra la
 * parete di fondo e le scrivanie): per andare da A a B si torna al corridoio
 * per la strada di A, lo si percorre in linea retta, si scende per quella di
 * B. Se le due strade cominciano uguali (la sedia e il fianco della stessa
 * scrivania) si salta il pezzo in comune.
 */

export interface Point {
	x: number;
	z: number;
	// Sta sul corridoio: da lì si va dritti a ogni altro punto del corridoio.
	corridor?: boolean;
}

/** Un posto dove stare: la strada dal corridoio (il primo punto ci sta sopra, l'ultimo è il posto) e dove si guarda. */
export interface Spot {
	path: Point[];
	// L'angolo attorno all'asse verticale: 0 guarda verso chi guarda la scena (+z).
	facing: number;
}

export interface DeskPlace {
	x: number;
	z: number;
	seat: Spot;
	stand: Spot;
}

export const CORRIDOR = -1.4;
export const HALF_WIDTH = 9;
export const BACK = -7;
const COLUMNS = [-6, -2, 2, 6];
const FIRST_ROW = 0.6;
const ROW_STEP = 2.8;

// Si guarda verso il fondo (il monitor e la lavagna), verso chi guarda, ecc.
export const FACE_BACK = Math.PI;
export const FACE_FRONT = 0;

const corridorAt = (x: number): Point => ({ x, z: CORRIDOR, corridor: true });

export const rowsFor = (desks: number) => Math.max(1, Math.ceil(desks / COLUMNS.length));

/** Dove finisce il pavimento verso chi guarda, con `rows` file di scrivanie. */
export const frontFor = (rows: number) => FIRST_ROW + (rows - 1) * ROW_STEP + 2.3;

/**
 * La scrivania `i`: quattro per fila, la prima fila sotto il corridoio. Si
 * siede guardando il fondo; il posto in piedi è sul fianco destro.
 */
export function deskPlace(i: number): DeskPlace {
	const x = COLUMNS[i % COLUMNS.length];
	const z = FIRST_ROW + Math.floor(i / COLUMNS.length) * ROW_STEP;
	// Il passaggio dietro le sedie e quello fra una colonna e l'altra.
	const aisle = z + 1.45;
	const lane = x + 2;
	const start = [corridorAt(lane), { x: lane, z: aisle }, { x: x + 0.5, z: aisle }];
	return {
		x,
		z,
		seat: { path: [...start, { x, z: z + 0.72 }], facing: FACE_BACK },
		stand: { path: [...start, { x: x + 1.08, z: z + 0.25 }], facing: -Math.PI / 2 - 0.5 }
	};
}

// La sala riunioni, in fondo a sinistra: porta sul davanti, a destra.
export const ROOM = {
	left: -HALF_WIDTH,
	right: -2.6,
	back: BACK,
	front: -2.2,
	door: [-4, -2.6] as const
};
export const TABLE = { x: -6.2, z: -4.6, width: 3.2, depth: 1.3 };
const DOOR_OUT = corridorAt(-3.3);
const DOOR_IN: Point = { x: -3.3, z: -2.9 };
const SEAT_XS = [-7.4, -6.6, -5.8, -5.0];
const NEAR_Z = TABLE.z + 1.25;
const FAR_Z = TABLE.z - 1.25;

/**
 * Il posto `i` in sala riunioni: le otto sedie, una per lato a turno partendo
 * dalla porta (così il tavolo si riempie dai due lati), poi in piedi lungo la
 * parete di sinistra.
 */
export function meetingSpot(i: number): Spot {
	if (i < 8) {
		const x = SEAT_XS[3 - Math.floor(i / 2)];
		if (i % 2 === 0)
			return {
				path: [DOOR_OUT, DOOR_IN, { x, z: DOOR_IN.z }, { x, z: NEAR_Z }],
				facing: FACE_BACK
			};
		const behind = FAR_Z - 0.55;
		return {
			path: [DOOR_OUT, DOOR_IN, { x: -3.5, z: behind }, { x, z: behind }, { x, z: FAR_Z }],
			facing: FACE_FRONT
		};
	}
	const z = -2.9 - ((i - 8) % 6) * 0.65;
	const x = -8.4 + Math.floor((i - 8) / 6) * 0.6;
	return { path: [DOOR_OUT, DOOR_IN, { x, z: DOOR_IN.z }, { x, z }], facing: Math.PI / 2 };
}

/** Le sedie della sala, per i mobili: dove stanno e dove guardano. */
export function meetingChairs(): Spot[] {
	return Array.from({ length: 8 }, (_, i) => meetingSpot(i));
}

// L'angolo del caffè, in fondo a destra: il bancone contro la parete.
export const COFFEE = { left: 4.8, right: 8.7, z: BACK + 0.42, machineX: 7.7 };

// La libreria del Cervello, contro la parete di fondo fra la lavagna e il caffè:
// un libro per nota.
export const LIBRARY = { x: 3.88, z: BACK + 0.19, width: 0.96, depth: 0.34, height: 1.9 };

/** Il posto `i` davanti al bancone: quattro in fila, poi una seconda fila. */
export function coffeeSpot(i: number): Spot {
	const x = 5.3 + (i % 4) * 0.85 + (Math.floor(i / 4) % 2) * 0.42;
	const z = -5.55 + Math.floor(i / 4) * 0.8;
	return { path: [corridorAt(x), { x, z }], facing: FACE_BACK };
}

/** Il posto `i` davanti alla lavagna, a leggere missione e obiettivi. */
export function boardSpot(i: number): Spot {
	const x = 0.5 + (i % 4) * 0.72;
	const z = -5.5 + Math.floor(i / 4) * 0.7;
	return { path: [corridorAt(x), { x, z }], facing: FACE_BACK };
}

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.z - b.z) < 0.01;

/**
 * La strada da dove si è a `target`. `trail` è la strada fatta dall'ultimo
 * punto del corridoio, che ne è il primo, fino all'ultimo punto raggiunto:
 * si torna indietro lungo quella finché non si incrocia la strada del posto
 * nuovo, poi si segue questa.
 */
export function route(trail: Point[], target: Point[]): Point[] {
	let common = 0;
	while (common < trail.length && common < target.length && same(trail[common], target[common]))
		common += 1;
	if (common === 0) return [...[...trail].reverse(), ...target];
	return [...trail.slice(common - 1).reverse(), ...target.slice(common)];
}

/**
 * La strada fatta, aggiornata quando si arriva a `reached`: sul corridoio
 * riparte da lì, tornando indietro si accorcia, andando avanti si allunga.
 */
export function advanceTrail(trail: Point[], reached: Point): Point[] {
	if (reached.corridor) return [reached];
	if (trail.length >= 2 && same(trail[trail.length - 2], reached)) return trail.slice(0, -1);
	if (trail.length > 0 && same(trail[trail.length - 1], reached)) return trail;
	return [...trail, reached];
}
