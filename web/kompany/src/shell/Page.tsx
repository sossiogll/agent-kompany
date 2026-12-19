import type { ReactNode } from "react";

/** A page of the app: its title, what can be done from it on the right, and its content. */
export default function Page({
	title,
	action,
	children
}: {
	title: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="page settings-page">
			<header className="page-head">
				<h1 className="page-title">{title}</h1>
				{action}
			</header>
			{children}
		</section>
	);
}
