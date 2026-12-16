import { useState, type ReactNode } from "react";
import { Check } from "lucide-react";

import { cx } from "../ui/cx";

export interface SkillChoice {
	// `plugin:skill`
	id: string;
	// Il nome sull'etichetta, senza il plugin.
	label: string;
	// Perché è lì anche se non si può più scegliere: «plugin non installato».
	note?: string;
}

interface Props {
	choices: SkillChoice[];
	chosen: string[];
	// Le skill scelte quando il modulo si è aperto: restano sempre in vista.
	initial: string[];
	onToggle: (id: string, on: boolean) => void;
	// Sopra le etichette: il nome del plugin, un avviso. Con un plugin solo
	// non serve, come nella bozza.
	head?: ReactNode;
	label: string;
}

// Quante etichette si vedono prima di «+N» (la bozza: tre scelte, due no, «+20»).
const VISIBLE = 5;

/**
 * Le skill di un plugin come etichette da spuntare (bozza dettagli-A.html,
 * §4): spuntate in verde acqua chiaro con la spunta. Con tante skill si vedono
 * quelle già scelte e le prime altre fino a cinque, più «+N» che le apre
 * tutte; quali si vedono non cambia mentre si spunta.
 */
export default function SkillTags({ choices, chosen, initial, onToggle, head, label }: Props) {
	const [expanded, setExpanded] = useState(false);

	let room = Math.max(0, VISIBLE - choices.filter(c => initial.includes(c.id)).length);
	const few = choices.filter(c => {
		if (initial.includes(c.id)) return true;
		if (room > 0) {
			room--;
			return true;
		}
		return false;
	});
	// «+1» non risparmia nulla.
	const collapsed = !expanded && choices.length - few.length >= 2;
	const shown = collapsed ? few : choices;

	return (
		<div className="skill-group" role="group" aria-label={label} data-testid="skill-group">
			{head ? <div className="skill-group-head">{head}</div> : null}
			{choices.length === 0 ? (
				<p className="hint">Questo plugin non ha skill.</p>
			) : (
				<div className="tags skill-tags">
					{shown.map(choice => {
						const on = chosen.includes(choice.id);
						return (
							<label
								key={choice.id}
								className={cx("tag", "tag-check", on && "tag-on")}
								data-testid="skill-tag"
							>
								<input
									type="checkbox"
									name="skill"
									value={choice.id}
									checked={on}
									onChange={event => onToggle(choice.id, event.target.checked)}
								/>
								{on ? <Check size={12} aria-hidden="true" /> : null}
								<span className="tag-text">{choice.label}</span>
								{choice.note ? (
									<span className="tag-note">{` · ${choice.note}`}</span>
								) : null}
							</label>
						);
					})}
					{collapsed ? (
						<button
							type="button"
							className="tag tag-more"
							data-testid="skill-more"
							aria-label={`Mostra altre ${choices.length - few.length} skill`}
							onClick={() => setExpanded(true)}
						>
							{`+${choices.length - few.length}`}
						</button>
					) : null}
				</div>
			)}
		</div>
	);
}
