import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import Card from "@shared/ui/Card";
import SaveBar from "@shared/ui/SaveBar";
import Section from "@shared/ui/Section";

import { organizationPath } from "../routes";
import Page from "../shell/Page";
import FailureAlert from "../ui/FailureAlert";
import { useCreateOrganization } from "./organizations";

export default function NewOrganizationPage() {
	const create = useCreateOrganization();
	const navigate = useNavigate();
	const [name, setName] = useState("");

	function submit(event: FormEvent) {
		event.preventDefault();
		create.mutate(name.trim(), { onSuccess: created => navigate(organizationPath(created.id)) });
	}

	return (
		<Page title="Nuova organizzazione">
			<form className="sections-form" onSubmit={submit}>
				<FailureAlert failure={create.error} />
				<Card className="sections">
					<Section
						title="Nome"
						hint="Agenti, fasi, strumenti e budget si scrivono dopo, nel suo statuto."
					>
						<input
							className="field"
							aria-label="Nome"
							required
							value={name}
							onChange={event => setName(event.target.value)}
						/>
					</Section>
				</Card>
				<SaveBar submitLabel="Crea organizzazione" submitDisabled={create.isPending || !name.trim()} />
			</form>
		</Page>
	);
}
