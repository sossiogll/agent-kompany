import type { HTMLAttributes } from "react";

import { cx } from "./cx";

interface Props extends HTMLAttributes<HTMLElement> {
	as?: "div" | "section" | "article" | "aside";
}

/** Un riquadro bianco con il bordo e gli angoli tondi della bozza. */
export default function Card({ as: Tag = "div", className, ...rest }: Props) {
	return <Tag className={cx("box", className)} {...rest} />;
}
