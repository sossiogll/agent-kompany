import { useMemo } from "react";
import type { Components } from "react-markdown";
import { Link } from "react-router";

import { notaPage, type Nota } from "../../api";
import MarkdownText from "../../ui/MarkdownText";
import { chiave } from "./shared";

// Un nodo dell'albero del markdown (mdast), quanto basta per i collegamenti.
interface Nodo {
	type: string;
	value?: string;
	url?: string;
	children?: Nodo[];
	data?: Record<string, unknown>;
}

// Come il server: un titolo fra [[ ]], su una riga, senza parentesi quadre dentro.
const COLLEGAMENTO = /\[\[([^[\]\n]+)\]\]/g;

// Dentro questi nodi un [[…]] resta com'è: codice, o già dentro un link.
const SENZA_COLLEGAMENTI = new Set(["link", "linkReference", "definition", "code", "inlineCode"]);

/**
 * I `[[Titolo]]` di un testo come nodi del markdown: un link (con `dataNota`,
 * l'id della nota) se il titolo porta a una nota, se no il titolo marcato
 * come non trovato. Il resto del testo non cambia.
 */
function collegamenti(nodo: Nodo, risolvi: (titolo: string) => number | null) {
	if (!nodo.children || SENZA_COLLEGAMENTI.has(nodo.type)) return;
	const figli: Nodo[] = [];
	for (const figlio of nodo.children) {
		if (figlio.type !== "text" || !figlio.value?.includes("[[")) {
			collegamenti(figlio, risolvi);
			figli.push(figlio);
			continue;
		}
		const testo = figlio.value;
		let da = 0;
		for (const trovato of testo.matchAll(COLLEGAMENTO)) {
			const titolo = trovato[1].replace(/\s+/g, " ").trim();
			if (!titolo) continue;
			const inizio = trovato.index ?? 0;
			if (inizio > da) figli.push({ type: "text", value: testo.slice(da, inizio) });
			const id = risolvi(titolo);
			figli.push(
				id === null
					? {
							type: "collegamentoMancante",
							children: [{ type: "text", value: titolo }],
							data: {
								hName: "span",
								hProperties: {
									className: ["cv-link-mancante"],
									title: "Nessuna nota con questo titolo",
									dataTestid: "nota-collegamento-mancante"
								}
							}
						}
					: {
							type: "link",
							url: `#nota-${id}`,
							children: [{ type: "text", value: titolo }],
							data: { hProperties: { dataNota: String(id) } }
						}
			);
			da = inizio + trovato[0].length;
		}
		if (da < testo.length) figli.push({ type: "text", value: testo.slice(da) });
	}
	nodo.children = figli;
}

/**
 * Il testo di una nota: markdown come nei documenti (l'HTML scritto nel testo
 * resta fuori), con i `[[Titolo]]` che portano alla nota a cui il server li ha
 * risolti. Un titolo che non porta a niente resta testo, sottolineato a
 * tratti, con «(nota non trovata)» per chi legge con lo schermo.
 */
export default function NotaTesto({
	orgId,
	nota,
	testId = "nota-testo"
}: {
	orgId: string;
	nota: Pick<Nota, "id" | "titolo" | "testo" | "collegate" | "nonTrovati">;
	testId?: string;
}) {
	const plugin = useMemo(() => {
		const perTitolo = new Map(nota.collegate.map(c => [chiave(c.titolo), c.id]));
		const mancanti = new Set(nota.nonTrovati.map(chiave));
		const risolvi = (titolo: string) => {
			const k = chiave(titolo);
			const id = perTitolo.get(k);
			if (id !== undefined) return id;
			// Il server non mette fra le collegate la nota stessa.
			if (!mancanti.has(k) && k === chiave(nota.titolo)) return nota.id;
			return null;
		};
		return () => (albero: Nodo) => collegamenti(albero, risolvi);
	}, [nota.id, nota.titolo, nota.collegate, nota.nonTrovati]);

	const components = useMemo<Components>(
		() => ({
			a: ({ node, children, href, ...props }) => {
				const id = node?.properties?.dataNota;
				if (id !== undefined && id !== null)
					return (
						<Link
							className="cv-link"
							to={notaPage(orgId, Number(id))}
							data-testid="nota-collegamento"
						>
							{children}
						</Link>
					);
				return (
					<a {...props} href={href} target="_blank" rel="noopener noreferrer">
						{children}
					</a>
				);
			},
			span: ({ node: _node, children, ...props }) =>
				props.className === "cv-link-mancante" ? (
					<span {...props}>
						{children}
						<span className="sr-only"> (nota non trovata)</span>
					</span>
				) : (
					<span {...props}>{children}</span>
				)
		}),
		[orgId]
	);

	if (!nota.testo.trim())
		return (
			<p className="hint" data-testid={testId}>
				La nota non ha testo.
			</p>
		);
	return (
		<MarkdownText
			className="cv-md"
			testId={testId}
			text={nota.testo}
			remarkPlugins={[plugin]}
			components={components}
		/>
	);
}
