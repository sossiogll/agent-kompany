import Card from "@shared/ui/Card";
import { Link } from "react-router";

import { useCatalog, useExtension, type Manifest } from "../extensions/extensions";
import { extensionPath } from "../routes";
import QueryView from "../ui/QueryView";
import RemoveButton from "../ui/RemoveButton";
import Select from "../ui/Select";
import ActionEditor from "./ActionEditor";
import { extensionOf, toolName, usesOfExtension, withoutExtension } from "./document";
import { useOpenStatute } from "./drafts";

/** The tools the draft has a rule for that this version does not have: the core refuses them, so they can be taken away. */
function missingTools(actions: Record<string, unknown>, extension: string, tools: Manifest["tools"]): string[] {
	const present = new Set(tools.map(({ name }) => toolName(extension, name)));
	return Object.keys(actions).filter(tool => extensionOf(tool) === extension && !present.has(tool));
}

/** An extension of the statute: its version, and the rule of each of its tools. */
export default function ExtensionTools({ extension, version }: { extension: string; version: string }) {
	const { document, update } = useOpenStatute();
	const registered = useExtension(extension, version);
	const versions = useCatalog()
		.data?.pages.flatMap(page => page.items)
		.filter(({ name }) => name === extension);

	return (
		<Card as="section" aria-label={`Estensione ${extension}`}>
			<div className="k-line">
				<h2 className="sec-title k-grow">
					<Link to={extensionPath(extension, version)}>{extension}</Link>
				</h2>
				<Select
					label={`Versione di ${extension}`}
					options={(versions ?? []).map(found => [found.version, found.version])}
					value={version}
					onChange={next => {
						if (next) update(now => ({ ...now, extensions: { ...now.extensions, [extension]: next } }));
					}}
				/>
				<RemoveButton
					what={`l'estensione ${extension}`}
					uses={usesOfExtension(document, extension)}
					onRemove={() => update(now => withoutExtension(now, extension))}
				/>
			</div>
			<QueryView query={registered}>
				{({ manifest }) => (
					<ul className="k-rows">
						{manifest.tools.map(tool => (
							<li key={tool.name}>
								<ActionEditor tool={toolName(extension, tool.name)} declared={tool} />
							</li>
						))}
						{missingTools(document.actions, extension, manifest.tools).map(tool => (
							<li key={tool}>
								<ActionEditor tool={tool} declared={null} />
							</li>
						))}
					</ul>
				)}
			</QueryView>
		</Card>
	);
}
