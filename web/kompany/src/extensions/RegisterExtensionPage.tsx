import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import Card from "@shared/ui/Card";
import SaveBar from "@shared/ui/SaveBar";
import Section from "@shared/ui/Section";

import { extensionPath } from "../routes";
import Page from "../shell/Page";
import FailureAlert from "../ui/FailureAlert";
import type { ExtensionState } from "./ExtensionPage";
import { useRegisterExtension, type Manifest } from "./extensions";

export default function RegisterExtensionPage() {
	const register = useRegisterExtension();
	const navigate = useNavigate();
	const [text, setText] = useState("");
	const [unreadable, setUnreadable] = useState("");

	function submit(event: FormEvent) {
		event.preventDefault();
		setUnreadable("");
		register.reset();
		let manifest: Manifest;
		try {
			// Only its syntax is read here: whether it is a manifest is for the core to say.
			manifest = JSON.parse(text);
		} catch (failure) {
			setUnreadable(`Il testo non è JSON: ${(failure as Error).message}`);
			return;
		}
		register.mutate(manifest, {
			onSuccess: ({ registered, created }) =>
				navigate(extensionPath(registered.manifest.name, registered.manifest.version), {
					state: { outcome: created ? "created" : "already-there" } satisfies ExtensionState
				})
		});
	}

	return (
		<Page title="Registra una versione">
			<form className="sections-form" onSubmit={submit}>
				{unreadable ? (
					<p className="alert form-alert" role="alert">
						{unreadable}
					</p>
				) : null}
				<FailureAlert failure={register.error} />
				<Card className="sections">
					<Section
						title="Manifest"
						hint="Dice l'immagine, gli strumenti, i siti da raggiungere e i limiti. Non deve contenere segreti: delle credenziali si scrive solo il nome."
					>
						<input
							type="file"
							accept="application/json,.json"
							aria-label="Leggi il manifest da un file"
							onChange={async event => {
								const file = event.target.files?.[0];
								if (file) setText(await file.text());
							}}
						/>
						<textarea
							className="field mono"
							aria-label="Testo del manifest"
							rows={20}
							required
							spellCheck={false}
							value={text}
							onChange={event => setText(event.target.value)}
						/>
					</Section>
				</Card>
				<SaveBar submitLabel="Registra" submitDisabled={register.isPending || !text.trim()} />
			</form>
		</Page>
	);
}
