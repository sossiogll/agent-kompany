import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cx } from "../ui/cx";
import { reducedMotion } from "../ui/motion";

/**
 * Una scena 3D di solidi su un pavimento a griglia, in CSS (`preserve-3d`):
 * all'apertura entra ruotando, poi segue il mouse di qualche grado. Le misure
 * passano in variabili CSS dal CSSOM: la CSP senza stili in linea regge. È
 * decorativa (`aria-hidden`): i numeri stanno anche nel testo della pagina.
 */
export function Scene({
	children,
	className,
	testId
}: {
	children: ReactNode;
	className?: string;
	testId?: string;
}) {
	const scene = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const box = scene.current;
		const turn = stage.current;
		if (!box || !turn || reducedMotion()) return;
		let frame = 0;
		const move = (event: PointerEvent) => {
			if (event.pointerType !== "mouse") return;
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const rect = box.getBoundingClientRect();
				const x = (event.clientX - rect.left) / rect.width - 0.5;
				const y = (event.clientY - rect.top) / rect.height - 0.5;
				turn.style.setProperty("--sx", `${(x * 22).toFixed(2)}deg`);
				turn.style.setProperty("--sy", `${(-y * 10).toFixed(2)}deg`);
			});
		};
		const leave = () => {
			cancelAnimationFrame(frame);
			turn.style.setProperty("--sx", "0deg");
			turn.style.setProperty("--sy", "0deg");
		};
		box.addEventListener("pointermove", move);
		box.addEventListener("pointerleave", leave);
		return () => {
			cancelAnimationFrame(frame);
			box.removeEventListener("pointermove", move);
			box.removeEventListener("pointerleave", leave);
		};
	}, []);

	return (
		<div ref={scene} className={cx("scene", className)} data-testid={testId}>
			<div ref={stage} className="stage">
				<span className="floor" aria-hidden="true" />
				{children}
			</div>
		</div>
	);
}

/** Vero dopo il primo disegno: i solidi partono da zero e crescono. */
export function useGrown() {
	const [grown, setGrown] = useState(reducedMotion);
	useEffect(() => {
		if (grown) return;
		const frame = requestAnimationFrame(() => requestAnimationFrame(() => setGrown(true)));
		return () => cancelAnimationFrame(frame);
	}, [grown]);
	return grown;
}

/**
 * Un parallelepipedo alto `height` px: cinque facce, il colore da `tone`
 * (classe `cube-<tone>`), l'ordine `index` ritarda la crescita.
 */
export function Cuboid({
	height,
	tone,
	index = 0,
	active = false,
	testId,
	onEnter
}: {
	height: number;
	tone: string;
	index?: number;
	active?: boolean;
	testId?: string;
	onEnter?: () => void;
}) {
	const size = { "--h": `${height.toFixed(1)}px`, "--i": index } as CSSProperties;
	return (
		<div
			className={cx("cube", `cube-${tone}`, active && "cube-on")}
			style={size}
			data-testid={testId}
			onPointerEnter={onEnter}
		>
			<span className="cube-face cube-back" />
			<span className="cube-face cube-left" />
			<span className="cube-face cube-right" />
			<span className="cube-face cube-front" />
			<span className="cube-face cube-top" />
		</div>
	);
}
