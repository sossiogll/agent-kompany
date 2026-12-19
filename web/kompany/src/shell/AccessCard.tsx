import type { ReactNode } from "react";

import Card from "@shared/ui/Card";

import Notice from "./Notice";

/** The pages without a session: a box in the middle with the name of the program and the title. */
export default function AccessCard({ title, children }: { title: string; children: ReactNode }) {
	return (
		<main className="auth">
			<Card as="section" className="auth-box" aria-labelledby="access-title">
				<p className="auth-brand">
					<img src="/icon.svg" alt="" width={28} height={28} />
					Kompany
				</p>
				<h1 className="auth-title" id="access-title">
					{title}
				</h1>
				{children}
				<Notice />
			</Card>
		</main>
	);
}
