import { STATI_USCITA, type Uscita } from "../../api";
import Chip, { type ChipTone } from "../../ui/Chip";
import { cx } from "../../ui/cx";

// Pronto nel verde acqua, ciò che manca in arancio, il ritardo in rosso,
// pubblicato in verde.
const TONI: Record<Uscita["stato"], ChipTone> = {
	pronto: "sel",
	"manca-grafica": "warn",
	"manca-video": "warn",
	"in-ritardo": "err",
	pubblicato: "ok"
};

/**
 * Lo stato di un'uscita, con «Senza data» accanto se la data manca (con
 * `senzaData` falso no: dove la riga dice già «Senza data» al posto della
 * data). Con `dettaglio` (la scheda) un'uscita in ritardo dice anche se le
 * manca la grafica o il video.
 */
export default function StatoChip({
	uscita,
	dettaglio = false,
	senzaData = true
}: {
	uscita: Pick<Uscita, "stato" | "senzaData" | "mancaGrafica" | "grafiche">;
	dettaglio?: boolean;
	senzaData?: boolean;
}) {
	const { stato } = uscita;
	const manca =
		dettaglio && stato === "in-ritardo" && uscita.mancaGrafica
			? uscita.grafiche.some(g => !g.documento && g.tipo !== "video")
				? STATI_USCITA["manca-grafica"]
				: STATI_USCITA["manca-video"]
			: "";
	return (
		<span className="pub-chips">
			<Chip
				tone={TONI[stato] ?? "neutral"}
				className={cx("pub-stato", `pub-stato-${stato}`)}
				data-testid="pub-stato"
				data-stato={stato}
			>
				{STATI_USCITA[stato] ?? stato}
			</Chip>
			{manca ? (
				<Chip tone="warn" data-testid="pub-stato-manca">
					{manca}
				</Chip>
			) : null}
			{senzaData && uscita.senzaData && stato !== "pubblicato" ? (
				<Chip tone="neutral" data-testid="pub-senza-data">
					Senza data
				</Chip>
			) : null}
		</span>
	);
}
