import { useState } from "react";
import { Puzzle } from "lucide-react";
import { Link } from "react-router";

import Button from "@shared/ui/Button";
import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";

import { useCatalog } from "../extensions/extensions";
import { ROUTES } from "../routes";
import QueryView from "../ui/QueryView";
import Select from "../ui/Select";
import { useOpenStatute } from "./drafts";
import ExtensionTools from "./ExtensionTools";

/** The versions of the catalog the statute does not use yet, to add one. */
function AddExtension() {
	const { document, update } = useOpenStatute();
	const catalog = useCatalog();
	const [chosen, setChosen] = useState<string | null>(null);

	return (
		<QueryView query={catalog}>
			{({ pages }) => {
				const listed = pages.flatMap(page => page.items);
				const addable = listed.filter(({ name }) => !(name in document.extensions));
				const picked = addable.find(({ name, version }) => `${name}/${version}` === chosen);
				if (listed.length === 0)
					return (
						<EmptyState icon={Puzzle} title="Nel catalogo non c'è nessuna estensione">
							<Link to={ROUTES.registerExtension}>Registrane una</Link> per dare strumenti agli agenti.
						</EmptyState>
					);
				return (
					<Card>
						<div className="k-inline">
							<Select
								label="Estensione da aggiungere"
								options={addable.map(({ name, version }) => [`${name}/${version}`, `${name} ${version}`])}
								value={picked ? chosen : null}
								onChange={setChosen}
							/>
							<Button
								variant="secondary"
								disabled={!picked}
								onClick={() => {
									if (!picked) return;
									update(now => ({ ...now, extensions: { ...now.extensions, [picked.name]: picked.version } }));
									setChosen(null);
								}}
							>
								Aggiungi l'estensione
							</Button>
							{catalog.hasNextPage ? (
								<Button
									variant="ghost"
									disabled={catalog.isFetchingNextPage}
									onClick={() => catalog.fetchNextPage()}
								>
									Carica altre versioni
								</Button>
							) : null}
						</div>
					</Card>
				);
			}}
		</QueryView>
	);
}

export default function ToolsPage() {
	const { document, readOnly } = useOpenStatute();
	return (
		<>
			{Object.entries(document.extensions)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([extension, version]) => (
					<ExtensionTools key={extension} extension={extension} version={version} />
				))}
			{readOnly ? null : <AddExtension />}
		</>
	);
}
