import { useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";

import {
	api,
	aziendaUrl,
	errorLines,
	GIORNI,
	type Agent,
	type Azienda,
	type Cadenza,
	type Giorno,
	type Obiettivo,
	type StatoObiettivo
} from "../api";
import Button from "../ui/Button";
import Card from "../ui/Card";
import { cx } from "../ui/cx";
import SaveBar from "../ui/SaveBar";
import Section from "../ui/Section";
import MarkdownField from "../ui/MarkdownField";

// Come in app/lib/azienda.js.
export const MISSIONE_MAX = 4000;
export const OBIETTIVI_MAX = 12;
const OBIETTIVO_TITOLO_MAX = 120;
const OBIETTIVO_DESCRIZIONE_MAX = 1000;

const STATI: [StatoObiettivo, string][] = [
	["attivo", "Attivo"],
	["in-pausa", "In pausa"],
	["raggiunto", "Raggiunto"]
];

const GIORNO_LABEL: Record<Giorno, string> = {
	lun: "lunedì",
	mar: "martedì",
	mer: "mercoledì",
	gio: "giovedì",
	ven: "venerdì",
	sab: "sabato",
	dom: "domenica"
};

/** Un obiettivo in modifica: `id` vuoto finché il server non gliene dà uno; il traguardo è il testo del campo. */
interface Draft extends Omit<Obiettivo, "traguardo"> {
	key: number;
	traguardo: string;
}

// Solo i campi che si modificano: il resto (misure, punti, avvisi) lo calcola il server.
type Editable = Pick<Obiettivo, "id" | "titolo" | "descrizione" | "scadenza" | "stato"> &
	Partial<Pick<Obiettivo, "destinatari" | "responsabile" | "traguardo" | "cadenza" | "giorno">>;
type Value = { missione: string; obiettivi: Editable[] };

let nextKey = 0;
const toDrafts = (obiettivi: Editable[]): Draft[] =>
	obiettivi.map(o => ({
		id: o.id,
		titolo: o.titolo,
		descrizione: o.descrizione,
		scadenza: o.scadenza,
		stato: o.stato,
		destinatari: o.destinatari ?? [],
		responsabile: o.responsabile ?? "",
		traguardo: o.traguardo === null || o.traguardo === undefined ? "" : String(o.traguardo),
		cadenza: o.cadenza ?? "manuale",
		giorno: o.giorno ?? "lun",
		key: ++nextKey
	}));

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Il traguardo scritto nel campo: vuoto è nessuno; un testo che non è un numero
// parte com'è, e il server dice che cosa non va.
function traguardoOf(text: string): number | string | null {
	const clean = text.trim().replace(",", ".");
	if (!clean) return null;
	const n = Number(clean);
	return Number.isFinite(n) ? n : text;
}

// Ciò che parte verso il server: le chiavi delle righe restano qui.
const payload = (missione: string, drafts: Draft[]) => ({
	missione,
	obiettivi: drafts.map(({ key: _key, id, traguardo, ...rest }) => ({
		...(id ? { id } : {}),
		...rest,
		traguardo: traguardoOf(traguardo)
	}))
});

// Coerenza fra i campi: il responsabile sta fra i destinatari e, senza di lui,
// il punto resta a mano.
function settle(draft: Draft): Draft {
	let next = draft;
	if (
		next.responsabile &&
		next.destinatari.length &&
		!next.destinatari.some(d => same(d, next.responsabile))
	)
		next = { ...next, responsabile: "" };
	if (!next.responsabile && next.cadenza !== "manuale") next = { ...next, cadenza: "manuale" };
	return next;
}

/**
 * Missione e obiettivi dell'azienda, in sezioni. Si salvano insieme (il
 * server li riceve interi). I valori di partenza si leggono una volta: gli
 * aggiornamenti dal vivo non cancellano ciò che si sta scrivendo.
 */
export default function AziendaForm({
	orgId,
	initial,
	agents
}: {
	orgId: string;
	initial: Value;
	// Gli agenti dell'organizzazione, per «Per chi» e «Responsabile».
	agents: Agent[];
}) {
	const [base, setBase] = useState(JSON.stringify(payload(initial.missione, toDrafts(initial.obiettivi))));
	const [missione, setMissione] = useState(initial.missione);
	const [drafts, setDrafts] = useState(() => toDrafts(initial.obiettivi));
	const [errors, setErrors] = useState<string[]>([]);
	const [saved, setSaved] = useState(false);
	const [pending, setPending] = useState(false);

	const dirty = JSON.stringify(payload(missione, drafts)) !== base;

	const edit = (key: number, change: Partial<Draft>) => {
		setSaved(false);
		setDrafts(list => list.map(d => (d.key === key ? settle({ ...d, ...change }) : d)));
	};

	// Chi si può scegliere: gli agenti attivi, e chi è già scelto anche se non lo è più.
	const names = (draft: Draft) => {
		const list = agents.filter(a => a.attivo).map(a => a.nome);
		for (const nome of [...draft.destinatari, draft.responsabile])
			if (nome && !list.some(n => same(n, nome))) list.push(nome);
		return list;
	};

	function toggleDestinatario(draft: Draft, nome: string) {
		const on = draft.destinatari.some(d => same(d, nome));
		edit(draft.key, {
			destinatari: on
				? draft.destinatari.filter(d => !same(d, nome))
				: [...draft.destinatari, nome]
		});
	}

	function reset() {
		const restored = JSON.parse(base) as Value;
		setMissione(restored.missione);
		setDrafts(toDrafts(restored.obiettivi));
		setErrors([]);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending || !dirty) return;
		setPending(true);
		setErrors([]);
		try {
			const next = await api<Azienda>("PUT", aziendaUrl(orgId), payload(missione, drafts));
			const fresh = toDrafts(next.obiettivi);
			setBase(JSON.stringify(payload(next.missione, fresh)));
			setMissione(next.missione);
			setDrafts(fresh);
			setSaved(true);
		} catch (failure) {
			setErrors(errorLines(failure));
		}
		setPending(false);
	}

	return (
		<form className="sections-form" onSubmit={submit} data-testid="azienda-form">
			<Card as="section" className="sections">
				<Section
					title="Missione"
					hint="Per che cosa lavora l'azienda. Ogni agente la legge all'inizio di ogni giro."
				>
					<MarkdownField
						label="Testo della missione"
						value={missione}
						onChange={text => {
							setSaved(false);
							setMissione(text);
						}}
						testId="missione"
						tabsId="missione"
						rows={6}
						maxLength={MISSIONE_MAX}
						placeholder="Facciamo QRevely: codici QR per le attività che…"
					/>
				</Section>
				<Section
					title="Obiettivi"
					hint={`Fino a ${OBIETTIVI_MAX}. Gli agenti leggono quelli attivi; quelli in pausa e raggiunti restano qui.`}
				>
					{drafts.length === 0 ? (
						<p className="hint" data-testid="obiettivi-vuoto">
							Nessun obiettivo.
						</p>
					) : (
						<ul className="obj-list">
							{drafts.map((draft, i) => {
								const options = draft.destinatari.length ? draft.destinatari : names(draft);
								const roster = names(draft);
								return (
									<li
										key={draft.key}
										className={cx("obj", draft.stato === "raggiunto" && "obj-done")}
										data-testid="obiettivo"
									>
										<div className="obj-field">
											<span className="obj-label">Titolo</span>
											<input
												className="field"
												data-testid="obiettivo-titolo"
												aria-label={`Titolo dell'obiettivo ${i + 1}`}
												maxLength={OBIETTIVO_TITOLO_MAX}
												required
												placeholder="Cento clienti entro dicembre"
												value={draft.titolo}
												onChange={event => edit(draft.key, { titolo: event.target.value })}
											/>
										</div>
										<div className="obj-field">
											<span className="obj-label">Descrizione</span>
											<textarea
												className="field"
												data-testid="obiettivo-descrizione"
												aria-label={`Descrizione dell'obiettivo ${i + 1}`}
												rows={2}
												maxLength={OBIETTIVO_DESCRIZIONE_MAX}
												placeholder="Descrizione, se serve"
												value={draft.descrizione}
												onChange={event => edit(draft.key, { descrizione: event.target.value })}
											/>
										</div>
										<div className="obj-two">
											<div className="obj-field">
												<span className="obj-label">Traguardo</span>
												<input
													className="field"
													inputMode="decimal"
													data-testid="obiettivo-traguardo"
													aria-label={`Traguardo dell'obiettivo ${i + 1}`}
													placeholder="50"
													value={draft.traguardo}
													onChange={event => edit(draft.key, { traguardo: event.target.value })}
												/>
												<span className="hint">
													Un numero, facoltativo: il responsabile lo misura a ogni punto.
												</span>
											</div>
											<div className="obj-field">
												<span className="obj-label">Scadenza</span>
												<input
													type="date"
													className="field obj-date"
													data-testid="obiettivo-scadenza"
													aria-label={`Scadenza dell'obiettivo ${i + 1}`}
													value={draft.scadenza}
													onChange={event => edit(draft.key, { scadenza: event.target.value })}
												/>
											</div>
										</div>
										<div className="obj-field">
											<span className="obj-label" id={`perchi-${draft.key}`}>
												Per chi
											</span>
											<div
												className="obj-chips"
												role="group"
												aria-labelledby={`perchi-${draft.key}`}
												data-testid="obiettivo-per-chi"
											>
												<button
													type="button"
													className={cx("pick-chip", draft.destinatari.length === 0 && "pick-on")}
													aria-pressed={draft.destinatari.length === 0}
													data-testid="obiettivo-per-chi-tutti"
													onClick={() => edit(draft.key, { destinatari: [] })}
												>
													Tutti
												</button>
												{roster.map(nome => {
													const on = draft.destinatari.some(d => same(d, nome));
													return (
														<button
															key={nome}
															type="button"
															className={cx("pick-chip", on && "pick-on")}
															aria-pressed={on}
															data-testid="obiettivo-per-chi-agente"
															onClick={() => toggleDestinatario(draft, nome)}
														>
															{nome}
														</button>
													);
												})}
											</div>
											<span className="hint">Entra nelle istruzioni solo di questi agenti.</span>
										</div>
										<div className="obj-two">
											<div className="obj-field">
												<span className="obj-label">Responsabile</span>
												<select
													className="field"
													data-testid="obiettivo-responsabile"
													aria-label={`Responsabile dell'obiettivo ${i + 1}`}
													value={draft.responsabile}
													onChange={event => edit(draft.key, { responsabile: event.target.value })}
												>
													<option value="">Nessuno</option>
													{options.map(nome => (
														<option key={nome} value={nome}>
															{nome}
														</option>
													))}
												</select>
												<span className="hint">
													Misura e propone i task, per sé e per chi gli sta sotto.
												</span>
											</div>
											<div className="obj-field">
												<span className="obj-label">Punto della situazione</span>
												<div className="obj-cadenza">
													<select
														className="field"
														data-testid="obiettivo-cadenza"
														aria-label={`Punto della situazione dell'obiettivo ${i + 1}`}
														disabled={!draft.responsabile}
														value={draft.cadenza}
														onChange={event =>
															edit(draft.key, { cadenza: event.target.value as Cadenza })
														}
													>
														<option value="manuale">Solo a mano</option>
														<option value="settimanale">Ogni settimana</option>
													</select>
													<select
														className="field"
														data-testid="obiettivo-giorno"
														aria-label={`Giorno del punto dell'obiettivo ${i + 1}`}
														disabled={!draft.responsabile || draft.cadenza !== "settimanale"}
														value={draft.giorno}
														onChange={event =>
															edit(draft.key, { giorno: event.target.value as Giorno })
														}
													>
														{GIORNI.map(g => (
															<option key={g} value={g}>
																{GIORNO_LABEL[g]}
															</option>
														))}
													</select>
												</div>
												<span className="hint">
													{draft.responsabile
														? "Ogni settimana il responsabile misura e propone i task; si può anche farlo a mano."
														: "Serve un responsabile."}
												</span>
											</div>
										</div>
										<div className="obj-field">
											<span className="obj-label" id={`stato-${draft.key}`}>
												Stato
											</span>
											<div
												className="obj-chips"
												role="radiogroup"
												aria-labelledby={`stato-${draft.key}`}
												data-testid="obiettivo-stato"
											>
												{STATI.map(([stato, label]) => (
													<label
														key={stato}
														className={cx("pick-chip", draft.stato === stato && "pick-on")}
													>
														<input
															type="radio"
															name={`stato-${draft.key}`}
															value={stato}
															data-testid={`obiettivo-stato-${stato}`}
															checked={draft.stato === stato}
															onChange={() => edit(draft.key, { stato })}
														/>
														{label}
													</label>
												))}
											</div>
										</div>
										<div className="obj-foot">
											<Button
												variant="ghost"
												icon={Trash2}
												data-testid="obiettivo-elimina"
												aria-label={`Elimina l'obiettivo ${i + 1}`}
												onClick={() => {
													setSaved(false);
													setDrafts(list => list.filter(d => d.key !== draft.key));
												}}
											>
												Elimina
											</Button>
										</div>
									</li>
								);
							})}
						</ul>
					)}
					<Button
						variant="secondary"
						icon={Plus}
						data-testid="obiettivo-aggiungi"
						disabled={drafts.length >= OBIETTIVI_MAX}
						onClick={() => {
							setSaved(false);
							setDrafts(list => [
								...list,
								...toDrafts([{ id: "", titolo: "", descrizione: "", stato: "attivo", scadenza: "" }])
							]);
						}}
					>
						Aggiungi un obiettivo
					</Button>
				</Section>
			</Card>
			{errors.length ? (
				<div className="alert form-alert" role="alert" data-testid="azienda-errori">
					{errors.map(line => (
						<p key={line} className="error-line">
							{line}
						</p>
					))}
				</div>
			) : null}
			{saved ? (
				<p className="alert ok form-alert" data-testid="azienda-salvata">
					Salvato.
				</p>
			) : null}
			<SaveBar
				message={dirty ? "Modifiche non salvate" : "Nessuna modifica"}
				onReset={reset}
				resetDisabled={!dirty || pending}
				submitLabel="Salva missione e obiettivi"
				submitDisabled={!dirty || pending}
				submitTestId="azienda-salva"
			/>
		</form>
	);
}
