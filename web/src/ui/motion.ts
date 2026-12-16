import { useEffect, useRef } from "react";

/** Chi ha chiesto meno movimento nelle impostazioni del sistema lo ottiene. */
export const reducedMotion = () =>
	typeof window !== "undefined" &&
	window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Inclinazione sotto il mouse: scrive `--tilt-x`, `--tilt-y` (gradi, al più
 * `max`) e `--mx`, `--my` (dove sta il puntatore, in %) sull'elemento; il CSS
 * decide che farne. Passa dal CSSOM, quindi la CSP senza stili in linea regge.
 * Al tocco e con meno movimento non fa niente.
 */
export function useTilt<T extends HTMLElement>(max = 6) {
	const ref = useRef<T>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el || reducedMotion()) return;
		let frame = 0;
		const move = (event: PointerEvent) => {
			if (event.pointerType !== "mouse") return;
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const box = el.getBoundingClientRect();
				const x = (event.clientX - box.left) / box.width - 0.5;
				const y = (event.clientY - box.top) / box.height - 0.5;
				el.style.setProperty("--tilt-x", `${(-y * max).toFixed(2)}deg`);
				el.style.setProperty("--tilt-y", `${(x * max).toFixed(2)}deg`);
				el.style.setProperty("--mx", `${((x + 0.5) * 100).toFixed(1)}%`);
				el.style.setProperty("--my", `${((y + 0.5) * 100).toFixed(1)}%`);
			});
		};
		const leave = () => {
			cancelAnimationFrame(frame);
			el.style.setProperty("--tilt-x", "0deg");
			el.style.setProperty("--tilt-y", "0deg");
		};
		el.addEventListener("pointermove", move);
		el.addEventListener("pointerleave", leave);
		return () => {
			cancelAnimationFrame(frame);
			el.removeEventListener("pointermove", move);
			el.removeEventListener("pointerleave", leave);
		};
	}, [max]);
	return ref;
}
