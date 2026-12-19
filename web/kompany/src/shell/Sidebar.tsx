import { Building2, ChevronDown, LogOut, Puzzle, Rocket, ScrollText, UserRound } from "lucide-react";
import { Link, NavLink, useMatch } from "react-router";

import Avatar from "@shared/ui/Avatar";
import { cx } from "@shared/ui/cx";
import { initialOf } from "@shared/ui/names";

import { useOrganization, useOrganizations } from "../organizations/organizations";
import { deploymentPath, organizationPath, ROUTES, statutePaths } from "../routes";
import { roleLabel } from "../session/roles";
import { useSignOut, type Account } from "../session/session";
import FailureAlert from "../ui/FailureAlert";
import { useMenu } from "../ui/useMenu";

/** The open organization, and the menu to go to another one. */
function OrganizationSwitcher({ current }: { current: string }) {
	const { open, setOpen, box } = useMenu<HTMLDivElement>();
	const name = useOrganization(current).data?.name ?? "Organizzazione";
	const listed = useOrganizations().data?.pages.flatMap(page => page.items) ?? [];
	return (
		<div className="org-box" ref={box}>
			<button
				type="button"
				className="org-switcher"
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<span className="org-logo" data-initial={initialOf(name)} aria-hidden="true" />
				<span className="org-name">{name}</span>
				<ChevronDown size={15} className="caret" />
			</button>
			{open ? (
				<div className="org-menu" role="menu" onClick={() => setOpen(false)}>
					{listed
						.filter(({ id }) => id !== current)
						.map(({ id, name: other }) => (
							<Link key={id} role="menuitem" to={organizationPath(id)}>
								{other}
							</Link>
						))}
					<Link role="menuitem" to={ROUTES.organizations}>
						Tutte le organizzazioni
					</Link>
					<Link role="menuitem" to={ROUTES.newOrganization}>
						+ Nuova organizzazione
					</Link>
				</div>
			) : null}
		</div>
	);
}

/** At the bottom: who is signed in, their account and the way out. */
function AccountBox({ account }: { account: Account }) {
	const signOut = useSignOut();
	return (
		<section className="me-box" aria-label="Il tuo account">
			<div className="me-who">
				<Avatar name={account.name} />
				<span className="me-text">
					<span className="me-name">{account.name}</span>
					<span className="me-role">{roleLabel(account.role)}</span>
				</span>
			</div>
			<FailureAlert failure={signOut.error} />
			<div className="me-actions">
				<NavLink to={ROUTES.account} className="me-link">
					<UserRound size={15} />
					Account
				</NavLink>
				<button
					type="button"
					className="me-link"
					disabled={signOut.isPending}
					onClick={() => signOut.mutate({ everywhere: false })}
				>
					<LogOut size={15} />
					Esci
				</button>
			</div>
		</section>
	);
}

interface Props {
	account: Account;
	/** On a phone the bar is a menu: whether it is open. */
	open: boolean;
}

export default function Sidebar({ account, open }: Props) {
	const current = useMatch({ path: ROUTES.organization, end: false })?.params.organizationId;
	return (
		<aside className={cx("sidebar", open && "open")}>
			{current ? <OrganizationSwitcher current={current} /> : null}
			<nav className="nav" aria-label="Sezioni">
				{current ? (
					<>
						<NavLink to={statutePaths(current).general}>
							<ScrollText size={15} />
							Statuto
						</NavLink>
						<NavLink to={deploymentPath(current)}>
							<Rocket size={15} />
							In funzione
						</NavLink>
					</>
				) : null}
				<NavLink to={ROUTES.organizations}>
					<Building2 size={15} />
					Organizzazioni
				</NavLink>
				<NavLink to={ROUTES.extensions}>
					<Puzzle size={15} />
					Estensioni
				</NavLink>
			</nav>
			<AccountBox account={account} />
		</aside>
	);
}
