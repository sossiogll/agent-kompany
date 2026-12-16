import type { AgentState } from "../api";
import { Character, STILL, type Pose } from "./character";
import type { DeskMode } from "./furniture";
import type { Kit } from "./kit";
import {
	advanceTrail,
	boardSpot,
	coffeeSpot,
	deskPlace,
	meetingSpot,
	route,
	type DeskPlace,
	type Point,
	type Spot
} from "./layout";

/*
 * Un agente nella scena: dove deve stare per il suo stato, la strada per
 * arrivarci, la posa una volta arrivato. Il libero fa il suo giro: caffè,
 * scrivania, ogni tanto la lavagna, con una sosta a ogni tappa.
 */

const SPEED = 1.8;
// Chi aspetta Alessandro si gira verso la vista di partenza, per farsi vedere.
const FACE_VIEW = 0.6;
// Dove si va da liberi, a turno: la lavagna una volta ogni tre giri.
const FREE_STOPS = ["caffè", "scrivania", "caffè", "scrivania", "caffè", "lavagna"] as const;

const SEATED_WORK: Pose = { ...STILL, sit: 1, type: 1 };
const SEATED: Pose = { ...STILL, sit: 1 };
const HAND_UP: Pose = { ...STILL, raise: 1 };
const WALKING: Pose = { ...STILL, walk: 1 };
const COFFEE: Pose = { ...STILL, cup: 1 };

/** Un numero fra 0 e 1 sempre uguale per lo stesso nome e la stessa chiave. */
function seeded(name: string, salt: number) {
	let h = 2166136261 ^ salt;
	for (const char of name) h = Math.imul(h ^ char.codePointAt(0)!, 16777619);
	return ((h >>> 0) % 1000) / 1000;
}

export class Actor {
	readonly nome: string;
	readonly character: Character;
	// Vuoto finché la scena non gli dà il primo stato.
	state: AgentState | "" = "";
	desk = 0;
	// Il posto in sala riunioni quando l'azienda è in pausa.
	meeting = 0;
	private place: DeskPlace;
	private x = 0;
	private z = 0;
	private facing = 0;
	private trail: Point[] = [];
	private path: Point[] = [];
	private goal: { spot: Spot; pose: Pose; facing: number } | null = null;
	private delay = 0;
	private linger = 0;
	private stop = 0;
	// Quanto si vede (0 sparito, 1 presente): chi viene disattivato svanisce.
	private presence = 1;
	private instant = false;
	private readonly reduced: boolean;

	constructor(kit: Kit, nome: string, colorIndex: number, desk: number, reduced: boolean) {
		this.nome = nome;
		this.reduced = reduced;
		this.character = new Character(kit, colorIndex, seeded(nome, 1) * 20);
		this.desk = desk;
		this.place = deskPlace(desk);
		this.stop = Math.floor(seeded(nome, 2) * FREE_STOPS.length);
		this.placeAt(this.place.stand);
	}

	/** Arrivato e seduto alla scrivania a lavorare: il monitor si accende solo allora. */
	get deskMode(): { mode: DeskMode; seated: boolean } {
		const here = !this.path.length && this.delay <= 0;
		const atDesk = here && this.goal?.spot === this.place.seat;
		if (this.state === "disattivato") return { mode: "spenta", seated: false };
		if (this.state === "al-lavoro")
			return { mode: atDesk ? "lavoro" : "libera", seated: atDesk };
		if (this.state === "aspetta-te") return { mode: "attesa", seated: false };
		return { mode: "libera", seated: atDesk };
	}

	get visible() {
		return this.presence > 0.01;
	}

	/**
	 * Lo stato nuovo (o la scrivania o il posto in sala cambiati): si decide
	 * dove andare, dopo `delay` secondi perché non partano tutti insieme.
	 */
	assign(state: AgentState, desk: number, meeting: number, delay: number) {
		const changed =
			state !== this.state ||
			desk !== this.desk ||
			(state === "in-pausa" && meeting !== this.meeting);
		if (!changed) return;
		// Alla prima volta ognuno è già al suo posto: nessuno entra camminando.
		const first = this.state === "";
		const wasOff = this.state === "disattivato";
		this.state = state;
		this.desk = desk;
		this.meeting = meeting;
		this.place = deskPlace(desk);
		if (state === "disattivato") {
			if (first) this.presence = 0;
			return;
		}
		// Chi torna attivo ricompare in piedi accanto alla sua scrivania.
		if (wasOff) this.placeAt(this.place.stand);
		this.delay = this.reduced || first ? 0 : delay;
		this.instant = first;
		this.plan();
		this.instant = false;
	}

	private plan() {
		switch (this.state) {
			case "al-lavoro":
				return this.goTo(this.place.seat, SEATED_WORK);
			case "in-coda":
				return this.goTo(this.place.stand, STILL);
			case "aspetta-te":
				return this.goTo(this.place.stand, HAND_UP, FACE_VIEW);
			case "in-pausa": {
				const spot = meetingSpot(this.meeting);
				return this.goTo(spot, this.meeting < 8 ? SEATED : STILL);
			}
			case "libero":
				// Con meno movimento il libero sta alla macchinetta, fermo.
				if (this.reduced) return this.goTo(coffeeSpot(this.desk), COFFEE);
				return this.nextFreeStop();
		}
	}

	private nextFreeStop() {
		const stop = FREE_STOPS[this.stop % FREE_STOPS.length];
		this.stop += 1;
		this.linger = 5 + seeded(this.nome, this.stop) * 7;
		if (stop === "caffè") this.goTo(coffeeSpot(this.desk), COFFEE);
		else if (stop === "lavagna") this.goTo(boardSpot(this.desk), STILL);
		else this.goTo(this.place.seat, SEATED);
	}

	private goTo(spot: Spot, pose: Pose, facing = spot.facing) {
		this.goal = { spot, pose, facing };
		if (this.reduced || this.instant) {
			this.placeAt(spot);
			this.facing = facing;
			Object.assign(this.character.pose, pose);
			return;
		}
		this.path = route(this.trail, spot.path);
	}

	private placeAt(spot: Spot) {
		const end = spot.path[spot.path.length - 1];
		this.x = end.x;
		this.z = end.z;
		this.facing = spot.facing;
		this.trail = [...spot.path];
		this.path = [];
	}

	update(dt: number, t: number) {
		const c = this.character;
		const blend = this.reduced ? 1 : 1 - Math.exp(-dt * 6);
		let facing = this.goal?.facing ?? this.facing;

		if (this.delay > 0) {
			this.delay -= dt;
			facing = this.facing;
		} else if (this.path.length && c.pose.sit > 0.25) {
			// Chi è seduto si alza prima di partire.
			c.target = STILL;
			facing = this.facing;
		} else if (this.path.length) {
			const next = this.path[0];
			const dx = next.x - this.x;
			const dz = next.z - this.z;
			const distance = Math.hypot(dx, dz);
			const step = SPEED * dt;
			if (distance <= step) {
				this.x = next.x;
				this.z = next.z;
				this.trail = advanceTrail(this.trail, next);
				this.path.shift();
			} else {
				this.x += (dx / distance) * step;
				this.z += (dz / distance) * step;
			}
			if (distance > 0.001) facing = Math.atan2(dx, dz);
			c.target = WALKING;
		} else if (this.goal) {
			c.target = this.goal.pose;
			if (this.state === "libero" && !this.reduced) {
				this.linger -= dt;
				if (this.linger <= 0) this.nextFreeStop();
			}
		}

		// Ci si gira dalla parte più corta.
		let turn = facing - this.facing;
		turn = Math.atan2(Math.sin(turn), Math.cos(turn));
		this.facing += turn * (this.reduced ? 1 : 1 - Math.exp(-dt * 8));

		const present = this.state === "disattivato" ? 0 : 1;
		this.presence += (present - this.presence) * (this.reduced ? 1 : 1 - Math.exp(-dt * 7));
		c.root.visible = this.visible;
		c.root.scale.setScalar(Math.max(0.001, this.presence));
		c.root.position.set(this.x, 0, this.z);
		c.root.rotation.y = this.facing;
		c.update(t, blend, this.reduced);
	}
}
