import { useEffect } from "react";
import { Link, Outlet, useParams } from "react-router";

import EmptyState from "@shared/ui/EmptyState";

import { ApiFailure } from "../contract/client";
import { messageOf } from "../contract/messages";
import { ROUTES } from "../routes";
import QueryView from "../ui/QueryView";
import { lastOrganization, useOrganization, type Organization } from "./organizations";

// An address with something that is not an id is refused as a request: to the reader it is an organization that is not there.
const ABSENT = ["unknown_organization", "invalid_request"];

/** The pages of one organization, which get it from `useOutletContext`. */
export default function OrganizationLayout() {
	const { organizationId = "" } = useParams();
	const organization = useOrganization(organizationId);
	const { error } = organization;
	const absent = error instanceof ApiFailure && ABSENT.includes(error.code);
	const found = organization.isSuccess;

	useEffect(() => {
		if (found) lastOrganization.remember(organizationId);
		else if (absent) lastOrganization.forget();
	}, [found, absent, organizationId]);

	if (absent)
		return (
			<EmptyState
				title={messageOf(new ApiFailure("unknown_organization", ""))}
				action={<Link to={ROUTES.organizations}>Tutte le organizzazioni</Link>}
			/>
		);
	return (
		<QueryView query={organization}>
			{data => <Outlet context={data satisfies Organization} />}
		</QueryView>
	);
}
