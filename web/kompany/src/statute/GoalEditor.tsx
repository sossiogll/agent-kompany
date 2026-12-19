import type { ReactNode } from "react";

import { cx } from "@shared/ui/cx";

import { LIMITS } from "../contract/limits";
import Choice from "../ui/Choice";
import Count from "../ui/Count";
import NumberInput from "../ui/NumberInput";
import RemoveButton from "../ui/RemoveButton";
import Select from "../ui/Select";
import { settledGoal, toggled, type Agent, type Goal, type Phase } from "./document";
import { BOUNDS, DAYS, GOAL_STATES } from "./labels";

function Part({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<div className="obj-field">
			<span className="obj-label">{label}</span>
			{children}
			{hint ? <span className="hint">{hint}</span> : null}
		</div>
	);
}

interface Props {
	goal: Goal;
	agents: Agent[];
	phases: Phase[];
	onChange: (goal: Goal) => void;
	onRemove: () => void;
}

export default function GoalEditor({ goal, agents, phases, onChange, onRemove }: Props) {
	const set = (change: Partial<Goal>) => onChange({ ...goal, ...change });
	const settle = (change: Partial<Goal>) => onChange(settledGoal({ ...goal, ...change }, agents));
	const audience = goal.for === "all" ? agents : agents.filter(({ id }) => goal.for.includes(id));
	const responsible = agents.find(({ id }) => id === goal.responsible);

	// What measures the goal is a tool its person in charge has, in the phase where they have it.
	const measures = responsible
		? phases.flatMap(phase => (responsible.tools[phase.id] ?? []).map(tool => ({ phase, tool })))
		: [];
	const measureKey = (phase: string, tool: string) => `${phase}/${tool}`;

	const bound = goal.target?.max != null ? "max" : "min";
	const day = goal.cadence.every === "week" ? goal.cadence.day : null;

	function toggleAgent(id: string) {
		const next = toggled(goal.for === "all" ? [] : goal.for, id);
		settle({ for: next.length > 0 ? next : "all" });
	}

	return (
		<article className={cx("obj", goal.state === "reached" && "obj-done")} aria-label={goal.title}>
			<Part label="Titolo">
				<input
					className="field"
					aria-label="Titolo"
					required
					maxLength={LIMITS.goalTitle}
					value={goal.title}
					onChange={event => set({ title: event.target.value })}
				/>
				<Count value={goal.title} max={LIMITS.goalTitle} />
			</Part>
			<Part label="Descrizione">
				<textarea
					className="field"
					aria-label="Descrizione"
					rows={2}
					maxLength={LIMITS.goalDescription}
					value={goal.description}
					onChange={event => set({ description: event.target.value })}
				/>
				<Count value={goal.description} max={LIMITS.goalDescription} />
			</Part>
			<Part label="Per chi" hint="Entra nelle istruzioni solo di questi agenti.">
				<div className="obj-chips" role="group" aria-label="Per chi">
					<button
						type="button"
						className={cx("pick-chip", goal.for === "all" && "pick-on")}
						aria-pressed={goal.for === "all"}
						onClick={() => settle({ for: "all" })}
					>
						Tutti
					</button>
					{agents.map(({ id, name }) => {
						const on = goal.for !== "all" && goal.for.includes(id);
						return (
							<button
								key={id}
								type="button"
								className={cx("pick-chip", on && "pick-on")}
								aria-pressed={on}
								onClick={() => toggleAgent(id)}
							>
								{name}
							</button>
						);
					})}
				</div>
			</Part>
			<div className="obj-two">
				<Part label="Responsabile" hint="Misura l'obiettivo e propone il lavoro, per sé e per chi gli sta sotto.">
					<Select
						label="Responsabile"
						none="Nessuno"
						options={audience.map(({ id, name }) => [id, name])}
						value={goal.responsible ?? null}
						onChange={id => settle({ responsible: id })}
					/>
				</Part>
				<Part
					label="Punto della situazione"
					hint={responsible ? "Quando il responsabile misura e propone." : "Serve un responsabile."}
				>
					<Select
						label="Punto della situazione"
						none="Solo a mano"
						disabled={!responsible}
						options={DAYS.map(([value, text]) => [value, `Ogni ${text}`])}
						value={day}
						onChange={next =>
							set({ cadence: next ? { every: "week", day: next as (typeof DAYS)[number][0] } : { every: "manual" } })
						}
					/>
				</Part>
			</div>
			<div className="obj-two">
				<Part
					label="Si misura con"
					hint={responsible ? "Uno strumento che il responsabile ha." : "Serve un responsabile."}
				>
					<Select
						label="Si misura con"
						none="Nessuna misura"
						disabled={!responsible}
						options={measures.map(({ phase, tool }) => [measureKey(phase.id, tool), `${tool} in ${phase.name}`])}
						value={goal.measure ? measureKey(goal.measure.phase, goal.measure.tool) : null}
						onChange={key => {
							const found = measures.find(({ phase, tool }) => measureKey(phase.id, tool) === key);
							settle({ measure: found ? { phase: found.phase.id, tool: found.tool } : null });
						}}
					/>
				</Part>
				<Part label="Traguardo" hint={goal.measure ? "Facoltativo." : "Serve una misura."}>
					<div className="k-inline">
						<select
							className="field k-short"
							aria-label="Verso del traguardo"
							disabled={!goal.target}
							value={bound}
							onChange={event => {
								const value = goal.target?.min ?? goal.target?.max ?? null;
								set({ target: { [event.target.value]: value } });
							}}
						>
							{BOUNDS.map(([value, text]) => (
								<option key={value} value={value}>
									{text}
								</option>
							))}
						</select>
						<NumberInput
							label="Traguardo"
							disabled={!goal.measure}
							value={goal.target?.[bound] ?? null}
							onChange={value => set({ target: value === null ? null : { [bound]: value } })}
						/>
					</div>
				</Part>
			</div>
			<div className="obj-two">
				<Part label="Scadenza">
					<input
						type="date"
						className="field"
						aria-label="Scadenza"
						value={goal.deadline ?? ""}
						onChange={event => set({ deadline: event.target.value || null })}
					/>
				</Part>
				<Part label="Stato">
					<Choice label="Stato" options={GOAL_STATES} value={goal.state} onChange={state => set({ state })} />
				</Part>
			</div>
			<div className="obj-foot">
				<RemoveButton what={`l'obiettivo ${goal.title}`} onRemove={onRemove} />
			</div>
		</article>
	);
}
