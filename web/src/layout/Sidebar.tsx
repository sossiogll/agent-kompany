import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import {
	Brain,
	Building2,
	ChevronDown,
	createLucideIcon,
	FolderOpen,
	LayoutDashboard,
	LogOut,
	Megaphone,
	Settings,
	UserRound,
	Users
} from "lucide-react";

import {
	agentPage,
	canDo,
	logout,
	roleIn,
	ruoloLabel,
	STATE_LABELS,
	useAzienda,
	type Agent,
	type Me,
	type Org
} from "../api";
import { Minutes } from "../components/AgentStatus";
import Avatar from "../ui/Avatar";
import { cx } from "../ui/cx";
import { initialOf } from "../ui/names";
import StatusDot from "../ui/StatusDot";
import { useSquad } from "./useSquad";
import { isDipendentiPath, SETTINGS_PAGES, settingsHome } from "./SectionTabs";

interface Props {
	orgId: string;
	orgs: Org[];
	me: Me;
	// Sul telefono: il menu a scomparsa è aperto.
	open: boolean;
	// Un link scelto: il menu a scomparsa si chiude, anche se la pagina è la stessa.
	onNavigate: () => void;
}

const at = (orgId: string, page: string) => `/o/${encodeURIComponent(orgId)}/${page}`;

// L'icona di Tasks della bozza: due colonne, la seconda più corta.
const Board = createLucideIcon("board", [
	["rect", { x: "3", y: "3", width: "7", height: "18", rx: "1", key: "left" }],
	["rect", { x: "14", y: "3", width: "7", height: "11", rx: "1", key: "right" }]
]);

/** «Al lavoro · 6 min», «Libero», «Aspetta te», «In coda», «In pausa», «Disattivato». */
function SquadState({ agent }: { agent: Agent }) {
	if (agent.stato === "al-lavoro" && agent.lavoro)
		return (
			<>
				{STATE_LABELS["al-lavoro"]} · <Minutes from={agent.lavoro.since} />
			</>
		);
	return <>{STATE_LABELS[agent.stato] ?? agent.stato}</>;
}

/**
 * La squadra: un agente per riga, con avatar, pallino dello stato e ruolo (lo
 * stato a parole solo se il ruolo manca); porta al suo dettaglio.
 */
function Squad({ orgId, agents }: { orgId: string; agents: Agent[] }) {
	return (
		<section className="squad" data-testid="squad" aria-labelledby="squad-label">
			<h2 className="squad-label" id="squad-label">
				Squadra
			</h2>
			{agents.length === 0 ? (
				<p className="squad-empty">Nessun agente</p>
			) : (
				<ul className="squad-list">
					{agents.map(agent => (
						<li key={agent.nome}>
							<NavLink
								className={cx("squad-row", !agent.attivo && "off")}
								data-testid="squad-row"
								to={agentPage(orgId, agent.nome)}
							>
								<Avatar name={agent.nome} state={agent.stato} />
								<span className="squad-text">
									<span className="squad-name">{agent.nome}</span>
									{agent.ruolo ? (
										<>
											<span
												className="squad-state"
												data-testid="squad-role"
												title={agent.ruolo}
											>
												{agent.ruolo}
											</span>
											{/* Lo stato lo dice il pallino; a voce, il testo. */}
											<span className="sr-only">
												<SquadState agent={agent} />
											</span>
										</>
									) : (
										<span className="squad-state">
											<SquadState agent={agent} />
										</span>
									)}
								</span>
							</NavLink>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** In fondo: chi sei, il tuo ruolo nell'organizzazione aperta, Account ed Esci. */
function MeBox({ me, orgId }: { me: Me; orgId: string }) {
	const navigate = useNavigate();
	const ruolo = roleIn(me, orgId);
	const label = me.utente.proprietario ? "Proprietario" : ruolo ? ruoloLabel(ruolo) : "";
	return (
		<section className="me-box" data-testid="me-box" aria-label="Il tuo account">
			<div className="me-who">
				<Avatar name={me.utente.nome} />
				<span className="me-text">
					<span className="me-name" data-testid="me-name">
						{me.utente.nome}
					</span>
					{label ? (
						<span className="me-role" data-testid="me-role">
							{label}
						</span>
					) : null}
				</span>
			</div>
			<div className="me-actions">
				<NavLink to="/account" className="me-link" data-testid="nav-account">
					<UserRound size={15} />
					Account
				</NavLink>
				<button
					type="button"
					className="me-link"
					data-testid="logout"
					onClick={async () => {
						await logout();
						navigate("/entra");
					}}
				>
					<LogOut size={15} />
					Esci
				</button>
			</div>
		</section>
	);
}

export default function Sidebar({ orgId, orgs, me, open, onNavigate }: Props) {
	const [menu, setMenu] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	const location = useLocation();
	const admin = canDo(roleIn(me, orgId), "amministratore");
	const org = orgs.find(o => o.id === orgId);
	const name = org?.name ?? (orgId || "Nessuna organizzazione");
	const { agents, waiting } = useSquad(orgId);
	const { azienda } = useAzienda(orgId);

	useEffect(() => setMenu(false), [location.pathname]);

	// Il menu delle organizzazioni si chiude con un clic fuori o con Esc.
	useEffect(() => {
		if (!menu) return;
		const onClick = (event: MouseEvent) => {
			if (!box.current?.contains(event.target as Node)) setMenu(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setMenu(false);
		};
		document.addEventListener("mousedown", onClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [menu]);

	return (
		<aside
			className={open ? "sidebar open" : "sidebar"}
			data-testid="sidebar"
			onClick={event => {
				if ((event.target as HTMLElement).closest("a")) {
					setMenu(false);
					onNavigate();
				}
			}}
		>
			<div className="org-box" ref={box}>
				<button
					type="button"
					className="org-switcher"
					data-testid="org-switcher"
					aria-haspopup="menu"
					aria-expanded={menu}
					onClick={() => setMenu(value => !value)}
				>
					{/* L'iniziale è nel ::before: il testo del pulsante resta il nome. */}
					<span className="org-logo" data-initial={initialOf(name)} aria-hidden="true" />
					<span className="org-name">{name}</span>
					<ChevronDown size={15} className="caret" />
				</button>
				{menu ? (
					<div className="org-menu" data-testid="org-menu" role="menu">
						{orgs
							.filter(o => o.id !== orgId)
							.map(o => (
								<Link key={o.id} role="menuitem" to={at(o.id, "tasks")}>
									{o.name}
								</Link>
							))}
						{me.utente.proprietario ? (
							<Link role="menuitem" to="/orgs/new">
								+ Nuova organizzazione
							</Link>
						) : null}
						{orgId && admin ? (
							<Link role="menuitem" to={at(orgId, "settings")}>
								Impostazioni
							</Link>
						) : null}
						{!admin && orgs.every(o => o.id === orgId) ? (
							<p className="org-menu-empty">Nessun'altra organizzazione</p>
						) : null}
					</div>
				) : null}
			</div>
			{/* Fuori da .org-box: il menu delle organizzazioni si apre sotto il nome. */}
			{azienda?.pausa ? (
				<p className="org-pausa" data-testid="sidebar-pausa">
					<StatusDot state="in-pausa" />
					In pausa
				</p>
			) : null}
			{/* Senza organizzazioni (la prima si sta creando) non c'è dove andare. */}
			{orgId ? (
				<nav className="nav" aria-label="Sezioni">
					<NavLink to={at(orgId, "dashboard")} data-testid="nav-dashboard">
						<LayoutDashboard size={15} />
						Dashboard
					</NavLink>
					<NavLink to={at(orgId, "tasks")} data-testid="nav-tasks">
						<Board size={15} />
						Tasks
						{waiting > 0 ? (
							<>
								<span className="nav-count" data-testid="nav-tasks-count">
									{waiting}
								</span>
								<span className="sr-only"> da confermare</span>
							</>
						) : null}
					</NavLink>
					<NavLink to={at(orgId, "ufficio")} data-testid="nav-ufficio">
						<Building2 size={15} />
						Ufficio
					</NavLink>
					{/* Le viste delle note e la pagina di ogni nota. */}
					<NavLink to={at(orgId, "cervello")} data-testid="nav-cervello">
						<Brain size={15} />
						Cervello
					</NavLink>
					{/* Elenco, organigramma, dettaglio e modulo: tutto sotto Dipendenti. */}
					<NavLink
						to={at(orgId, "agents")}
						data-testid="nav-agents"
						className={() => (isDipendentiPath(orgId, location.pathname) ? "active" : "")}
					>
						<Users size={15} />
						Dipendenti
					</NavLink>
					{/* L'archivio e la pagina di ogni documento. */}
					<NavLink to={at(orgId, "documenti")} data-testid="nav-documenti">
						<FolderOpen size={15} />
						Documenti
					</NavLink>
					{/* Elenco per campagna, calendario e la scheda di ogni uscita. */}
					<NavLink to={at(orgId, "pubblicazioni")} data-testid="nav-pubblicazioni">
						<Megaphone size={15} />
						Pubblicazioni
					</NavLink>
					{/* Generali, Azienda e Persone: le schede di Impostazioni. Chi non
					    amministra ci trova solo l'Azienda. */}
					<NavLink
						to={settingsHome(orgId, admin)}
						data-testid="nav-settings"
						className={() =>
							SETTINGS_PAGES.some(page => location.pathname === at(orgId, page))
								? "active"
								: ""
						}
					>
						<Settings size={15} />
						Impostazioni
					</NavLink>
				</nav>
			) : null}
			{orgId && agents ? <Squad orgId={orgId} agents={agents} /> : null}
			<MeBox me={me} orgId={orgId} />
		</aside>
	);
}
