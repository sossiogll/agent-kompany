import { useState } from "react";
import { Link } from "react-router";

import {
	agentPage,
	errorLines,
	faiIlPunto,
	formatNumero,
	taskPage,
	type Fase,
	type ObiettivoVista,
	type Punto
} from "../api";
import Button from "../ui/Button";
import Chip from "../ui/Chip";
import { cx } from "../ui/cx";
import MarkdownText from "../ui/MarkdownText";
import PhaseChip from "./PhaseChip";

const SCADENZA = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const GIORNO = new Intl.DateTimeFormat("it-IT", { weekday: "short", day: "numeric", month: "short" });

// «2027-03-31» → «31 marzo 2027», senza passare dal fuso del browser.
const scadenzaLabel = (giorno: string) => {
	const [y, m, d] = giorno.split("-").map(Number);
	return SCADENZA.format(Date.UTC(y, m - 1, d, 12));
};

// «lun 9 nov», dal momento ISO.
const giornoLabel = (iso: string) => GIORNO.format(Date.parse(iso));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** La barra del traguardo: piena (e «Traguardo superato») oltre il traguardo. */
function Barra({ valore, traguardo }: { valore: number; traguardo: number }) {
	const over = valore > traguardo;
	const pct = Math.max(0, Math.min(100, (valore / traguardo) * 100));
	return (
		<div className="obj-bar-wrap">
			<div
				className={cx("obj-bar", over && "obj-bar-over")}
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={traguardo}
				aria-valuenow={valore}
				aria-label="Avanzamento verso il traguardo"
				data-testid="obiettivo-barra"
			>
				<i style={{ width: `${pct}%` }} />
			</div>
			{over ? <span className="obj-over">Traguardo superato</span> : null}
		</div>
	);
}

/** Un punto della situazione: il resoconto e i task che ha proposto. */
function Resoconto({ orgId, punto, open }: { orgId: string; punto: Punto; open: boolean }) {
	return (
		<details className="obj-punto" open={open} data-testid="punto-resoconto">
			<summary>
				Punto del {giornoLabel(punto.at)}
				{punto.agente ? ` · ${punto.agente}` : ""}
				{punto.valore !== null ? <span className="hint"> · misurato {formatNumero(punto.valore)}</span> : null}
			</summary>
			{punto.esito === "senza-resoconto" || !punto.resoconto.trim() ? (
				<p className="hint">Il giro è finito senza un resoconto.</p>
			) : (
				<MarkdownText text={punto.resoconto} />
			)}
			{punto.proposti.length ? (
				<>
					<p className="obj-proposti-title">
						{punto.proposti.length === 1
							? "Proposto 1 task:"
							: `Proposti ${punto.proposti.length} task:`}
					</p>
					<ul className="obj-proposti">
						{punto.proposti.map(task => (
							<li key={task.id} data-testid="punto-proposto">
								{task.agente ? (
									<Link className="obj-proposto-agente" to={agentPage(orgId, task.agente)}>
										{task.agente}
									</Link>
								) : null}
								<Link className="dash-link obj-proposto-titolo" to={taskPage(orgId, task.id)}>
									{task.titolo}
								</Link>
								{task.fase ? <PhaseChip fase={task.fase as Fase} /> : null}
							</li>
						))}
					</ul>
				</>
			) : null}
			{punto.taskId ? (
				<Link className="obj-punto-task" to={taskPage(orgId, punto.taskId)}>
					Apri il task del punto
				</Link>
			) : null}
		</details>
	);
}

/**
 * Un obiettivo da leggere: la barra verso il traguardo, chi lo segue e quando
 * è il prossimo punto, «Fai il punto ora» (per chi amministra) e i resoconti,
 * dal più recente: l'ultimo aperto, gli altri chiusi.
 */
export default function ObiettivoCard({
	orgId,
	obiettivo: o,
	canEdit,
	onChanged
}: {
	orgId: string;
	obiettivo: ObiettivoVista;
	// Chi amministra può far partire un punto.
	canEdit: boolean;
	onChanged: () => void;
}) {
	const [pending, setPending] = useState(false);
	const [errors, setErrors] = useState<string[]>([]);

	async function run() {
		if (pending || o.aperto) return;
		setPending(true);
		setErrors([]);
		try {
			await faiIlPunto(orgId, o.id);
			onChanged();
		} catch (failure) {
			setErrors(errorLines(failure));
		}
		setPending(false);
	}

	const per = o.destinatari.length ? o.destinatari.join(", ") : "tutti gli agenti";
	return (
		<li
			id={`obiettivo-${o.id}`}
			className={cx("obj", "obj-card", o.stato === "raggiunto" && "obj-done", o.stato === "in-pausa" && "obj-paused")}
			data-testid="obiettivo-card"
		>
			<div className="obj-read-head">
				<h3 className="obj-read-title" data-testid="obiettivo-card-titolo">
					{o.titolo}
				</h3>
				{o.stato === "raggiunto" ? <Chip tone="ok">Raggiunto</Chip> : null}
				{o.stato === "in-pausa" ? <Chip tone="neutral">In pausa</Chip> : null}
				{o.scadenza ? <span className="hint obj-scadenza">entro il {scadenzaLabel(o.scadenza)}</span> : null}
			</div>
			{o.descrizione ? <p className="obj-desc">{o.descrizione}</p> : null}

			{o.traguardo !== null && o.ultimo ? <Barra valore={o.ultimo.valore} traguardo={o.traguardo} /> : null}
			<div className="obj-misura">
				{o.ultimo ? (
					<span data-testid="obiettivo-valore">
						<b>{formatNumero(o.ultimo.valore)}</b>
						{o.traguardo !== null ? ` / ${formatNumero(o.traguardo)}` : ""}
					</span>
				) : (
					<span className="hint" data-testid="obiettivo-valore">
						{o.traguardo !== null ? `Traguardo ${formatNumero(o.traguardo)}: ` : ""}non ancora misurato
					</span>
				)}
				{o.ultimo ? <span className="hint">misurato il {giornoLabel(o.ultimo.at)}</span> : null}
			</div>

			<p className="hint obj-chi" data-testid="obiettivo-chi">
				{o.responsabile ? (
					<>
						Responsabile <b>{o.responsabile}</b>
					</>
				) : (
					"Nessun responsabile"
				)}{" "}
				· per {per}
				{o.prossimo ? ` · prossimo punto ${giornoLabel(o.prossimo)}` : ""}
			</p>

			{o.avviso ? (
				<p className="obj-avviso" data-testid="obiettivo-avviso">
					{o.avviso}
				</p>
			) : null}

			{canEdit ? (
				<div className="obj-run">
					<Button
						variant="secondary"
						data-testid="fai-il-punto"
						disabled={pending || Boolean(o.aperto)}
						onClick={run}
					>
						Fai il punto ora
					</Button>
					{o.aperto ? (
						<span className="hint">
							Un punto è già in corso:{" "}
							<Link className="dash-link" to={taskPage(orgId, o.aperto.id)}>
								apri il task
							</Link>
						</span>
					) : null}
					{errors.length ? (
						<div className="alert" role="alert" data-testid="fai-il-punto-errore">
							{errors.map(line => (
								<p key={line} className="error-line">
									{line}
								</p>
							))}
						</div>
					) : null}
				</div>
			) : null}

			{o.punti.length ? (
				<div className="obj-punti">
					<h4 className="obj-punti-title">{plural(o.punti.length, "punto", "punti")} della situazione</h4>
					{o.punti.map((punto, i) => (
						<Resoconto key={punto.id} orgId={orgId} punto={punto} open={i === 0} />
					))}
				</div>
			) : null}
		</li>
	);
}
