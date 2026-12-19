import { Plus, Puzzle } from "lucide-react";
import { Link } from "react-router";

import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";

import { extensionPath, ROUTES } from "../routes";
import Page from "../shell/Page";
import { formatMoment } from "../ui/dates";
import PagedRows from "../ui/PagedRows";
import QueryView from "../ui/QueryView";
import { useCatalog, type ExtensionVersion } from "./extensions";

function Row({ extension }: { extension: ExtensionVersion }) {
	return (
		<Link className="k-row" to={extensionPath(extension.name, extension.version)}>
			<span className="k-row-main">
				<span className="k-row-title">{extension.name}</span>
				<span className="hint">Registrata il {formatMoment(extension.registered_at)}</span>
			</span>
			<span className="mono">{extension.version}</span>
		</Link>
	);
}

export default function CatalogPage() {
	const catalog = useCatalog();
	const register = (
		<Link className="btn" to={ROUTES.registerExtension}>
			<Plus size={15} />
			Registra una versione
		</Link>
	);
	return (
		<Page title="Estensioni" action={register}>
			<p className="hint">
				Le versioni che gli statuti possono usare. Una versione registrata non cambia più: per correggerla se ne
				registra un'altra.
			</p>
			<QueryView query={catalog}>
				{({ pages }) =>
					pages[0].items.length === 0 ? (
						<EmptyState icon={Puzzle} title="Nessuna estensione">
							Un'estensione dà agli agenti degli strumenti. Si registra con il suo manifest.
						</EmptyState>
					) : (
						<Card>
							<PagedRows
								query={catalog}
								keyOf={({ name, version }) => `${name}/${version}`}
								row={extension => <Row extension={extension} />}
							/>
						</Card>
					)
				}
			</QueryView>
		</Page>
	);
}
