import { useOutletContext } from "react-router";

import Card from "@shared/ui/Card";
import Section from "@shared/ui/Section";

import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import type { Organization } from "./organizations";

export default function OrganizationPage() {
	const organization = useOutletContext<Organization>();
	return (
		<Page title={organization.name}>
			<Card className="sections">
				<Section title="Creata il">{formatMoment(organization.created_at)}</Section>
				<Section title="Statuto" hint="Agenti, fasi, strumenti, obiettivi e budget.">
					{organization.statute_version === null
						? "Non ancora scritto."
						: `Versione ${organization.statute_version}.`}
				</Section>
				<Section title="Identificativo">
					<span className="mono">{organization.id}</span>
				</Section>
			</Card>
		</Page>
	);
}
