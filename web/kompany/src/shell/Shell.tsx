import { useEffect, useState } from "react";
import { Menu } from "lucide-react";
import { Outlet, useLocation } from "react-router";

import { useAccount } from "../session/session";
import Sidebar from "./Sidebar";

/** The frame of the pages behind a session: the bar on the left, a menu on a phone, and the page. */
export default function Shell() {
	const { data: account } = useAccount();
	const { key } = useLocation();
	const [menuOpen, setMenuOpen] = useState(false);

	// Any link closes the menu, even one to the page already open.
	useEffect(() => setMenuOpen(false), [key]);

	return (
		<div className="shell">
			<header className="topbar">
				<button
					type="button"
					className="menu-button"
					aria-label="Menu"
					aria-expanded={menuOpen}
					onClick={() => setMenuOpen(!menuOpen)}
				>
					<Menu size={20} />
				</button>
				<span className="topbar-org">Kompany</span>
			</header>
			{menuOpen ? <div className="backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)} /> : null}
			{account ? <Sidebar account={account} open={menuOpen} /> : null}
			<main className="content">
				<Outlet />
			</main>
		</div>
	);
}
