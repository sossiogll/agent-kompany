import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cx } from "../ui/cx";

/**
 * Markdown con tabelle, caselle e testo barrato. L'HTML scritto nel testo resta
 * fuori (`skipHtml`, niente rehype-raw); i link si aprono in un'altra scheda.
 * `remarkPlugins` e `components` si aggiungono a questi (il cervello li usa
 * per i [[collegamenti]]): l'HTML del testo resta fuori comunque.
 */
export default function MarkdownText({
	text,
	className,
	testId,
	remarkPlugins = [],
	components
}: {
	text: string;
	className?: string;
	testId?: string;
	remarkPlugins?: NonNullable<Options["remarkPlugins"]>;
	components?: Components;
}) {
	return (
		<div className={cx("md", className)} data-testid={testId}>
			<Markdown
				skipHtml
				remarkPlugins={[remarkGfm, ...remarkPlugins]}
				components={{
					a: ({ node: _node, ...props }) => (
						<a {...props} target="_blank" rel="noopener noreferrer" />
					),
					...components
				}}
			>
				{text}
			</Markdown>
		</div>
	);
}
