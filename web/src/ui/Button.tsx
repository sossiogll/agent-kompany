import type { ButtonHTMLAttributes } from "react";
import type { LucideIcon } from "lucide-react";

import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	// L'icona a sinistra del testo, da lucide-react.
	icon?: LucideIcon;
}

/**
 * Un pulsante dello stile A: pieno verde acqua, chiaro con il bordo, rosso per
 * ciò che cancella, oppure solo testo. Di base `type="button"`.
 */
export default function Button({
	variant = "primary",
	icon: Icon,
	className,
	type = "button",
	children,
	...rest
}: Props) {
	return (
		<button
			type={type}
			className={cx("btn", variant !== "primary" && variant, className)}
			{...rest}
		>
			{Icon ? <Icon size={15} /> : null}
			{children}
		</button>
	);
}
