import Card from "@shared/ui/Card";
import Section from "@shared/ui/Section";

import { LIMITS } from "../contract/limits";
import Choice from "../ui/Choice";
import LongText from "../ui/LongText";
import NumberInput from "../ui/NumberInput";
import type { Draft } from "./document";
import { useOpenStatute } from "./drafts";
import { UNKNOWN_COSTS } from "./labels";

export default function GeneralPage() {
	const { document, readOnly, update } = useOpenStatute();
	const { budget } = document;
	const setBudget = (change: Partial<Draft["budget"]>) =>
		update(now => ({ ...now, budget: { ...now.budget, ...change } }));
	return (
		<Card className="sections">
			<Section title="Missione" hint="Per che cosa lavora l'organizzazione. Ogni agente la legge all'inizio di ogni giro.">
				<LongText
					label="Testo della missione"
					rows={6}
					maxLength={LIMITS.mission}
					readOnly={readOnly}
					value={document.mission}
					onChange={mission => update(now => ({ ...now, mission }))}
				/>
			</Section>
			<Section title="Budget" hint="Quanto possono spendere gli agenti in un mese.">
				<div className="k-inline">
					<NumberInput
						label="Importo mensile"
						required
						placeholder="Importo"
						value={budget.monthly}
						onChange={monthly => setBudget({ monthly })}
					/>
					<input
						className="field k-short"
						aria-label="Valuta"
						placeholder="EUR"
						required
						value={budget.currency}
						onChange={event => setBudget({ currency: event.target.value.toUpperCase() })}
					/>
				</div>
			</Section>
			<Section title="Costo sconosciuto" hint="Che cosa succede quando di un giro non si sa il costo.">
				<Choice
					label="Costo sconosciuto"
					options={UNKNOWN_COSTS}
					value={budget.unknown_cost}
					onChange={unknown_cost => setBudget({ unknown_cost })}
				/>
			</Section>
		</Card>
	);
}
