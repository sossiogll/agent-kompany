import { Navigate, Route, Routes } from "react-router";

import CatalogPage from "./extensions/CatalogPage";
import ExtensionPage from "./extensions/ExtensionPage";
import RegisterExtensionPage from "./extensions/RegisterExtensionPage";
import HomePage from "./organizations/HomePage";
import NewOrganizationPage from "./organizations/NewOrganizationPage";
import OrganizationLayout from "./organizations/OrganizationLayout";
import OrganizationPage from "./organizations/OrganizationPage";
import OrganizationsPage from "./organizations/OrganizationsPage";
import { ROUTES } from "./routes";
import AccountPage from "./session/AccountPage";
import RequireSession from "./session/RequireSession";
import SetupPage from "./session/SetupPage";
import SignInPage from "./session/SignInPage";
import Shell from "./shell/Shell";

export default function App() {
	return (
		<Routes>
			<Route path={ROUTES.signIn} element={<SignInPage />} />
			<Route path={ROUTES.setup} element={<SetupPage />} />
			<Route element={<RequireSession />}>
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
					</Route>
				</Route>
			</Route>
			<Route path="*" element={<Navigate to={ROUTES.home} replace />} />
		</Routes>
	);
}
