import { formatTime, type Voce } from "../api";
import { cx } from "../ui/cx";

interface Props {
	voci: Voce[];
	empty?: string;
	testId?: string;
	// Il giro è in corso: l'ultima riga è quella attuale (verde, con l'alone).
	live?: boolean;
}

const CLOCK = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

/**
 * Il diario di un giro come linea del tempo (bozza dettagli-A.html): l'ora, un
 * punto e la frase. Punto grigio per i passi, rosso per errori e permessi
 * negati, verde con l'alone per la riga attuale di un giro in corso. Le frasi
 * le scrive il programma ma possono portare pezzi scritti dall'agente
 * (descrizioni, indirizzi): si mostrano solo come testo.
 */
export default function Diary({ voci, empty = "Ancora nessun passo", testId, live }: Props) {
	if (voci.length === 0)
		return (
			<p className="hint" data-testid={testId}>
				{empty}
			</p>
		);
	return (
		<ol className="diary" data-testid={testId}>
			{voci.map((voce, index) => {
				const current = Boolean(live) && index === voci.length - 1;
				return (
					<li
						key={`${voce.at}-${index}`}
						className={cx("voce", `voce-${voce.kind}`, current && "voce-now")}
						data-current={current ? "true" : undefined}
						aria-current={current ? "step" : undefined}
					>
						<time
							className="voce-time"
							dateTime={new Date(voce.at).toISOString()}
							title={formatTime(voce.at)}
						>
							{CLOCK.format(voce.at)}
						</time>
						<span className="voce-dot" aria-hidden="true" />
						<span className="voce-text">{voce.text}</span>
					</li>
				);
			})}
		</ol>
	);
}

/** Le voci di più fonti (giro letto dal server, eventi dal vivo) senza doppioni. */
export function mergeVoci(...lists: Voce[][]): Voce[] {
	const seen = new Set<string>();
	const all: Voce[] = [];
	for (const voce of lists.flat()) {
		const id = `${voce.at}|${voce.kind}|${voce.text}`;
		if (seen.has(id)) continue;
		seen.add(id);
		all.push(voce);
	}
	return all.sort((a, b) => a.at - b.at);
}
