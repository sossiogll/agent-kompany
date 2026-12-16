import { useId, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "./cx";

interface Props extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
	title: string;
	// Sotto il titolo, in grigio: che cosa va scritto e perché.
	hint?: ReactNode;
}

/**
 * Una sezione di un modulo (bozza dettagli-A.html, §3–4): titolo e spiegazione
 * a sinistra, il campo a destra. Sul telefono il campo va sotto.
 */
export default function Section({ title, hint, className, children, ...rest }: Props) {
	const id = useId();
	return (
		<div className={cx("sec", className)} role="group" aria-labelledby={id} {...rest}>
			<div className="sec-head">
				<h2 className="sec-title" id={id} data-testid="section-title">
					{title}
				</h2>
				{hint ? <p className="sec-hint">{hint}</p> : null}
			</div>
			<div className="sec-field">{children}</div>
		</div>
	);
}
