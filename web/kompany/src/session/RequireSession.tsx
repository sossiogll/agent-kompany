import { Navigate, Outlet, useLocation } from "react-router";

import { ROUTES } from "../routes";
import QueryView from "../ui/QueryView";
import { useAccount } from "./session";
import type { SignInState } from "./SignInPage";

/** The pages behind it are for who is signed in: anybody else signs in first and then comes back. */
export default function RequireSession() {
	const account = useAccount();
	const { pathname, search } = useLocation();
	return (
		<QueryView query={account}>
			{found =>
				found ? (
					<Outlet />
				) : (
					<Navigate to={ROUTES.signIn} replace state={{ from: pathname + search } satisfies SignInState} />
				)
			}
		</QueryView>
	);
}
