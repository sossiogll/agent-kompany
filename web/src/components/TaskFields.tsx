import { useId } from "react";

import type { Agent, Attesa, Task } from "../api";
import { AtteseFields } from "./AtteseBox";
import MarkdownField from "../ui/MarkdownField";

// Come TITLE_MAX in app/lib/workflow.js.
export const TITLE_MAX = 80;

export interface TaskDraft {
	titolo: string;
	agente: string;
	descrizione: string;
	// Solo nel «Nuovo task»: nel dettaglio le attese hanno il loro riquadro.
	attese?: Attesa[];
}

export const EMPTY_DRAFT: TaskDraft = { titolo: "", agente: "", descrizione: "", attese: [] };

/**
 * I campi di un task: titolo, a chi assegnarlo, descrizione in markdown con
 * l'anteprima. Nel menu gli agenti disattivati ci sono ma non si scelgono.
 * Con `tasks` (quelli della bacheca, per la tendina) anche la sezione
 * «Attese», facoltativa.
 */
export default function TaskFields({
	value,
	agents,
	tasks,
	onChange
}: {
	value: TaskDraft;
	agents: Agent[] | null;
	tasks?: Task[] | null;
	onChange: (value: TaskDraft) => void;
}) {
	const id = useId();
	const set = (field: keyof TaskDraft) => (text: string) =>
		onChange({ ...value, [field]: text });
	const sorted = [...(agents ?? [])].sort((a, b) => a.nome.localeCompare(b.nome, "it"));

	return (
		<div className="task-fields">
			<div className="tf">
				<label className="tf-label" htmlFor={`${id}-titolo`}>
					Titolo
				</label>
				<input
					id={`${id}-titolo`}
					className="field"
					data-testid="task-titolo"
					maxLength={TITLE_MAX}
					required
					placeholder="Controllo della sitemap"
					value={value.titolo}
					onChange={event => set("titolo")(event.target.value)}
				/>
				<span className="hint tf-count" aria-live="polite">
					{value.titolo.length}/{TITLE_MAX}
				</span>
			</div>

			<div className="tf">
				<label className="tf-label" htmlFor={`${id}-agente`}>
					Assegna a
				</label>
				<select
					id={`${id}-agente`}
					className="field"
					data-testid="task-agente"
					value={value.agente}
					onChange={event => set("agente")(event.target.value)}
				>
					<option value="">Nessuno: resta in Da fare</option>
					{sorted.map(agent => (
						<option key={agent.nome} value={agent.nome} disabled={!agent.attivo}>
							{agent.nome}
							{agent.ruolo ? ` · ${agent.ruolo}` : ""}
							{agent.attivo ? "" : " (disattivato)"}
						</option>
					))}
				</select>
			</div>

			<MarkdownField
				label="Descrizione"
				value={value.descrizione}
				onChange={set("descrizione")}
				testId="task-descrizione"
				tabsId="task"
				placeholder={"## Contesto\n\n- cosa serve\n- **dove** guardare"}
			/>

			{tasks !== undefined ? (
				<AtteseFields
					value={value.attese ?? []}
					tasks={tasks}
					onChange={attese => onChange({ ...value, attese })}
				/>
			) : null}
		</div>
	);
}
