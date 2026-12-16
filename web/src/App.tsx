import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { LogOut, Menu } from "lucide-react";

import {
	api,
	canDo,
	clearUnauthorized,
	lastOrg,
	logout,
	rememberOrg,
	roleIn,
	useEvents,
	useMe,
	useUnauthorized,
	type LayoutContext,
	type Org,
	type Ruolo
} from "./api";
import Sidebar from "./layout/Sidebar";
import AccountPage from "./pages/AccountPage";
import AgentFormPage from "./pages/AgentFormPage";
import AgentPage from "./pages/AgentPage";
import AgentsPage from "./pages/AgentsPage";
import AiPage from "./pages/AiPage";
import CalendarioPage from "./pages/CalendarioPage";
import CervelloPage from "./pages/CervelloPage";
import CompanyPage from "./pages/CompanyPage";
import DashboardPage from "./pages/DashboardPage";
import DocumentiPage from "./pages/DocumentiPage";
import DocumentoPage from "./pages/DocumentoPage";
import InvitePage from "./pages/InvitePage";
import LoginPage from "./pages/LoginPage";
import NewOrgPage from "./pages/NewOrgPage";
import NotaPage from "./pages/NotaPage";
import OrganigrammaPage from "./pages/OrganigrammaPage";
import OrgSettingsPage from "./pages/OrgSettingsPage";
import PeoplePage from "./pages/PeoplePage";
import PubblicazioniPage from "./pages/PubblicazioniPage";
import SetupPage from "./pages/SetupPage";
import TaskPage from "./pages/TaskPage";
import TasksPage from "./pages/TasksPage";
import UscitaPage from "./pages/UscitaPage";
import Button from "./ui/Button";
import ErrorState from "./ui/ErrorState";
import Loading from "./ui/Loading";
import { initialOf } from "./ui/names";

// L'ufficio porta con sé three.js: si scarica solo quando lo si apre.
const OfficePage = lazy(() => import("./pages/OfficePage"));

const PERMESSI = "Non hai i permessi per questa azione";
const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/** Le organizzazioni, ricaricate quando cambiano. */
function useOrgs() {
	const [orgs, setOrgs] = useState<Org[] | null>(null);
	const [error, setError] = useState("");
	const load = useCallback(async () => {
		try {
			setOrgs(await api<Org[]>("GET", "/api/orgs"));
			setError("");
		} catch (failure) {
			// Senza sessione l'app va ad «Accedi»: nessun messaggio nel frattempo.
			if ((failure as { status?: number }).status !== 401) setError(OFFLINE);
		}
	}, []);
	useEffect(() => {
		load();
	}, [load]);
	useEvents(event => {
		if (event.type === "org" || event.type === "reconnect") load();
	});
	return { orgs, error, load };
}

/** Chi non è in nessuna organizzazione: aspetta un invito. */
function NoOrgs() {
	const navigate = useNavigate();
	return (
		<main className="auth" data-testid="no-orgs">
			<section className="box auth-box">
				<h1 className="auth-title">Nessuna organizzazione</h1>
				<p className="auth-text">
					Non fai ancora parte di nessuna organizzazione. Chiedi un invito a chi la amministra.
				</p>
				<Button
					variant="secondary"
					icon={LogOut}
					onClick={async () => {
						await logout();
						navigate("/entra");
					}}
				>
					Esci
				</Button>
			</section>
		</main>
	);
}

/** `/`: l'ultima organizzazione usata, altrimenti la prima. */
function Home() {
	const { orgs, error } = useOrgs();
	const me = useMe();
	if (error) return <p className="alert page-alert">{error}</p>;
	if (!orgs || !me) return null;
	if (orgs.length === 0)
		return me.utente.proprietario ? <Navigate to="/orgs/new" replace /> : <NoOrgs />;
	const last = lastOrg();
	const org = orgs.find(o => o.id === last) ?? orgs[0];
	return <Navigate to={`/o/${encodeURIComponent(org.id)}/tasks`} replace />;
}

function Layout() {
	const { orgId } = useParams();
	const { orgs, error, load } = useOrgs();
	const [menuOpen, setMenuOpen] = useState(false);
	const location = useLocation();
	const me = useMe();
	// Fuori da un'organizzazione (Account, nuova organizzazione) la sidebar
	// mostra l'ultima aperta, se l'utente ne fa ancora parte.
	const last = lastOrg();
	const current =
		orgId ?? (last && orgs?.some(o => o.id === last) ? last : (orgs?.[0]?.id ?? ""));
	const org = orgs?.find(o => o.id === current);

	useEffect(() => {
		if (orgId) rememberOrg(orgId);
	}, [orgId]);

	// Sul telefono il menu si chiude quando si cambia pagina.
	useEffect(() => setMenuOpen(false), [location.pathname]);

	// Un'organizzazione che non è (più) tua: si torna alla prima che hai.
	// Anche quando lo dicono solo i ruoli (riletti dopo un 403 o alla
	// riconnessione), prima che l'elenco delle organizzazioni si aggiorni.
	const gone =
		orgId !== undefined &&
		((orgs !== null && !orgs.some(o => o.id === orgId)) ||
			(me !== null && !me.utente.proprietario && !Object.hasOwn(me.ruoli, orgId)));
	if (gone) return <Navigate to="/" replace />;

	return (
		<div className="shell">
			<header className="topbar">
				<button
					type="button"
					className="menu-button"
					data-testid="menu-button"
					aria-label="Menu"
					aria-expanded={menuOpen}
					onClick={() => setMenuOpen(open => !open)}
				>
					<Menu size={20} />
				</button>
				{org ? (
					<span
						className="org-logo"
						data-initial={initialOf(org.name)}
						aria-hidden="true"
					/>
				) : null}
				<span className="topbar-org">{org?.name ?? ""}</span>
			</header>
			{menuOpen ? (
				<div className="backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)} />
			) : null}
			{me ? (
				<Sidebar
					orgId={current}
					orgs={orgs ?? []}
					me={me}
					open={menuOpen}
					onNavigate={() => setMenuOpen(false)}
				/>
			) : null}
			<main className="content">
				{error ? <p className="alert">{error}</p> : null}
				{/* Le pagine sanno già chi sei: niente comandi che poi spariscono. */}
				{me ? <Outlet context={{ reloadOrgs: load } satisfies LayoutContext} /> : <Loading />}
			</main>
		</div>
	);
}

/**
 * Una pagina che il ruolo non permette: il messaggio al posto del modulo
 * (l'API la rifiuterebbe comunque). `livello` "proprietario" vale solo per lui.
 */
function Requires({ livello, children }: { livello: Ruolo | "proprietario"; children: ReactNode }) {
	const { orgId = "" } = useParams();
	const me = useMe();
	const allowed =
		livello === "proprietario"
			? Boolean(me?.utente.proprietario)
			: canDo(roleIn(me, orgId), livello);
	if (!me) return <Loading />;
	if (!allowed)
		return (
			<section className="page">
				<ErrorState message={PERMESSI} data-testid="no-permission" />
			</section>
		);
	return children;
}

// Le pagine che si aprono senza sessione.
const PUBLIC = /^\/(entra|crea-proprietario|invito\/)/;

/** Un 401 porta ad «Accedi», e dopo l'accesso si torna dov'eri. */
function useLoginRedirect() {
	const unauthorized = useUnauthorized();
	const navigate = useNavigate();
	const { pathname, search } = useLocation();
	useEffect(() => {
		if (!unauthorized) return;
		clearUnauthorized();
		if (PUBLIC.test(pathname)) return;
		const here = pathname + search;
		navigate(here === "/" ? "/entra" : `/entra?dopo=${encodeURIComponent(here)}`, {
			replace: true
		});
	}, [unauthorized, pathname, search, navigate]);
}

export default function App() {
	useLoginRedirect();
	return (
		<Routes>
			<Route path="/entra" element={<LoginPage />} />
			<Route path="/crea-proprietario" element={<SetupPage />} />
			<Route path="/invito/:token" element={<InvitePage />} />
			<Route path="/" element={<Home />} />
			<Route element={<Layout />}>
				<Route path="/o/:orgId/dashboard" element={<DashboardPage />} />
				<Route
					path="/o/:orgId/ufficio"
					element={
						<Suspense fallback={<Loading />}>
							<OfficePage />
						</Suspense>
					}
				/>
				<Route path="/o/:orgId/tasks" element={<TasksPage />} />
				<Route path="/o/:orgId/tasks/:id" element={<TaskPage />} />
				<Route path="/o/:orgId/agents" element={<AgentsPage />} />
				<Route path="/o/:orgId/agents/:nome" element={<AgentPage />} />
				<Route path="/o/:orgId/organigramma" element={<OrganigrammaPage />} />
				<Route path="/o/:orgId/documenti" element={<DocumentiPage />} />
				<Route path="/o/:orgId/documenti/:id" element={<DocumentoPage />} />
				<Route path="/o/:orgId/pubblicazioni" element={<PubblicazioniPage />} />
				<Route path="/o/:orgId/pubblicazioni/calendario" element={<CalendarioPage />} />
				<Route path="/o/:orgId/pubblicazioni/:id" element={<UscitaPage />} />
				<Route path="/o/:orgId/cervello" element={<CervelloPage />} />
				<Route path="/o/:orgId/cervello/:id" element={<NotaPage />} />
				<Route
					path="/o/:orgId/agents/:nome/edit"
					element={
						<Requires livello="amministratore">
							<AgentFormPage />
						</Requires>
					}
				/>
				<Route
					path="/o/:orgId/new-agent"
					element={
						<Requires livello="amministratore">
							<AgentFormPage />
						</Requires>
					}
				/>
				<Route path="/o/:orgId/azienda" element={<CompanyPage />} />
				<Route
					path="/o/:orgId/settings"
					element={
						<Requires livello="amministratore">
							<OrgSettingsPage />
						</Requires>
					}
				/>
				<Route
					path="/o/:orgId/persone"
					element={
						<Requires livello="amministratore">
							<PeoplePage />
						</Requires>
					}
				/>
				<Route
					path="/o/:orgId/ai"
					element={
						<Requires livello="amministratore">
							<AiPage />
						</Requires>
					}
				/>
				<Route
					path="/orgs/new"
					element={
						<Requires livello="proprietario">
							<NewOrgPage />
						</Requires>
					}
				/>
				<Route path="/account" element={<AccountPage />} />
			</Route>
			<Route path="*" element={<Navigate to="/" replace />} />
		</Routes>
	);
}
