import { Group, Mesh, Object3D, type Vector3 } from "three";

import type { Kit } from "./kit";

/*
 * Un personaggio stilizzato: corpo a capsula del colore dell'avatar, testa
 * tonda più chiara con gli occhi e un ciuffo, braccia e gambe corte. La posa
 * è fatta di pochi numeri fra 0 e 1 (seduto, batte, mano alzata, cammina,
 * tazza) che scivolano verso il loro valore: da una posa all'altra non ci
 * sono scatti.
 */

export interface Pose {
	sit: number;
	type: number;
	raise: number;
	walk: number;
	cup: number;
}

export const STILL: Pose = { sit: 0, type: 0, raise: 0, walk: 0, cup: 0 };

const HIP = 0.44;
const SHOULDER = 1.07;
const HEAD_TOP = 1.66;
// Un po' più grandi del vero rispetto ai mobili: si riconoscono meglio da lontano.
const SIZE = 1.15;

export class Character {
	readonly root = new Group();
	// Le parti da colpire col mouse.
	readonly pickables: Mesh[] = [];
	readonly pose: Pose = { ...STILL };
	target: Pose = { ...STILL };
	private readonly body = new Group();
	private readonly head: Mesh;
	private readonly armL = new Group();
	private readonly armR = new Group();
	private readonly legL = new Group();
	private readonly legR = new Group();
	private readonly cup: Mesh;
	private readonly shadow: Mesh;
	private readonly ring: Mesh;
	// Il punto sopra la testa dove sta il nome: non segue i saltelli.
	private readonly top = new Object3D();
	// Ognuno ha il suo ritmo: dieci personaggi non si muovono a tempo.
	private readonly phase: number;

	constructor(kit: Kit, colorIndex: number, phase: number) {
		this.phase = phase;
		const look = kit.avatar(colorIndex);

		const torso = new Mesh(kit.torso, look.body);
		torso.position.y = HIP + 0.39;
		this.head = new Mesh(kit.head, look.head);
		this.head.position.y = 1.42;
		const tuft = new Mesh(kit.tuft, look.tuft);
		tuft.rotation.x = -0.35;
		this.head.add(tuft);
		const eyes = kit.solid(kit.palette.txt);
		for (const side of [-1, 1]) {
			const eye = new Mesh(kit.eye, eyes);
			eye.position.set(side * 0.085, 0.01, 0.205);
			this.head.add(eye);
		}
		this.body.add(torso, this.head);

		const limb = (
			pivot: Group,
			x: number,
			y: number,
			geometry: Kit["limb"],
			length: number
		) => {
			pivot.position.set(x, y, 0);
			const mesh = new Mesh(geometry, look.limbs);
			mesh.position.y = -length / 2;
			pivot.add(mesh);
			return mesh;
		};
		limb(this.legL, -0.11, HIP, kit.limb, 0.43);
		limb(this.legR, 0.11, HIP, kit.limb, 0.43);
		const arms = [
			limb(this.armL, -0.3, SHOULDER, kit.arm, 0.37),
			limb(this.armR, 0.3, SHOULDER, kit.arm, 0.37)
		];
		this.armL.rotation.z = -0.12;
		this.armR.rotation.z = 0.12;
		this.body.add(this.legL, this.legR, this.armL, this.armR);

		// La tazza del caffè, in mano a chi è alla macchinetta.
		this.cup = new Mesh(kit.cylinder, kit.solid(kit.palette.surf));
		this.cup.scale.set(0.1, 0.11, 0.1);
		this.cup.position.set(0, -0.36, 0.04);
		this.armR.add(this.cup);

		this.shadow = new Mesh(kit.shadow, kit.contactShadow);
		this.shadow.rotation.x = -Math.PI / 2;
		this.shadow.scale.setScalar(1.05);
		this.shadow.position.y = 0.006;
		this.ring = new Mesh(kit.ring, kit.hoverRing);
		this.ring.rotation.x = -Math.PI / 2;
		this.ring.position.y = 0.008;
		this.ring.visible = false;
		this.body.scale.setScalar(SIZE);
		this.top.position.y = (HEAD_TOP + 0.06) * SIZE;
		this.root.add(this.body, this.shadow, this.ring, this.top);
		this.pickables.push(torso, this.head, ...arms);
		for (const mesh of this.pickables) mesh.userData.character = this;
	}

	set hovered(on: boolean) {
		this.ring.visible = on;
	}

	/** Dove mettere il nome e il fumetto: sopra la testa, in coordinate del mondo. */
	labelAnchor(out: Vector3) {
		return this.top.getWorldPosition(out);
	}

	/**
	 * La posa al tempo `t` (secondi). `blend` è quanto si avvicina alla posa
	 * voluta in questo fotogramma (1 = subito); `still` toglie le oscillazioni.
	 */
	update(t: number, blend: number, still: boolean) {
		const p = this.pose;
		for (const key of Object.keys(p) as (keyof Pose)[])
			p[key] += (this.target[key] - p[key]) * blend;
		const time = still ? 0 : t + this.phase;
		const wave = (speed: number) => (still ? 0 : Math.sin(time * speed));

		// Respiro, passo che rimbalza, saltello di chi aspetta.
		const bounce = Math.abs(wave(9)) * 0.045 * p.walk + Math.abs(wave(4.2)) * 0.07 * p.raise;
		this.body.position.y = bounce + wave(2) * 0.008 * (1 - p.walk);
		this.body.rotation.z = wave(4.5) * 0.04 * p.walk;
		this.head.rotation.y = wave(0.7) * 0.25 * (1 - p.type) * (1 - p.walk);
		this.head.rotation.x = 0.18 * p.type + 0.08 * p.cup;

		// Gambe: avanti da seduti, a pendolo camminando.
		const stride = wave(9) * 0.65 * p.walk;
		this.legL.rotation.x = -p.sit * 1.45 + stride;
		this.legR.rotation.x = -p.sit * 1.45 - stride;

		// Braccia: lungo i fianchi, a pendolo, avanti sulla tastiera a tempi sfalsati.
		const swing = stride * 0.7;
		const typing = (offset: number) => -1.2 + wave(15 + offset) * 0.16;
		this.armL.rotation.x = mixTo(-swing, typing(0), p.type);
		let right = mixTo(swing, typing(1.7), p.type);
		right = mixTo(right, -0.95 + wave(0.9) * 0.25, p.cup);
		this.armR.rotation.x = mixTo(right, -2.85, p.raise);
		this.armR.rotation.z = 0.12 + p.raise * (0.25 + wave(6) * 0.22);
		this.cup.visible = p.cup > 0.5;
	}
}

const mixTo = (from: number, to: number, amount: number) => from + (to - from) * amount;
