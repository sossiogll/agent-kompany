import {
	DirectionalLight,
	HemisphereLight,
	PerspectiveCamera,
	Raycaster,
	Scene,
	Spherical,
	Vector2,
	Vector3,
	WebGLRenderer,
	type Group,
	type Mesh
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import type { AgentState } from "../api";
import { Actor } from "./actor";
import { drawScreen, drawWhiteboard, type BoardData } from "./boards";
import {
	buildFixtures,
	buildShell,
	Desk,
	Library,
	puffSteam,
	type Board,
	type Clock,
	type LibraryBook
} from "./furniture";
import { createKit, type Kit } from "./kit";
import { LabelLayer, type LabelSpot } from "./labels";
import { BACK, deskPlace, frontFor, HALF_WIDTH, LIBRARY, rowsFor } from "./layout";
import { readPalette } from "./palette";

export interface OfficeAgent {
	nome: string;
	stato: AgentState;
	// L'indice del colore dell'avatar (avatarColor).
	colore: number;
}

export interface OfficeOptions {
	// Un elemento vuoto: la scena ci mette il suo canvas e lo toglie all'uscita.
	host: HTMLElement;
	// Il nome e il fumetto di ogni agente, elementi HTML sopra il canvas: la
	// scena li sposta a ogni fotogramma, il testo lo scrive React.
	labels: Map<string, HTMLElement>;
	reducedMotion: boolean;
	onPick: (nome: string) => void;
	// L'etichetta della libreria del Cervello, e cosa fa il clic sulla libreria.
	libraryLabel?: { current: HTMLElement | null };
	onPickLibrary?: () => void;
}

// La vista di partenza: dall'alto, di tre quarti da destra.
const POLAR = 0.8;
const AZIMUTH = 0.62;
// Un clic è un clic se il puntatore si è mosso meno di così (px): oltre, è un giro della vista.
const CLICK_SLOP = 6;

/**
 * L'ufficio in 3D: un solo renderer, la scena con i mobili, un personaggio
 * per agente. Il ciclo dei fotogrammi gira solo con la scheda visibile; a fine
 * vita `dispose` libera renderer, geometrie, materiali e texture.
 * Il costruttore lancia se il browser non ha WebGL.
 */
export class Office {
	private readonly renderer: WebGLRenderer;
	private readonly scene = new Scene();
	private readonly camera = new PerspectiveCamera(30, 1, 0.5, 200);
	private readonly controls: OrbitControls;
	private readonly kit: Kit;
	private readonly options: OfficeOptions;
	private readonly canvas: HTMLCanvasElement;
	private readonly actors = new Map<string, Actor>();
	private readonly desks: Desk[] = [];
	private readonly screen: Board;
	private readonly whiteboard: Board;
	private readonly clock: Clock;
	private readonly steam: Mesh[];
	private readonly library: Library;
	private libraryHovered = false;
	private shell: Group | null = null;
	private rows = 0;
	private front = 0;
	private pickables: Mesh[] = [];
	private hovered: Actor | null = null;
	private pointer: Vector2 | null = null;
	private pressedAt: { x: number; y: number } | null = null;
	private readonly raycaster = new Raycaster();
	private userMoved = false;
	private frame = 0;
	private running = false;
	private last = 0;
	private elapsed = 0;
	private lastClock = -1;
	private board: BoardData | null = null;
	private size = { width: 1, height: 1 };
	private readonly resize: ResizeObserver;
	private readonly anchor = new Vector3();
	private readonly labelLayer = new LabelLayer();
	private disposed = false;

	/**
	 * Il browser sa fare WebGL 2? Lo si chiede a un canvas di prova prima di
	 * creare la scena: three.js, se fallisce, scrive errori in console.
	 */
	static supported(): boolean {
		try {
			const gl = document.createElement("canvas").getContext("webgl2");
			gl?.getExtension("WEBGL_lose_context")?.loseContext();
			return Boolean(gl);
		} catch {
			return false;
		}
	}

	constructor(options: OfficeOptions) {
		this.options = options;
		// Un canvas nuovo a ogni scena: quello di prima ha il contesto perso apposta.
		const canvas = document.createElement("canvas");
		canvas.className = "office-canvas";
		this.canvas = canvas;
		this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
		options.host.append(canvas);
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setClearColor(0x000000, 0);

		const palette = readPalette();
		this.kit = createKit(palette);

		this.scene.add(new HemisphereLight(palette.surf, palette.lineStrong, 1.85));
		const sun = new DirectionalLight(palette.surf, 1.5);
		sun.position.set(7, 14, 9);
		const fill = new DirectionalLight(palette.sel, 0.5);
		fill.position.set(-10, 6, -2);
		this.scene.add(sun, fill);

		const fixtures = buildFixtures(this.kit);
		this.scene.add(fixtures.group);
		this.screen = fixtures.screen;
		this.whiteboard = fixtures.whiteboard;
		this.clock = fixtures.clock;
		this.steam = fixtures.steam;
		this.library = new Library(this.kit);
		this.scene.add(this.library.group);
		this.setRows(1);

		this.controls = new OrbitControls(this.camera, canvas);
		this.controls.enableDamping = !options.reducedMotion;
		this.controls.dampingFactor = 0.08;
		this.controls.rotateSpeed = 0.6;
		this.controls.minPolarAngle = 0.3;
		this.controls.maxPolarAngle = 1.22;
		this.controls.minDistance = 7;
		this.controls.screenSpacePanning = false;
		this.controls.zoomToCursor = true;
		this.controls.addEventListener("start", this.onUserMove);

		canvas.addEventListener("pointermove", this.onPointerMove);
		canvas.addEventListener("pointerleave", this.onPointerLeave);
		canvas.addEventListener("pointerdown", this.onPointerDown);
		canvas.addEventListener("pointerup", this.onPointerUp);
		document.addEventListener("visibilitychange", this.onVisibility);
		this.resize = new ResizeObserver(() => this.fit());
		this.resize.observe(options.host);
		this.fit();
		// Le tele si ridisegnano quando il font Inter è pronto.
		document.fonts?.ready.then(() => this.drawBoards());
		this.start();
	}

	/** Gli agenti, in ordine di scrivania (per nome): chi arriva, chi se ne va, chi cambia stato. */
	setAgents(agents: OfficeAgent[]) {
		if (this.disposed) return;
		const kit = this.kit;
		this.setRows(rowsFor(agents.length));
		while (this.desks.length < agents.length) {
			const desk = new Desk(kit, this.desks.length);
			const place = deskPlace(this.desks.length);
			desk.group.position.set(place.x, 0, place.z);
			this.desks.push(desk);
			this.scene.add(desk.group);
		}
		while (this.desks.length > agents.length) this.scene.remove(this.desks.pop()!.group);

		const names = new Set(agents.map(a => a.nome));
		for (const [nome, actor] of this.actors) {
			if (names.has(nome)) continue;
			// Prima di toglierlo: il cursore e l'anello del nome tornano a riposo.
			if (this.hovered === actor) this.setHovered(null);
			this.scene.remove(actor.character.root);
			this.actors.delete(nome);
		}

		// I cambi arrivano spesso a gruppi (la pausa li cambia tutti): partono a
		// qualche decimo di secondo l'uno dall'altro.
		let order = 0;
		let meeting = 0;
		agents.forEach((agent, i) => {
			let actor = this.actors.get(agent.nome);
			if (!actor) {
				actor = new Actor(kit, agent.nome, agent.colore, i, this.options.reducedMotion);
				this.actors.set(agent.nome, actor);
				this.scene.add(actor.character.root);
			}
			const seat = agent.stato === "in-pausa" ? meeting++ : actor.meeting;
			const before = `${actor.state}|${actor.desk}|${actor.meeting}`;
			actor.assign(agent.stato, i, seat, 0.15 + order * 0.35 + Math.random() * 0.25);
			if (before !== `${actor.state}|${actor.desk}|${actor.meeting}`) order += 1;
			this.desks[i].setOwner(agent.colore);
		});
		this.pickables = [...this.actors.values()].flatMap(a => a.character.pickables);
	}

	/** I libri della libreria del Cervello: uno per nota. */
	setLibrary(books: LibraryBook[]) {
		if (this.disposed) return;
		this.library.setBooks(books);
	}

	/** Lavagna e schermo: missione, obiettivi, ultimo punto, pausa. */
	setBoard(board: BoardData) {
		this.board = board;
		this.drawBoards();
	}

	private drawBoards() {
		if (!this.board || this.disposed) return;
		const palette = this.kit.palette;
		if (this.whiteboard.ctx) drawWhiteboard(this.whiteboard.ctx, this.board, palette);
		if (this.screen.ctx) drawScreen(this.screen.ctx, this.board, palette);
		this.whiteboard.texture.needsUpdate = true;
		this.screen.texture.needsUpdate = true;
	}

	/** Pavimento e parete sinistra si allungano quando servono più file di scrivanie. */
	private setRows(rows: number) {
		if (rows === this.rows) return;
		this.rows = rows;
		this.front = frontFor(rows);
		if (this.shell) this.scene.remove(this.shell);
		this.shell = buildShell(this.kit, this.front);
		this.scene.add(this.shell);
		if (this.controls) this.fit(true);
	}

	/**
	 * Misure del canvas e inquadratura: finché nessuno ha girato la vista, la
	 * camera si allontana quanto basta per vedere tutto l'ufficio.
	 */
	private fit(reframe = false) {
		const box = this.options.host.getBoundingClientRect();
		const width = Math.max(1, Math.round(box.width));
		const height = Math.max(1, Math.round(box.height));
		if (width !== this.size.width || height !== this.size.height) {
			this.size = { width, height };
			this.renderer.setSize(width, height, false);
			this.camera.aspect = width / height;
			this.camera.updateProjectionMatrix();
			reframe = true;
		}
		if (!reframe) return;
		const midZ = (this.front + BACK) / 2;
		this.controls.maxTargetRadius = HALF_WIDTH * 0.7;
		this.controls.cursor.set(0, 0, midZ);
		if (this.userMoved) return;
		const { target, distance } = this.framing(midZ);
		this.controls.maxDistance = distance * 1.6;
		this.controls.target.copy(target);
		this.camera.position
			.copy(target)
			.add(new Vector3().setFromSpherical(new Spherical(distance, POLAR, AZIMUTH)));
		this.controls.update();
	}

	/**
	 * Centro e distanza che fanno stare l'ufficio nel canvas, con un po' di
	 * margine in alto per i nomi: si proiettano gli spigoli del plastico e si
	 * corregge qualche volta, finché il riquadro non torna.
	 */
	private framing(midZ: number) {
		const w = HALF_WIDTH + 0.25;
		const corners: Vector3[] = [];
		for (const x of [-w, w])
			for (const z of [BACK - 0.25, this.front + 0.25])
				for (const y of [-0.46, 0]) corners.push(new Vector3(x, y, z));
		corners.push(
			new Vector3(-w, 2.4, BACK),
			new Vector3(w, 2.4, BACK),
			new Vector3(-w, 2.4, this.front)
		);

		const camera = this.camera;
		const target = new Vector3(0, 0.3, midZ);
		const halfFov = Math.tan((camera.fov * Math.PI) / 360);
		const right = new Vector3();
		const up = new Vector3();
		const point = new Vector3();
		let distance = 30;
		// In larghezza gli spigoli del pavimento possono uscire un poco (lì non
		// c'è nessuno), sul telefono di più: se no i personaggi sono puntini.
		const crop = this.size.width < 600 ? 1.2 : 1.1;
		for (let i = 0; i < 6; i++) {
			camera.position
				.copy(target)
				.add(new Vector3().setFromSpherical(new Spherical(distance, POLAR, AZIMUTH)));
			camera.lookAt(target);
			camera.updateMatrixWorld();
			let minX = Infinity;
			let maxX = -Infinity;
			let minY = Infinity;
			let maxY = -Infinity;
			for (const corner of corners) {
				point.copy(corner).project(camera);
				minX = Math.min(minX, point.x);
				maxX = Math.max(maxX, point.x);
				minY = Math.min(minY, point.y);
				maxY = Math.max(maxY, point.y);
			}
			right.setFromMatrixColumn(camera.matrixWorld, 0);
			up.setFromMatrixColumn(camera.matrixWorld, 1);
			const halfH = distance * halfFov;
			target
				.addScaledVector(right, ((minX + maxX) / 2) * halfH * camera.aspect)
				.addScaledVector(up, ((minY + maxY) / 2 + 0.04) * halfH);
			distance *= Math.max((maxX - minX) / 2 / crop, (maxY - minY) / 2 / 0.86);
		}
		return { target, distance };
	}

	private onUserMove = () => {
		this.userMoved = true;
	};

	private onPointerMove = (event: PointerEvent) => {
		if (event.pointerType !== "mouse") return;
		this.pointer = this.toNdc(event);
	};

	private onPointerLeave = () => {
		this.pointer = null;
		this.setHovered(null);
		this.setLibraryHovered(false);
	};

	private onPointerDown = (event: PointerEvent) => {
		this.pressedAt = { x: event.clientX, y: event.clientY };
	};

	private onPointerUp = (event: PointerEvent) => {
		const from = this.pressedAt;
		this.pressedAt = null;
		if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLOP)
			return;
		const ndc = this.toNdc(event);
		const actor = this.pick(ndc);
		if (actor) this.options.onPick(actor.nome);
		else if (this.pickLibrary(ndc)) this.options.onPickLibrary?.();
	};

	private onVisibility = () => {
		if (document.hidden) this.stop();
		else this.start();
	};

	private toNdc(event: PointerEvent) {
		const rect = this.canvas.getBoundingClientRect();
		return new Vector2(
			((event.clientX - rect.left) / rect.width) * 2 - 1,
			-((event.clientY - rect.top) / rect.height) * 2 + 1
		);
	}

	private pick(ndc: Vector2): Actor | null {
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster
			.intersectObjects(this.pickables, false)
			.find(h => h.object.visible);
		const character = hit?.object.userData.character;
		for (const actor of this.actors.values())
			if (actor.character === character && actor.visible) return actor;
		return null;
	}

	// La libreria sotto il puntatore, se nessun personaggio le sta davanti.
	private pickLibrary(ndc: Vector2): boolean {
		if (!this.options.onPickLibrary) return false;
		this.raycaster.setFromCamera(ndc, this.camera);
		return this.raycaster
			.intersectObjects(this.library.pickables, false)
			.some(h => h.object.visible);
	}

	private setLibraryHovered(on: boolean) {
		if (on === this.libraryHovered) return;
		this.libraryHovered = on;
		const label = this.options.libraryLabel?.current;
		if (label) {
			if (on) label.dataset.hover = "true";
			else delete label.dataset.hover;
		}
		if (!this.hovered) this.canvas.style.cursor = on ? "pointer" : "";
	}

	private setHovered(actor: Actor | null) {
		if (actor === this.hovered) return;
		if (this.hovered) {
			this.hovered.character.hovered = false;
			const label = this.options.labels.get(this.hovered.nome);
			if (label) delete label.dataset.hover;
		}
		this.hovered = actor;
		if (actor) {
			actor.character.hovered = true;
			const label = this.options.labels.get(actor.nome);
			if (label) label.dataset.hover = "true";
		}
		this.canvas.style.cursor = actor || this.libraryHovered ? "pointer" : "";
	}

	private start() {
		if (this.running || this.disposed || document.hidden) return;
		this.running = true;
		this.last = performance.now();
		this.frame = requestAnimationFrame(this.tick);
	}

	private stop() {
		this.running = false;
		cancelAnimationFrame(this.frame);
	}

	private tick = (now: number) => {
		if (!this.running) return;
		const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
		this.last = now;
		this.elapsed += dt;
		const instant = this.options.reducedMotion;

		for (const actor of this.actors.values()) actor.update(dt, this.elapsed);
		this.actors.forEach(actor => {
			const desk = this.desks[actor.desk];
			if (!desk) return;
			const { mode, seated } = actor.deskMode;
			desk.setMode(mode, seated);
			desk.update(dt, instant);
		});
		if (!instant) {
			if (this.kit.screenOn.map) this.kit.screenOn.map.offset.y -= dt * 0.12;
			puffSteam(this.steam, this.elapsed);
		}
		this.tickClock();
		this.controls.update();
		if (this.pointer) {
			const actor = this.pick(this.pointer);
			this.setHovered(actor);
			this.setLibraryHovered(!actor && this.pickLibrary(this.pointer));
		}
		this.renderer.render(this.scene, this.camera);
		this.placeLabels();
		this.frame = requestAnimationFrame(this.tick);
	};

	private tickClock() {
		const now = new Date();
		const second = now.getSeconds();
		if (second === this.lastClock) return;
		this.lastClock = second;
		const minutes = now.getMinutes() + second / 60;
		const hours = (now.getHours() % 12) + minutes / 60;
		this.clock.minutes.rotation.z = -(minutes / 60) * Math.PI * 2;
		this.clock.hours.rotation.z = -(hours / 12) * Math.PI * 2;
	}

	/** Nomi e fumetti seguono le teste: la posizione 3D proiettata sul canvas. */
	private placeLabels() {
		const { width, height } = this.size;
		const spots: LabelSpot[] = [];
		for (const actor of this.actors.values()) {
			const label = this.options.labels.get(actor.nome);
			if (!label) continue;
			if (actor.visible) actor.character.labelAnchor(this.anchor);
			else {
				// Chi è disattivato non c'è: il nome resta sopra la sua scrivania vuota.
				const place = deskPlace(actor.desk);
				this.anchor.set(place.x, 1.45, place.z);
			}
			this.anchor.project(this.camera);
			const hidden =
				this.anchor.z > 1 || Math.abs(this.anchor.x) > 1.2 || Math.abs(this.anchor.y) > 1.2;
			label.style.visibility = hidden ? "hidden" : "";
			if (hidden) continue;
			spots.push({
				label,
				x: ((this.anchor.x + 1) / 2) * width,
				y: ((1 - this.anchor.y) / 2) * height,
				depth: this.anchor.z
			});
		}
		const library = this.options.libraryLabel?.current;
		if (library) {
			this.anchor.set(LIBRARY.x, LIBRARY.height + 0.12, LIBRARY.z);
			this.anchor.project(this.camera);
			const hidden =
				this.anchor.z > 1 || Math.abs(this.anchor.x) > 1.2 || Math.abs(this.anchor.y) > 1.2;
			library.style.visibility = hidden ? "hidden" : "";
			if (!hidden)
				spots.push({
					label: library,
					x: ((this.anchor.x + 1) / 2) * width,
					y: ((1 - this.anchor.y) / 2) * height,
					depth: this.anchor.z
				});
		}
		this.labelLayer.place(spots, width, this.options.reducedMotion);
	}

	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.stop();
		const { canvas } = this;
		canvas.removeEventListener("pointermove", this.onPointerMove);
		canvas.removeEventListener("pointerleave", this.onPointerLeave);
		canvas.removeEventListener("pointerdown", this.onPointerDown);
		canvas.removeEventListener("pointerup", this.onPointerUp);
		document.removeEventListener("visibilitychange", this.onVisibility);
		this.resize.disconnect();
		this.controls.removeEventListener("start", this.onUserMove);
		this.controls.dispose();
		this.scene.clear();
		this.kit.dispose();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
		canvas.remove();
	}
}
