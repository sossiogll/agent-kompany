import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

import type { Plugin } from "../api";
import { cx } from "../ui/cx";

interface Props {
	// I plugin installati; null finché non arrivano.
	installed: Plugin[] | null;
	chosen: string[];
	onToggle: (id: string, on: boolean) => void;
}

/**
 * La scelta dei plugin (bozza dettagli-A.html, §4): un campo con i plugin
 * scelti e la freccia, che apre l'elenco di quelli installati da spuntare.
 * Un plugin scelto che non è più installato resta in elenco, con «Plugin non
 * installato», per poterlo togliere. Aperto all'inizio se non ce n'è nessuno.
 */
export default function PluginPicker({ installed, chosen, onToggle }: Props) {
	const [open, setOpen] = useState(chosen.length === 0);
	const panel = useId();
	const isInstalled = (id: string) => Boolean(installed?.some(p => p.id === id));
	const choices = [
		...(installed ?? []).map(p => p.id),
		...chosen.filter(id => installed && !isInstalled(id))
	];

	return (
		<div className="picker">
			<button
				type="button"
				className="field picker-field"
				data-testid="plugin-picker"
				aria-expanded={open}
				aria-controls={panel}
				onClick={() => setOpen(value => !value)}
			>
				<span className={cx("picker-value", chosen.length === 0 && "picker-empty")}>
					{chosen.length > 0
						? chosen
								.map(id =>
									installed && !isInstalled(id) ? `${id} (non installato)` : id
								)
								.join(", ")
						: "Scegli uno o più plugin"}
				</span>
				<ChevronDown size={15} className="picker-arrow" aria-hidden="true" />
			</button>
			<div className="picker-panel" id={panel} hidden={!open}>
				{installed === null ? <p className="hint picker-hint">Carico i plugin…</p> : null}
				{installed !== null && choices.length === 0 ? (
					<p className="hint picker-hint">Nessun plugin installato.</p>
				) : null}
				{choices.map(id => (
					<label key={id} className="picker-option" data-testid="plugin-option">
						<input
							type="checkbox"
							name="plugin"
							value={id}
							checked={chosen.includes(id)}
							onChange={event => onToggle(id, event.target.checked)}
						/>
						<span className="mono">{id}</span>
						{isInstalled(id) ? null : (
							<span className="picker-note">Plugin non installato</span>
						)}
					</label>
				))}
			</div>
		</div>
	);
}
