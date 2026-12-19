import { Navigate, Outlet, Route, Routes } from "react-router";

import DeploymentPage from "./deployment/DeploymentPage";
import CatalogPage from "./extensions/CatalogPage";
import ExtensionPage from "./extensions/ExtensionPage";
import RegisterExtensionPage from "./extensions/RegisterExtensionPage";
import HomePage from "./organizations/HomePage";
import NewOrganizationPage from "./organizations/NewOrganizationPage";
import OrganizationLayout from "./organizations/OrganizationLayout";
import OrganizationPage from "./organizations/OrganizationPage";
import OrganizationsPage from "./organizations/OrganizationsPage";
import { PART_ROUTES, ROUTES } from "./routes";
import AccountPage from "./session/AccountPage";
import RequireSession from "./session/RequireSession";
import SetupPage from "./session/SetupPage";
import SignInPage from "./session/SignInPage";
import Shell from "./shell/Shell";
import AgentPage from "./statute/AgentPage";
import AgentsPage from "./statute/AgentsPage";
import { DraftsProvider } from "./statute/drafts";
import GeneralPage from "./statute/GeneralPage";
import GoalsPage from "./statute/GoalsPage";
import PhasesPage from "./statute/PhasesPage";
import StatuteLayout from "./statute/StatuteLayout";
import ToolsPage from "./statute/ToolsPage";
import VersionLayout from "./statute/VersionLayout";
import VersionsPage from "./statute/VersionsPage";

/** The parts of a statute: the same pages write the draft and show an approved version. */
const STATUTE_PARTS = (
	<>
		<Route index element={<GeneralPage />} />
		<Route path={PART_ROUTES.goals} element={<GoalsPage />} />
		<Route path={PART_ROUTES.phases} element={<PhasesPage />} />
		<Route path={PART_ROUTES.agents} element={<AgentsPage />} />
		<Route path={PART_ROUTES.agent} element={<AgentPage />} />
		<Route path={PART_ROUTES.tools} element={<ToolsPage />} />
	</>
);

/** Under the session, so that what is being written ends with it. */
const Drafts = () => (
	<DraftsProvider>
		<Outlet />
	</DraftsProvider>
);

export default function App() {
	return (
		<Routes>
			<Route path={ROUTES.signIn} element={<SignInPage />} />
			<Route path={ROUTES.setup} element={<SetupPage />} />
			<Route element={<RequireSession />}>
				<Route element={<Drafts />}>
					<Route path={ROUTES.home} element={<HomePage />} />
					<Route element={<Shell />}>
						<Route path={ROUTES.organizations} element={<OrganizationsPage />} />
						<Route path={ROUTES.newOrganization} element={<NewOrganizationPage />} />
						<Route path={ROUTES.extensions} element={<CatalogPage />} />
						<Route path={ROUTES.registerExtension} element={<RegisterExtensionPage />} />
						<Route path={ROUTES.extension} element={<ExtensionPage />} />
						<Route path={ROUTES.account} element={<AccountPage />} />
						<Route path={ROUTES.organization} element={<OrganizationLayout />}>
							<Route index element={<OrganizationPage />} />
							<Route path={ROUTES.deployment} element={<DeploymentPage />} />
							<Route path={ROUTES.statute} element={<StatuteLayout />}>
								{STATUTE_PARTS}
							</Route>
							<Route path={ROUTES.versions} element={<VersionsPage />} />
							<Route path={ROUTES.version} element={<VersionLayout />}>
								{STATUTE_PARTS}
							</Route>
						</Route>
					</Route>
				</Route>
			</Route>
			<Route path="*" element={<Navigate to={ROUTES.home} replace />} />
		</Routes>
	);
}
