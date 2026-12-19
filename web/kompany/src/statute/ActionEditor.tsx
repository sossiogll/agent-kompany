import { useState } from "react";
import { Plus } from "lucide-react";

import Button from "@shared/ui/Button";

import type { Schema } from "../contract/client";
import Choice from "../ui/Choice";
import NumberInput from "../ui/NumberInput";
import RemoveButton from "../ui/RemoveButton";
import AllowedValues from "./AllowedValues";
import { usesOfTool, without, type Action, type DraftAction, type DraftCap } from "./document";
import { useOpenStatute } from "./drafts";
import { CLASSES, PERIODS } from "./labels";

const NONE = "none";
const CHOICES: [Action["class"] | typeof NONE, string][] = [[NONE, "Non concesso"], ...CLASSES];

/** How many times the tool may be used in a period, at most one cap for each. */
function Caps({ caps, onChange }: { caps: DraftCap[]; onChange: (caps: DraftCap[]) => void }) {
	const free = PERIODS.find(([per]) => !caps.some(cap => cap.per === per));
	return (
		<div className="obj-field">
			<span className="obj-label">Tetti</span>
			{caps.length === 0 ? <span className="hint">Nessuno: si può usare quante volte serve.</span> : null}
			{caps.map(cap => {
				const [, period] = PERIODS.find(([per]) => per === cap.per) ?? [cap.per, cap.per];
				const others = caps.filter(other => other !== cap);
				return (
					<div key={cap.per} className="k-inline">
						<span>Al più</span>
						<NumberInput
							label={`Tetto ${period}`}
							className="field k-short"
							step={1}
							required
							value={cap.max}
							onChange={max => onChange(caps.map(other => (other === cap ? { ...cap, max } : other)))}
						/>
						<select
							className="field k-short"
							aria-label={`Periodo del tetto ${period}`}
							value={cap.per}
							onChange={event => {
								const per = event.target.value as DraftCap["per"];
								onChange(caps.map(other => (other === cap ? { ...cap, per } : other)));
							}}
						>
							{PERIODS.filter(([per]) => !others.some(other => other.per === per)).map(([per, text]) => (
								<option key={per} value={per}>
									{text}
								</option>
							))}
						</select>
						<RemoveButton what={`il tetto ${period}`} onRemove={() => onChange(others)} />
					</div>
				);
			})}
			{free ? (
				<Button
					variant="ghost"
					icon={Plus}
					className="k-start k-edit"
					onClick={() => onChange([...caps, { per: free[0], max: null }])}
				>
					Aggiungi un tetto
				</Button>
			) : null}
		</div>
	);
}

interface Props {
	tool: string;
	/** What the manifest says of it, null when this version of the extension does not have it. */
	declared: Schema<"ManifestTool"> | null;
}

/** The rule of a tool: whether the agents may use it, how often, and with which values of its arguments. */
export default function ActionEditor({ tool, declared }: Props) {
	const { document, update } = useOpenStatute();
	const action = document.actions[tool] as DraftAction | undefined;
	const uses = usesOfTool(document, tool);
	// Open at first when it says something; then it is up to the person.
	const [limited] = useState(action ? action.caps.length > 0 || Object.keys(action.arguments).length > 0 : false);

	const set = (next: DraftAction) => update(now => ({ ...now, actions: { ...now.actions, [tool]: next } }));
	const remove = () => update(now => ({ ...now, actions: without(now.actions, tool) }));

	if (!declared)
		return (
			<div className="k-line">
				<span className="mono k-grow">{tool}</span>
				<span className="alert warn">Questa versione non ha più questo strumento.</span>
				<RemoveButton what={`lo strumento ${tool}`} uses={uses} onRemove={remove} />
			</div>
		);

	const choices = uses.length > 0 ? CLASSES : CHOICES;
	const parameters = Object.entries((declared.input_schema.properties ?? {}) as Record<string, unknown>);
	return (
		<div className="k-tool" role="group" aria-label={tool}>
			<span className="mono">{declared.name}</span>
			{declared.description ? <p className="hint">{declared.description}</p> : null}
			<Choice
				label={`Permesso di ${tool}`}
				options={choices}
				value={action?.class ?? NONE}
				onChange={chosen => {
					if (chosen === NONE) remove();
					else set({ caps: [], arguments: {}, ...action, class: chosen });
				}}
			/>
			{uses.length > 0 ? <p className="hint">In uso: {uses.join("; ")}.</p> : null}
			{action && action.class !== "forbidden" ? (
				<details open={limited}>
					<summary className="hint">Tetti e valori ammessi</summary>
					<div className="k-rule">
						<Caps caps={action.caps} onChange={caps => set({ ...action, caps })} />
						{parameters.map(([parameter, schema]) => (
							<AllowedValues
								key={parameter}
								tool={tool}
								parameter={parameter}
								schema={schema}
								rule={action.arguments[parameter]}
								onChange={rule =>
									set({
										...action,
										arguments: rule
											? { ...action.arguments, [parameter]: rule }
											: without(action.arguments, parameter)
									})
								}
							/>
						))}
					</div>
				</details>
			) : null}
		</div>
	);
}
