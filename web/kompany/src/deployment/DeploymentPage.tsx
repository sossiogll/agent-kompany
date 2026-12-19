import { Rocket } from "lucide-react";
import { Link, useOutletContext } from "react-router";

import EmptyState from "@shared/ui/EmptyState";

import type { Organization } from "../organizations/organizations";
import { statutePaths } from "../routes";
import Page from "../shell/Page";
import QueryView from "../ui/QueryView";
import { useDeployments } from "./deployment";
import DeploymentCard from "./DeploymentCard";

/** What the agents run now and, when it is another one, the latest approved version on its way. */
export default function DeploymentPage() {
	const { id } = useOutletContext<Organization>();
	const deployments = useDeployments(id);
	return (
		<Page title="In funzione">
			<QueryView query={deployments}>
				{({ latest, in_force }) => {
					if (!latest)
						return (
							<EmptyState
								icon={Rocket}
								title="Nessuno statuto approvato"
								action={<Link to={statutePaths(id).general}>Scrivi lo statuto</Link>}
							/>
						);
					const arrived = in_force?.version === latest.version;
					return (
						<>
							{arrived ? null : <DeploymentCard organization={id} title="Ultima approvata" deployment={latest} />}
							{in_force ? (
								<DeploymentCard organization={id} title="Ciò che gli agenti eseguono" deployment={in_force} />
							) : (
								<p className="hint">Nessuna versione è ancora in funzione: gli agenti non lavorano.</p>
							)}
						</>
					);
				}}
			</QueryView>
		</Page>
	);
}
