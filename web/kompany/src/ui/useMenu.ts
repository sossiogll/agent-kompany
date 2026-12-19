import { useEffect, useRef, useState } from "react";

/** A menu that closes with a click outside `box` or with Esc. */
export function useMenu<Box extends HTMLElement>() {
	const [open, setOpen] = useState(false);
	const box = useRef<Box>(null);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (!box.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("pointerdown", onPointer);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointer);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	return { open, setOpen, box };
}
