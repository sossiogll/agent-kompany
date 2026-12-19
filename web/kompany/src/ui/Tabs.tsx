import { NavLink } from "react-router";

/** The views of a section, each with its address. */
export default function Tabs({ label, tabs }: { label: string; tabs: { to: string; label: string; end?: boolean }[] }) {
	return (
		<nav className="page-tabs" aria-label={label}>
			{tabs.map(tab => (
				<NavLink
					key={tab.to}
					to={tab.to}
					end={tab.end}
					className={({ isActive }) => (isActive ? "page-tab active" : "page-tab")}
				>
					{tab.label}
				</NavLink>
			))}
		</nav>
	);
}
