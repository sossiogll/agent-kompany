import type { HTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cx } from "./cx";

interface Props extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
	icon?: LucideIcon;
	title?: ReactNode;
	// Un pulsante o un link per cominciare.
	action?: ReactNode;
}

/** Il posto vuoto, con il bordo tratteggiato: dice cosa ci finirà. */
export default function EmptyState({
	icon: Icon,
	title,
	action,
	children,
	className,
	...rest
}: Props) {
	return (
		<div className={cx("state", "state-empty", className)} {...rest}>
			{Icon ? <Icon size={20} className="state-icon" /> : null}
			{title ? <p className="state-title">{title}</p> : null}
			{children ? <div className="state-text">{children}</div> : null}
			{action ? <div className="state-action">{action}</div> : null}
		</div>
	);
}
