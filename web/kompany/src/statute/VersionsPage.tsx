import { History } from "lucide-react";
import { Link, useOutletContext } from "react-router";

import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";

import type { Organization } from "../organizations/organizations";
import { statutePaths, versionPaths } from "../routes";
import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import PagedRows from "../ui/PagedRows";
import QueryView from "../ui/QueryView";
import { useVersions } from "./statute";

export default function VersionsPage() {
	const { id } = useOutletContext<Organization>();
	const versions = useVersions(id);
	return (
		<Page title="Versioni dello statuto" action={<Link to={statutePaths(id).general}>Statuto</Link>}>
			<QueryView query={versions}>
				{({ pages }) =>
					pages[0].items.length === 0 ? (
						<EmptyState icon={History} title="Nessuna versione approvata" />
					) : (
						<Card>
							<PagedRows
								query={versions}
								keyOf={({ version }) => String(version)}
								row={({ version, approved_at, reason }) => (
									<Link className="k-row" to={versionPaths(id, version).general}>
										<span className="k-row-main">
											<span className="k-row-title">Versione {version}</span>
											{reason ? <span className="text">{reason}</span> : null}
										</span>
										<span className="hint">Approvata il {formatMoment(approved_at)}</span>
									</Link>
								)}
							/>
						</Card>
					)
				}
			</QueryView>
		</Page>
	);
}
