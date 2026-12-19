import { Navigate } from "react-router";

import { organizationPath, ROUTES } from "../routes";
import { lastOrganization } from "./organizations";

/** The app starts from the organization that was open last, otherwise from their list. */
export default function HomePage() {
	const last = lastOrganization.read();
	return <Navigate to={last ? organizationPath(last) : ROUTES.organizations} replace />;
}
