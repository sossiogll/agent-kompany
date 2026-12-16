import { useEffect, useRef, useState } from "react";

import { reducedMotion } from "../ui/motion";

const easeOut = (p: number) => 1 - (1 - p) ** 3;

/**
 * Un numero che sale fino a `value` (e da lì al valore nuovo quando cambia).
 * Lo screen reader legge solo il valore finale; anche `data-value` lo porta,
 * per le prove.
 */
export default function CountUp({
	value,
	format,
	duration = 900,
	testId
}: {
	value: number;
	format: (n: number) => string;
	duration?: number;
	testId?: string;
}) {
	const [shown, setShown] = useState(() => (reducedMotion() ? value : 0));
	const from = useRef(shown);

	useEffect(() => {
		if (reducedMotion()) {
			from.current = value;
			setShown(value);
			return;
		}
		const start = performance.now();
		const origin = from.current;
		let frame = requestAnimationFrame(function step(now) {
			const p = Math.min(1, (now - start) / duration);
			const current = origin + (value - origin) * easeOut(p);
			from.current = current;
			setShown(current);
			if (p < 1) frame = requestAnimationFrame(step);
		});
		return () => cancelAnimationFrame(frame);
	}, [value, duration]);

	return (
		<span className="countup" data-testid={testId} data-value={format(value)}>
			<span className="sr-only">{format(value)}</span>
			<span aria-hidden="true">{format(shown)}</span>
		</span>
	);
}
