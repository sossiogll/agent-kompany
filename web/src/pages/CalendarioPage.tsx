import { useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import {
	pubblicazioniPage,
	romeDay,
	uscitaPage,
	usePubblicazioni,
	useNow,
	type Uscita
} from "../api";
import {
	CanaleIcon,
	Miniatura,
	quandoBreve,
	rigaTitolo
} from "../components/pubblicazioni/shared";
import StatoChip from "../components/pubblicazioni/StatoChip";
import { PubblicazioniHead } from "../layout/SectionTabs";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import { cx } from "../ui/cx";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

// I giorni sono quelli di Roma, «2026-11-25»: si contano in UTC a mezzogiorno,
// così il fuso del Mac non sposta niente.
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => {
	const date = at(day);
	date.setUTCDate(date.getUTCDate() + n);
	return iso(date);
};
// Lunedì 0, domenica 6.
const weekdayOf = (day: string) => (at(day).getUTCDay() + 6) % 7;
const mondayOf = (day: string) => addDays(day, -weekdayOf(day));
const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;
const addMonths = (day: string, n: number) => {
	const date = at(firstOfMonth(day));
	date.setUTCMonth(date.getUTCMonth() + n);
	return iso(date);
};

/** Le caselle del mese, da lunedì: anche i giorni del mese prima e dopo che completano le settimane. */
function monthDays(day: string): string[] {
	const first = firstOfMonth(day);
	const start = mondayOf(first);
	const next = addMonths(first, 1);
	const days: string[] = [];
	for (let d = start; d < next || weekdayOf(d) !== 0; d = addDays(d, 1)) days.push(d);
	return days;
}

const WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const MONTH = new Intl.DateTimeFormat("it-IT", { month: "long", year: "numeric", timeZone: "UTC" });
const DAY_MONTH = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", timeZone: "UTC" });
const DAY_HEAD = new Intl.DateTimeFormat("it-IT", { weekday: "short", day: "numeric", timeZone: "UTC" });
const LONG_DAY = new Intl.DateTimeFormat("it-IT", {
	weekday: "long",
	day: "numeric",
	month: "short",
	timeZone: "UTC"
});

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** «23 – 29 nov 2026», «30 nov – 6 dic 2026». */
function weekLabel(monday: string): string {
	const sunday = addDays(monday, 6);
	const year = sunday.slice(0, 4);
	const start =
		monday.slice(0, 7) === sunday.slice(0, 7) ? String(at(monday).getUTCDate()) : DAY_MONTH.format(at(monday));
	return `${start} – ${DAY_MONTH.format(at(sunday))} ${year}`;
}

// Sotto i 720 px la settimana (e il mese) diventano un elenco per giorno.
const NARROW = "(max-width: 719px)";

function useNarrow(): boolean {
	return useSyncExternalStore(
		listener => {
			const query = window.matchMedia(NARROW);
			query.addEventListener("change", listener);
			return () => query.removeEventListener("change", listener);
		},
		() => window.matchMedia(NARROW).matches
	);
}

/** Una casella del calendario: ora, canale, account, miniatura (solo in settimana) e stato. */
function Casella({
	orgId,
	uscita,
	campagna,
	thumb
}: {
	orgId: string;
	uscita: Uscita;
	campagna: string;
	thumb: boolean;
}) {
	return (
		<Link
			className={cx("pub-ev", thumb && "pub-ev-week")}
			to={uscitaPage(orgId, uscita.id)}
			data-testid="pub-cal-uscita"
			data-id={uscita.id}
			title={`${campagna} · ${rigaTitolo(uscita)}`}
		>
			{thumb && uscita.grafiche.some(g => g.documento) ? (
				<Miniatura orgId={orgId} grafiche={uscita.grafiche} className="pub-ev-thumb" />
			) : null}
			<span className="pub-ev-time">
				<CanaleIcon canale={uscita.canale} />
				{uscita.ora ?? "Senza ora"}
			</span>
			<span className="pub-ev-account">{rigaTitolo(uscita)}</span>
			<StatoChip uscita={uscita} senzaData={false} />
		</Link>
	);
}

/**
 * Le uscite sul calendario: la settimana (di partenza) o il mese, con frecce e
 * «Oggi»; sotto, «Da sistemare» con quelle in ritardo e quelle senza data.
 */
export default function CalendarioPage() {
	const { orgId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	const mese = new URLSearchParams(location.search).get("vista") === "mese";
	const narrow = useNarrow();
	const { pubblicazioni, error, reload } = usePubblicazioni(orgId);
	// Il giorno di oggi a Roma si rilegge ogni minuto: a mezzanotte cambia da sé.
	const today = romeDay(useNow(60_000));
	const [ref, setRef] = useState(today);

	const nomi = useMemo(
		() => new Map((pubblicazioni?.campagne ?? []).map(c => [c.id, c.nome])),
		[pubblicazioni]
	);
	const byDay = useMemo(() => {
		const map = new Map<string, Uscita[]>();
		for (const uscita of pubblicazioni?.uscite ?? [])
			if (uscita.data) map.set(uscita.data, [...(map.get(uscita.data) ?? []), uscita]);
		return map;
	}, [pubblicazioni]);
	const daSistemare = useMemo(() => {
		const uscite = pubblicazioni?.uscite ?? [];
		return {
			tardi: uscite.filter(u => u.stato === "in-ritardo"),
			senzaData: uscite.filter(u => !u.data && u.stato !== "pubblicato")
		};
	}, [pubblicazioni]);

	const monday = mondayOf(ref);
	const days = mese ? monthDays(ref) : Array.from({ length: 7 }, (_, i) => addDays(monday, i));
	const month = ref.slice(0, 7);
	const label = mese ? capital(MONTH.format(at(firstOfMonth(ref)))) : weekLabel(monday);
	const shift = (delta: number) => setRef(mese ? addMonths(ref, delta) : addDays(monday, delta * 7));
	const setVista = (next: boolean) =>
		navigate(`${pubblicazioniPage(orgId, { vista: "calendario" })}${next ? "?vista=mese" : ""}`);

	const casella = (uscita: Uscita, thumb: boolean) => (
		<Casella
			key={uscita.id}
			orgId={orgId}
			uscita={uscita}
			campagna={nomi.get(uscita.campagnaId) ?? ""}
			thumb={thumb}
		/>
	);

	// Sul telefono: un elenco per giorno. Nel mese solo i giorni con qualcosa.
	const elenco = () => {
		const list = mese ? days.filter(d => d.slice(0, 7) === month && byDay.has(d)) : days;
		if (list.length === 0) return <p className="hint pub-cal-empty">Nessuna uscita in questo mese.</p>;
		return (
			<div className="pub-cal-list">
				{list.map(day => {
					const uscite = byDay.get(day) ?? [];
					return (
						<section
							key={day}
							className={cx("pub-cal-list-day", day === today && "today")}
							data-testid="pub-cal-day"
							data-day={day}
						>
							<h3 className="pub-cal-list-head">
								{capital(LONG_DAY.format(at(day)))}
								{day === today ? <span className="pub-today"> · oggi</span> : null}
							</h3>
							{uscite.length ? (
								<div className="pub-cal-list-items">{uscite.map(u => casella(u, false))}</div>
							) : (
								<p className="hint">Niente in programma.</p>
							)}
						</section>
					);
				})}
			</div>
		);
	};

	const griglia = () => (
		<div
			className={cx("pub-cal-grid", mese ? "pub-cal-month" : "pub-cal-week")}
			role="grid"
			aria-label={mese ? "Le uscite del mese" : "Le uscite della settimana"}
		>
			{mese
				? WEEKDAYS.map(name => (
						<span key={name} className="tv-weekday" role="columnheader">
							{name}
						</span>
					))
				: null}
			{days.map(day => {
				const uscite = byDay.get(day) ?? [];
				return (
					<div
						key={day}
						role="gridcell"
						className={cx(
							"pub-day",
							day === today && "today",
							mese && day.slice(0, 7) !== month && "outside"
						)}
						data-testid="pub-cal-day"
						data-day={day}
						aria-label={`${capital(LONG_DAY.format(at(day)))}: ${uscite.length === 1 ? "1 uscita" : `${uscite.length} uscite`}`}
					>
						<span className="pub-day-head">
							{mese ? at(day).getUTCDate() : DAY_HEAD.format(at(day))}
							{day === today ? <span className="pub-today"> · oggi</span> : null}
						</span>
						{uscite.map(u => casella(u, !mese))}
					</div>
				);
			})}
		</div>
	);

	return (
		<section className="page pub-page" data-testid="pub-cal" data-vista={mese ? "mese" : "settimana"}>
			<PubblicazioniHead orgId={orgId} />
			{error ? <ErrorState message={error} onRetry={reload} /> : null}
			{pubblicazioni ? (
				<>
					<div className="tv-toolbar pub-toolbar">
						<div className="tv-month">
							<Button
								variant="secondary"
								icon={ChevronLeft}
								aria-label={mese ? "Mese prima" : "Settimana prima"}
								data-testid="pub-cal-prev"
								onClick={() => shift(-1)}
							/>
							<h2 className="tv-month-name" data-testid="pub-cal-titolo" aria-live="polite">
								{label}
							</h2>
							<Button
								variant="secondary"
								icon={ChevronRight}
								aria-label={mese ? "Mese dopo" : "Settimana dopo"}
								data-testid="pub-cal-next"
								onClick={() => shift(1)}
							/>
							<Button variant="secondary" data-testid="pub-cal-oggi" onClick={() => setRef(today)}>
								Oggi
							</Button>
						</div>
						<div className="tv-switch" role="group" aria-label="Settimana o mese" data-testid="pub-cal-vista">
							{(
								[
									[false, "Settimana", "pub-cal-settimana"],
									[true, "Mese", "pub-cal-mese"]
								] as [boolean, string, string][]
							).map(([value, text, testId]) => (
								<button
									key={testId}
									type="button"
									className={cx("tv-switch-btn", mese === value && "on")}
									aria-pressed={mese === value}
									data-testid={testId}
									onClick={() => setVista(value)}
								>
									{text}
								</button>
							))}
						</div>
					</div>
					{narrow ? elenco() : griglia()}
					<Card as="section" className="pub-sistemare" data-testid="pub-da-sistemare">
						<div className="pub-box-head">
							<h2 className="pub-box-title">Da sistemare</h2>
							<span className="pub-chips">
								{daSistemare.tardi.length ? (
									<Chip tone="err" data-testid="pub-sistemare-ritardo">
										{daSistemare.tardi.length} in ritardo
									</Chip>
								) : null}
								{daSistemare.senzaData.length ? (
									<Chip tone="neutral" data-testid="pub-sistemare-senza-data">
										{daSistemare.senzaData.length} senza data
									</Chip>
								) : null}
							</span>
						</div>
						{daSistemare.tardi.length === 0 && daSistemare.senzaData.length === 0 ? (
							<p className="hint">Niente da sistemare: ogni uscita ha la sua data, e nessuna è in ritardo.</p>
						) : (
							<ul className="pub-sistemare-list">
								{[...daSistemare.tardi, ...daSistemare.senzaData].map(uscita => (
									<li key={uscita.id}>
										<Link
											className="pub-sistemare-item"
											to={uscitaPage(orgId, uscita.id)}
											data-testid="pub-sistemare-uscita"
											data-id={uscita.id}
										>
											<CanaleIcon canale={uscita.canale} />
											<span className="pub-sistemare-text">
												<b>{nomi.get(uscita.campagnaId) ?? ""}</b> · {rigaTitolo(uscita)}
												{uscita.data ? <span className="hint"> · {quandoBreve(uscita)}</span> : null}
											</span>
											<StatoChip uscita={uscita} />
										</Link>
									</li>
								))}
							</ul>
						)}
					</Card>
				</>
			) : !error ? (
				<Loading />
			) : null}
		</section>
	);
}
