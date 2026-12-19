import Tabs from "../ui/Tabs";
import type { StatutePaths } from "../routes";

export default function PartTabs({ paths }: { paths: StatutePaths }) {
	return (
		<Tabs
			label="Parti dello statuto"
			tabs={[
				{ to: paths.general, label: "Generali", end: true },
				{ to: paths.goals, label: "Obiettivi" },
				{ to: paths.phases, label: "Fasi" },
				{ to: paths.agents, label: "Agenti" },
				{ to: paths.tools, label: "Strumenti" }
			]}
		/>
	);
}
