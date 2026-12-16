import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
	forceCollide,
	forceLink,
	forceManyBody,
	forceSimulation,
	forceX,
	forceY,
	type SimulationLinkDatum,
	type SimulationNodeDatum
} from "d3-force";
import { useNavigate } from "react-router";

import { notaPage, statoNotaLabel, type MappaCervello } from "../../api";
import { cx } from "../../ui/cx";
import { reducedMotion } from "../../ui/motion";
import { chiave } from "./shared";

type Nodo = MappaCervello["nodi"][number];

interface Punto extends SimulationNodeDatum, Nodo {
	// Quante note cita e quante la citano: i punti più collegati sono più grandi.
	gradi: number;
}

type Arco = SimulationLinkDatum<Punto>;

// La simulazione: al più questi passi, una manciata per fotogramma.
const PASSI_MAX = 300;
const PASSI_PER_FOTOGRAMMA = 12;
// Con poche note i titoli si leggono sempre; con di più al passaggio del mouse o col fuoco.
const ETICHETTE_SEMPRE = 40;
// L'altezza del disegno in pixel; la larghezza è quella del riquadro.
const ALTEZZA = 560;
const MARGINE = 36;
// I titoli lunghi si accorciano sotto il punto (intero nel suggerimento).
const ETICHETTA_MAX = 32;

const raggio = (p: Pick<Punto, "gradi">) => 5 + Math.min(p.gradi, 6);

const etichetta = (titolo: string) =>
	titolo.length > ETICHETTA_MAX ? `${titolo.slice(0, ETICHETTA_MAX - 1)}…` : titolo;

/**
 * La mappa delle note: un punto per nota, collegato a quelle che cita con i
 * `[[…]]`, disposti da una simulazione a forze (d3-force) che si ferma dopo
 * al più 300 passi o quando si è assestata, e si ferma comunque se si lascia
 * la pagina. I punti hanno il colore dell'argomento, pieni se confermati e
 * vuoti se da rivedere; un clic (o Invio) apre la nota. Le posizioni restano
 * fra una ricarica e l'altra, così una nota nuova non rimescola tutto. Il
 * disegno è in pixel (il testo resta leggibile): solo le posizioni si
 * scalano per stare nel riquadro.
 */
export default function MappaNote({
	orgId,
	mappa,
	colore,
	evidenziate
}: {
	orgId: string;
	mappa: MappaCervello;
	colore: (argomento: string) => string;
	// Con una ricerca: le note trovate; le altre si spengono. null: tutte accese.
	evidenziate: Set<number> | null;
}) {
	const navigate = useNavigate();
	const box = useRef<HTMLDivElement>(null);
	const [larghezza, setLarghezza] = useState(800);
	const posizioni = useRef(new Map<number, { x: number; y: number }>());
	// Il passo cambia a ogni fotogramma: le posizioni stanno negli stessi oggetti.
	const [disegno, setDisegno] = useState<{
		punti: Punto[];
		archi: Arco[];
		passo: number;
	} | null>(null);

	// La larghezza del riquadro, anche quando la finestra cambia.
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const misura = () => setLarghezza(Math.max(280, el.clientWidth));
		misura();
		const observer = new ResizeObserver(misura);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// Una ricarica con le stesse note e gli stessi collegamenti (un evento che
	// non cambia la mappa) non rimette in moto la simulazione.
	const firma = useMemo(() => JSON.stringify(mappa), [mappa]);

	useEffect(() => {
		const ids = new Set(mappa.nodi.map(n => n.id));
		const archiValidi = mappa.archi.filter(a => ids.has(a.da) && ids.has(a.a));
		const gradi = new Map<number, number>();
		for (const a of archiValidi) {
			gradi.set(a.da, (gradi.get(a.da) ?? 0) + 1);
			gradi.set(a.a, (gradi.get(a.a) ?? 0) + 1);
		}
		const punti: Punto[] = mappa.nodi.map(n => {
			const prima = posizioni.current.get(n.id);
			return { ...n, gradi: gradi.get(n.id) ?? 0, ...(prima ?? {}) };
		});
		const archi: Arco[] = archiValidi.map(a => ({ source: a.da, target: a.a }));
		const simulazione = forceSimulation<Punto>(punti)
			.force(
				"link",
				forceLink<Punto, Arco>(archi)
					.id(p => p.id)
					.distance(60)
					.strength(0.35)
			)
			.force("charge", forceManyBody<Punto>().strength(-110).distanceMax(420))
			.force("x", forceX<Punto>(0).strength(0.05))
			.force("y", forceY<Punto>(0).strength(0.07))
			.force("collide", forceCollide<Punto>(p => raggio(p) + 6))
			.stop();
		// Già disposta quasi tutta (una ricarica): si assesta piano, senza saltare.
		const note = punti.filter(p => posizioni.current.has(p.id)).length;
		if (punti.length && note / punti.length > 0.8) simulazione.alpha(0.25);

		let passo = 0;
		let fotogramma = 0;
		const finita = () => passo >= PASSI_MAX || simulazione.alpha() < simulazione.alphaMin();
		const mostra = () => {
			for (const p of punti) posizioni.current.set(p.id, { x: p.x ?? 0, y: p.y ?? 0 });
			setDisegno({ punti, archi, passo });
		};
		const avanza = () => {
			for (let i = 0; i < PASSI_PER_FOTOGRAMMA && !finita(); i++, passo++) simulazione.tick();
			mostra();
			if (!finita()) fotogramma = requestAnimationFrame(avanza);
		};
		if (reducedMotion()) {
			// Niente movimento: la mappa compare già assestata.
			while (!finita()) {
				simulazione.tick();
				passo++;
			}
			mostra();
		} else avanza();
		return () => {
			cancelAnimationFrame(fotogramma);
			simulazione.stop();
		};
		// `mappa` è quella di `firma`: cambia solo se cambia lei.
	}, [firma]);

	// Dalle coordinate della simulazione ai pixel del riquadro: tutto dentro,
	// allargato al più 2,5 volte (con poche note i punti non restano stretti
	// al centro; la loro misura resta quella).
	const scala = useMemo(() => {
		const punti = disegno?.punti ?? [];
		if (!punti.length) return { k: 1, cx: 0, cy: 0 };
		let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
		for (const p of punti) {
			x0 = Math.min(x0, p.x ?? 0);
			x1 = Math.max(x1, p.x ?? 0);
			y0 = Math.min(y0, p.y ?? 0);
			y1 = Math.max(y1, p.y ?? 0);
		}
		const k = Math.min(
			2.5,
			(larghezza - 2 * MARGINE - 120) / Math.max(1, x1 - x0),
			(ALTEZZA - 2 * MARGINE - 20) / Math.max(1, y1 - y0)
		);
		return { k, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
	}, [disegno, larghezza]);

	const px = (x: number | undefined) => ((x ?? 0) - scala.cx) * scala.k + larghezza / 2;
	const py = (y: number | undefined) => ((y ?? 0) - scala.cy) * scala.k + ALTEZZA / 2 - 6;

	const apri = (event: MouseEvent, id: number) => {
		// Con Cmd, Ctrl o il tasto centrale il browser apre un'altra scheda.
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		event.preventDefault();
		navigate(notaPage(orgId, id));
	};

	const punti = disegno?.punti ?? [];
	const archi = disegno?.archi ?? [];
	const sempre = punti.length <= ETICHETTE_SEMPRE;
	// Gli argomenti della mappa, una volta sola ciascuno, per la legenda.
	const argomenti = useMemo(() => {
		const visti = new Map<string, string>();
		for (const n of mappa.nodi)
			if (!visti.has(chiave(n.argomento))) visti.set(chiave(n.argomento), n.argomento);
		return [...visti.values()].sort((a, b) => a.localeCompare(b, "it", { numeric: true }));
	}, [mappa]);

	return (
		<div className="cv-map-box" ref={box}>
			<svg
				className={cx("cv-map", sempre && "cv-map-labels")}
				width={larghezza}
				height={ALTEZZA}
				viewBox={`0 0 ${larghezza} ${ALTEZZA}`}
				role="group"
				aria-label={`Mappa delle note: ${punti.length} note, ${archi.length} collegamenti`}
				data-testid="cervello-mappa-svg"
			>
				<g className="cv-edges" aria-hidden="true">
					{archi.map((arco, i) => {
						const da = arco.source as Punto;
						const a = arco.target as Punto;
						if (typeof da !== "object" || typeof a !== "object") return null;
						const spento =
							evidenziate !== null && !(evidenziate.has(da.id) && evidenziate.has(a.id));
						return (
							<line
								key={i}
								className={cx("cv-edge", spento && "cv-spento")}
								x1={px(da.x)}
								y1={py(da.y)}
								x2={px(a.x)}
								y2={py(a.y)}
							/>
						);
					})}
				</g>
				<g className="cv-nodes">
					{punti.map(p => {
						const r = raggio(p);
						const acceso = evidenziate === null || evidenziate.has(p.id);
						const stato =
							p.stato === "confermata" ? "" : `, ${statoNotaLabel(p.stato).toLowerCase()}`;
						return (
							<a
								key={p.id}
								href={notaPage(orgId, p.id)}
								className={cx(
									"cv-node",
									colore(p.argomento),
									p.stato !== "confermata" && "cv-node-vuoto",
									!acceso && "cv-spento",
									evidenziate !== null && acceso && "cv-node-trovata"
								)}
								aria-label={`${p.titolo} (${p.argomento}${stato})`}
								data-testid="cervello-nodo"
								data-id={p.id}
								onClick={event => apri(event, p.id)}
							>
								<title>{`${p.titolo} · ${p.argomento}${stato}`}</title>
								<circle cx={px(p.x)} cy={py(p.y)} r={r} />
								<text x={px(p.x)} y={py(p.y) + r + 13} textAnchor="middle">
									{etichetta(p.titolo)}
								</text>
							</a>
						);
					})}
				</g>
			</svg>
			<ul className="cv-legend" aria-label="Legenda">
				{argomenti.map(argomento => (
					<li key={argomento}>
						<span className={cx("cv-dot", colore(argomento))} aria-hidden="true" />
						{argomento}
					</li>
				))}
				<li className="cv-legend-state">
					<span className="cv-dot cv-dot-neutro" aria-hidden="true" />
					confermata
				</li>
				<li className="cv-legend-state">
					<span className="cv-dot cv-dot-neutro cv-dot-vuoto" aria-hidden="true" />
					da rivedere
				</li>
			</ul>
		</div>
	);
}
