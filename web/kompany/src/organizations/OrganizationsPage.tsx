import { Building2, Plus } from "lucide-react";
import { Link } from "react-router";

import Button from "@shared/ui/Button";
import Card from "@shared/ui/Card";
import Chip from "@shared/ui/Chip";
import EmptyState from "@shared/ui/EmptyState";

import { organizationPath, ROUTES } from "../routes";
import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import QueryView from "../ui/QueryView";
import { useOrganizations, type Organization } from "./organizations";

function Row({ organization }: { organization: Organization }) {
	const version = organization.statute_version;
	return (
		<li>
			<Link className="k-row" to={organizationPath(organization.id)}>
				<span className="k-row-main">
					<span className="k-row-title">{organization.name}</span>
					<span className="hint">Creata il {formatMoment(organization.created_at)}</span>
				</span>
				<Chip tone={version === null ? "warn" : "neutral"}>
					{version === null ? "Senza statuto" : `Statuto, versione ${version}`}
				</Chip>
			</Link>
		</li>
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
				{({ pages }) => {
					const found = pages.flatMap(page => page.items);
					if (found.length === 0)
						return (
							<EmptyState icon={Building2} title="Nessuna organizzazione">
								Creane una per scriverne lo statuto.
							</EmptyState>
						);
					return (
						<Card>
							<ul className="k-rows">
								{found.map(organization => (
									<Row key={organization.id} organization={organization} />
								))}
							</ul>
							{organizations.hasNextPage ? (
								<Button
									variant="secondary"
									disabled={organizations.isFetchingNextPage}
									onClick={() => organizations.fetchNextPage()}
								>
									Mostra altre
								</Button>
							) : null}
						</Card>
					);
				}}
			</QueryView>
		</Page>
	);
}
