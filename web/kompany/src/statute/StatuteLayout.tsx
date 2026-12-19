import { Fragment, useState, type FormEvent } from "react";
import { Link, Outlet, useOutletContext } from "react-router";

import Button from "@shared/ui/Button";
import SaveBar from "@shared/ui/SaveBar";

import type { Organization } from "../organizations/organizations";
import { deploymentPath, statutePaths, versionsPath } from "../routes";
import Page from "../shell/Page";
import QueryView from "../ui/QueryView";
import { OpenStatuteProvider, useDraftOf, type OrganizationDraft } from "./drafts";
import PartTabs from "./PartTabs";
import ReviewDialog from "./ReviewDialog";
import { usePreview } from "./statute";
import StatuteFailure from "./StatuteFailure";

interface Props {
	organization: string;
	draft: OrganizationDraft;
}

/** The draft with its bar: nothing is saved before the core has said what would change and the person has confirmed. */
function Editor({ organization, draft }: Props) {
	const preview = usePreview(organization);
	const [saved, setSaved] = useState<number | null>(null);
	// The fields that keep what is being typed start again from the document when the draft is thrown away.
	const [discards, setDiscards] = useState(0);

	function discard() {
		preview.reset();
		draft.discard();
		setDiscards(count => count + 1);
	}

	function review(event: FormEvent) {
		event.preventDefault();
		setSaved(null);
		preview.mutate(draft.document);
	}

	return (
		<OpenStatuteProvider value={{ ...draft, paths: statutePaths(organization), readOnly: false }}>
			{draft.version === null ? (
				<p className="hint">L'organizzazione non ha ancora uno statuto: senza, nessun agente lavora.</p>
			) : null}
			{saved !== null ? (
				<p className="alert ok" role="status">
					Approvata la versione {saved}. <Link to={deploymentPath(organization)}>Segui la messa in funzione</Link>
				</p>
			) : null}
			{draft.stale ? (
				<div className="alert warn" role="alert">
					<p>
						Mentre scrivevi è stata approvata un'altra versione. Queste modifiche partono da quella di prima e non si
						possono più salvare.
					</p>
					<Button variant="secondary" onClick={discard}>
						Scarta le modifiche e riparti dall'ultima
					</Button>
				</div>
			) : null}
			<StatuteFailure failure={preview.error} documents={[draft.document, draft.base]} />
			<form className="sections-form" onSubmit={review}>
				<Fragment key={discards}>
					<Outlet />
				</Fragment>
				<SaveBar
					message={draft.changed ? "Modifiche non salvate" : "Nessuna modifica"}
					onReset={discard}
					resetDisabled={!draft.changed}
					submitLabel="Rivedi e salva"
					submitDisabled={!draft.changed || draft.stale || preview.isPending}
				/>
			</form>
			{preview.data ? (
				<ReviewDialog
					organization={organization}
					draft={draft}
					changes={preview.data}
					onClose={preview.reset}
					onSaved={version => {
						discard();
						setSaved(version);
					}}
				/>
			) : null}
		</OpenStatuteProvider>
	);
}

/** The statute of the open organization, in tabs that share one draft. */
export default function StatuteLayout() {
	const { id } = useOutletContext<Organization>();
	const { statute, draft } = useDraftOf(id);
	return (
		<Page title="Statuto" action={<Link to={versionsPath(id)}>Versioni approvate</Link>}>
			<PartTabs paths={statutePaths(id)} />
			<QueryView query={statute}>
				{() => (draft ? <Editor key={id} organization={id} draft={draft} /> : null)}
			</QueryView>
		</Page>
	);
}
