import { Link, Outlet, useOutletContext, useParams } from "react-router";

import type { Organization } from "../organizations/organizations";
import { versionPaths, versionsPath } from "../routes";
import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import QueryView from "../ui/QueryView";
import { OpenStatuteProvider } from "./drafts";
import PartTabs from "./PartTabs";
import { useVersion } from "./statute";

const nothing = () => {};

/** An approved version in the pages of the draft, where nothing can be changed. */
export default function VersionLayout() {
	const { id } = useOutletContext<Organization>();
	const version = Number(useParams().version);
	const approved = useVersion(id, version);
	const paths = versionPaths(id, version);
	return (
		<Page
			title={`Statuto, versione ${version}`}
			action={<Link to={versionsPath(id)}>Tutte le versioni</Link>}
		>
			<QueryView query={approved}>
				{({ document, approved_at, reason }) => (
					<OpenStatuteProvider value={{ document, paths, readOnly: true, update: nothing }}>
						<p className="hint">
							Approvata il {formatMoment(approved_at)}
							{reason ? `: ${reason}` : "."}
						</p>
						<PartTabs paths={paths} />
						<fieldset className="k-read" disabled>
							<Outlet />
						</fieldset>
					</OpenStatuteProvider>
				)}
			</QueryView>
		</Page>
	);
}
