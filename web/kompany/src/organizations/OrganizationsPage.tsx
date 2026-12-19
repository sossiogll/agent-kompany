import { Building2, Plus } from "lucide-react";
import { Link } from "react-router";

import Card from "@shared/ui/Card";
import Chip from "@shared/ui/Chip";
import EmptyState from "@shared/ui/EmptyState";

import { organizationPath, ROUTES } from "../routes";
import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import PagedRows from "../ui/PagedRows";
import QueryView from "../ui/QueryView";
import { useOrganizations, type Organization } from "./organizations";

function Row({ organization }: { organization: Organization }) {
	const version = organization.statute_version;
	return (
		<Link className="k-row" to={organizationPath(organization.id)}>
			<span className="k-row-main">
				<span className="k-row-title">{organization.name}</span>
				<span className="hint">Creata il {formatMoment(organization.created_at)}</span>
			</span>
			<Chip tone={version === null ? "warn" : "neutral"}>
				{version === null ? "Senza statuto" : `Statuto, versione ${version}`}
			</Chip>
		</Link>
	);
}

export default function OrganizationsPage() {
	const organizations = useOrganizations();
	const create = (
		<Link className="btn" to={ROUTES.newOrganization}>
			<Plus size={15} />
			Nuova organizzazione
		</Link>
	);
	return (
		<Page title="Organizzazioni" action={create}>
			<QueryView query={organizations}>
				{({ pages }) =>
					pages[0].items.length === 0 ? (
						<EmptyState icon={Building2} title="Nessuna organizzazione">
							Creane una per scriverne lo statuto.
						</EmptyState>
					) : (
						<Card>
							<PagedRows
								query={organizations}
								keyOf={({ id }) => id}
								row={organization => <Row organization={organization} />}
							/>
						</Card>
					)
				}
			</QueryView>
		</Page>
	);
}
