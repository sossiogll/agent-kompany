import { ArrowDown, ArrowUp, ListOrdered } from "lucide-react";

import Button from "@shared/ui/Button";
import Card from "@shared/ui/Card";
import EmptyState from "@shared/ui/EmptyState";

import AddByName from "../ui/AddByName";
import RemoveButton from "../ui/RemoveButton";
import { idFrom, replaced, usesOfPhase, type Phase } from "./document";
import { useOpenStatute } from "./drafts";

export default function PhasesPage() {
	const { document, update } = useOpenStatute();
	const { phases } = document;
	const setPhases = (change: (phases: Phase[]) => Phase[]) => update(now => ({ ...now, phases: change(now.phases) }));
	const swap = (from: number, to: number) =>
		setPhases(list => list.map((phase, n) => (n === from ? list[to] : n === to ? list[from] : phase)));

	return (
		<Card>
			<p className="hint">
				I passi di un giro, in ordine. In ogni fase un agente ha solo gli strumenti che gli dai lì.
			</p>
			{phases.length === 0 ? <EmptyState icon={ListOrdered} title="Nessuna fase" /> : null}
			<ol className="k-rows">
				{phases.map((phase, n) => (
					<li key={phase.id} className="k-line">
						<input
							className="field"
							aria-label={`Nome della fase ${n + 1}`}
							required
							value={phase.name}
							onChange={event => setPhases(list => replaced(list, { ...phase, name: event.target.value }))}
						/>
						<label className="k-check">
							<input
								type="checkbox"
								checked={phase.plan_confirmation}
								onChange={event =>
									setPhases(list => replaced(list, { ...phase, plan_confirmation: event.target.checked }))
								}
							/>
							Alla fine il piano va confermato
						</label>
						<Button
							variant="ghost"
							icon={ArrowUp}
							aria-label={`Sposta prima la fase ${phase.name}`}
							disabled={n === 0}
							onClick={() => swap(n, n - 1)}
						/>
						<Button
							variant="ghost"
							icon={ArrowDown}
							aria-label={`Sposta dopo la fase ${phase.name}`}
							disabled={n === phases.length - 1}
							onClick={() => swap(n, n + 1)}
						/>
						<RemoveButton
							what={`la fase ${phase.name}`}
							uses={usesOfPhase(document, phase.id)}
							onRemove={() => setPhases(list => list.filter(({ id }) => id !== phase.id))}
						/>
					</li>
				))}
			</ol>
			<AddByName
				label="Nome della nuova fase"
				onAdd={name =>
					setPhases(list => [
						...list,
						{ id: idFrom(name, list.map(({ id }) => id)), name, plan_confirmation: false }
					])
				}
			/>
		</Card>
	);
}
