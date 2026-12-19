import { Target as TargetIcon } from "lucide-react";

import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";

import { LIMITS } from "../contract/limits";
import AddByName from "../ui/AddByName";
import { idFrom, replaced, type Goal } from "./document";
import { useOpenStatute } from "./drafts";
import GoalEditor from "./GoalEditor";

export default function GoalsPage() {
	const { document, update } = useOpenStatute();
	const { goals, agents } = document;
	const setGoals = (change: (goals: Goal[]) => Goal[]) => update(now => ({ ...now, goals: change(now.goals) }));

	const create = (title: string, taken: string[]): Goal => ({
		id: idFrom(title, taken),
		title,
		description: "",
		deadline: null,
		for: "all",
		responsible: null,
		measure: null,
		target: null,
		cadence: { every: "manual" },
		state: "active"
	});

	return (
		<Card>
			<p className="hint">Fino a {LIMITS.goals}. Gli agenti leggono quelli attivi che li riguardano; gli altri restano qui.</p>
			{goals.length === 0 ? <EmptyState icon={TargetIcon} title="Nessun obiettivo" /> : null}
			<ul className="obj-list">
				{goals.map(goal => (
					<li key={goal.id}>
						<GoalEditor
							goal={goal}
							agents={agents}
							phases={document.phases}
							onChange={next => setGoals(list => replaced(list, next))}
							onRemove={() => setGoals(list => list.filter(({ id }) => id !== goal.id))}
						/>
					</li>
				))}
			</ul>
			<AddByName
				label="Titolo del nuovo obiettivo"
				onAdd={title => setGoals(list => [...list, create(title, list.map(({ id }) => id))])}
			/>
		</Card>
	);
}
