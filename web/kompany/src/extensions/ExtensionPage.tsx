import { useLocation, useParams } from "react-router";

import Card from "@shared/ui/Card";
import Chip from "@shared/ui/Chip";
import Section from "@shared/ui/Section";

import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import QueryView from "../ui/QueryView";
import { useExtension, type Manifest, type RegisteredExtension } from "./extensions";

/** What the registration that led here came to. */
export interface ExtensionState {
	outcome: "created" | "already-there";
}

const OUTCOMES: Record<ExtensionState["outcome"], string> = {
	created: "Versione registrata.",
	"already-there": "Questa versione era già registrata, identica."
};

// The only effect of the contract today; another one is shown as the core calls it.
const EFFECTS: Record<string, string> = { read: "Legge" };

function Origins({ egress }: { egress: NonNullable<Manifest["egress"]> }) {
	if (egress.length === 0) return <p className="hint sec-empty">Nessuno: non esce dalla sua sandbox.</p>;
	return (
		<ul className="k-plain">
			{egress.map(({ origin, credential }) => (
				<li key={origin}>
					<span className="mono">{origin}</span>
					{credential ? (
						<span className="hint">
							{" "}
							con la credenziale <span className="mono">{credential.name}</span>, nell'intestazione{" "}
							<span className="mono">{credential.header}</span>
						</span>
					) : null}
				</li>
			))}
		</ul>
	);
}

function Tools({ tools }: { tools: Manifest["tools"] }) {
	return (
		<ul className="k-rows">
			{tools.map(tool => (
				<li key={tool.name} className="k-tool">
					<div className="k-tool-head">
						<span className="mono">{tool.name}</span>
						<Chip>{EFFECTS[tool.effect] ?? tool.effect}</Chip>
					</div>
					{tool.description ? <p className="text">{tool.description}</p> : null}
					<details>
						<summary className="hint">Argomenti</summary>
						<pre className="k-json">{JSON.stringify(tool.input_schema, null, 2)}</pre>
					</details>
				</li>
			))}
		</ul>
	);
}

function Details({ registered }: { registered: RegisteredExtension }) {
	const { manifest } = registered;
	const env = Object.entries(manifest.env ?? {});
	return (
		<Card className="sections">
			<Section title="Strumenti" hint="Ciò che può offrire agli agenti: quali e quando lo decide ogni statuto.">
				<Tools tools={manifest.tools} />
			</Section>
			<Section title="Siti raggiunti" hint="Solo questi; le credenziali le aggiunge il gateway, l'estensione non le vede.">
				<Origins egress={manifest.egress ?? []} />
			</Section>
			<Section title="Limiti">
				Al più {manifest.limits.timeout_seconds} secondi e {manifest.limits.max_response_bytes.toLocaleString("it-IT")}{" "}
				byte per risposta.
			</Section>
			<Section title="Esecuzione">
				<span className="mono">{manifest.image}</span>
				<span className="mono">{manifest.command.join(" ")}</span>
				{env.map(([name, value]) => (
					<span key={name} className="mono">
						{name}={value}
					</span>
				))}
			</Section>
			<Section title="Registrata">
				{formatMoment(registered.registered_at)}
				<span className="hint mono">{registered.content_hash}</span>
			</Section>
		</Card>
	);
}

export default function ExtensionPage() {
	const { extension = "", version = "" } = useParams();
	const registered = useExtension(extension, version);
	const outcome = (useLocation().state as ExtensionState | null)?.outcome;
	return (
		<Page title={`${extension} ${version}`}>
			{outcome ? (
				<p className="alert ok" role="status">
					{OUTCOMES[outcome]}
				</p>
			) : null}
			<QueryView query={registered}>{data => <Details registered={data} />}</QueryView>
		</Page>
	);
}
