import { useRef, useState, type KeyboardEvent } from "react";
import { Check, Plus, X } from "lucide-react";
import { Link } from "react-router";

import {
	api,
	attesaInput,
	phaseLabel,
	romeDay,
	segnaProntaUrl,
	taskPage,
	tasksUrl,
	type Attesa,
	type AttesaVista,
	type Task,
	type TipoAttesa
} from "../api";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import { ATTESA_ICON, attesaShort, giorno } from "./AttesaLine";

// Come ATTESE_MAX e TESTO_MAX in app/lib/attese.js.
export const ATTESE_MAX = 5;
const TESTO_MAX = 300;

const TIPI: [TipoAttesa, string][] = [
	["data", "Una data"],
	["task", "Un altro task"],
	["condizione", "Una condizione"]
];

const DAY = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short" });

/**
 * Un'attesa del modulo, non ancora salvata, come la vedrebbe la bacheca: la
 * data è soddisfatta da oggi (a Roma), il task se è già in Fatto.
 */
function draftView(attesa: Attesa, tasks: Task[] | null): AttesaVista {
	const other = attesa.tipo === "task" ? tasks?.find(t => t.id === attesa.taskId) : undefined;
	const soddisfatta =
		attesa.tipo === "data"
			? romeDay(Date.now()) >= (attesa.data ?? "")
			: attesa.tipo === "task" && other?.fase === "fatto";
	return {
		...attesa,
		id: "",
		fatta: null,
		soddisfatta,
		titolo: other?.titolo,
		fase: other?.fase
	};
}

/**
 * Una riga del riquadro: icona del tipo, che cosa aspetta (il task come link,
 * se `linked`), lo stato e, per chi può, «È pronto» e ✕.
 */
function AttesaRow({
	attesa,
	orgId,
	linked,
	disabled,
	onPronta,
	onTogli
}: {
	attesa: AttesaVista;
	orgId: string;
	linked: boolean;
	disabled?: boolean;
	onPronta?: () => void;
	onTogli?: () => void;
}) {
	const Icon = ATTESA_ICON[attesa.tipo];
	let body;
	if (attesa.tipo === "data") body = `Dal ${giorno(attesa.data, true)}`;
	else if (attesa.tipo === "task")
		body = attesa.eliminato ? (
			"Dopo un task eliminato"
		) : (
			<>
				Dopo{" "}
				{linked && attesa.taskId ? (
					<Link data-testid="attesa-task-link" to={taskPage(orgId, attesa.taskId)}>
						«{attesa.titolo ?? attesa.taskId}»
					</Link>
				) : (
					`«${attesa.titolo ?? attesa.taskId ?? ""}»`
				)}
				{attesa.fase ? ` (${phaseLabel(attesa.fase)})` : ""}
			</>
		);
	else body = attesa.testo;
	// La nota di una data o di un task (la scrive il dipendente che propone).
	const note = attesa.tipo !== "condizione" ? attesa.testo : "";

	return (
		<li
			className="attesa-row"
			data-testid="attesa-row"
			data-stato={attesa.soddisfatta ? "soddisfatta" : "in-attesa"}
		>
			<Icon size={15} className="attesa-row-icon" aria-hidden="true" />
			<div className="attesa-row-main">
				<span className="attesa-row-text">{body}</span>
				{note ? <span className="hint attesa-row-note">{note}</span> : null}
				{attesa.fatta ? (
					<span className="hint attesa-row-note">
						Segnata pronta da {attesa.fatta.da || "qualcuno"} il{" "}
						{DAY.format(attesa.fatta.il)}
					</span>
				) : null}
			</div>
			<div className="attesa-row-side">
				{attesa.soddisfatta ? (
					<Chip tone="ok">
						<Check size={12} aria-hidden="true" />
						soddisfatta
					</Chip>
				) : (
					<Chip tone="neutral">in attesa</Chip>
				)}
				{onPronta ? (
					<Button
						variant="secondary"
						className="attesa-pronta"
						data-testid="attesa-pronta"
						disabled={disabled}
						onClick={onPronta}
					>
						È pronto
					</Button>
				) : null}
				{onTogli ? (
					<button
						type="button"
						className="attesa-x"
						data-testid="attesa-togli"
						aria-label={`Togli l'attesa «${attesaShort(attesa)}»`}
						title="Togli l'attesa"
						disabled={disabled}
						onClick={onTogli}
					>
						<X size={15} aria-hidden="true" />
					</button>
				) : null}
			</div>
		</li>
	);
}

/**
 * «Aggiungi attesa»: il tipo, poi il giorno dal calendario, il task (fra quelli
 * dell'organizzazione, per titolo) o la condizione a parole. Invio aggiunge
 * l'attesa, non manda il modulo intorno. `onAdd` dice se è andata: allora i
 * campi si vuotano.
 */
function AttesaAdd({
	tasks,
	exclude,
	disabled,
	onNeedTasks,
	onAdd
}: {
	tasks: Task[] | null;
	exclude: Set<string>;
	disabled?: boolean;
	onNeedTasks?: () => void;
	onAdd: (attesa: Attesa) => boolean | Promise<boolean>;
}) {
	const [tipo, setTipo] = useState<TipoAttesa>("data");
	const [data, setData] = useState("");
	const [taskId, setTaskId] = useState("");
	const [testo, setTesto] = useState("");
	const [error, setError] = useState("");

	const options = [...(tasks ?? [])]
		.filter(task => !exclude.has(task.id))
		.sort((a, b) => a.titolo.localeCompare(b.titolo, "it"));

	async function add() {
		if (disabled) return;
		let attesa: Attesa;
		if (tipo === "data") {
			if (!data) return setError("Scegli il giorno");
			attesa = { tipo, data };
		} else if (tipo === "task") {
			if (!taskId) return setError("Scegli il task da aspettare");
			attesa = { tipo, taskId };
		} else {
			const text = testo.replace(/\s+/g, " ").trim();
			if (!text) return setError("Scrivi la condizione");
			attesa = { tipo, testo: text };
		}
		setError("");
		if (await onAdd(attesa)) {
			setData("");
			setTaskId("");
			setTesto("");
		}
	}

	// Invio in un campo aggiunge l'attesa: nel «Nuovo task» creerebbe il task.
	const onKey = (event: KeyboardEvent) => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		add();
	};

	return (
		<div className="attesa-add-box">
			<div className="attesa-add">
				<select
					className="field attesa-tipo"
					data-testid="attesa-tipo"
					aria-label="Che cosa aspetta"
					value={tipo}
					onChange={event => {
						const next = event.target.value as TipoAttesa;
						setTipo(next);
						setError("");
						if (next === "task") onNeedTasks?.();
					}}
				>
					{TIPI.map(([value, label]) => (
						<option key={value} value={value}>
							{label}
						</option>
					))}
				</select>
				{tipo === "data" ? (
					<input
						type="date"
						className="field attesa-valore"
						data-testid="attesa-data"
						aria-label="Pronto dal giorno"
						min={romeDay(Date.now())}
						value={data}
						onChange={event => setData(event.target.value)}
						onKeyDown={onKey}
					/>
				) : null}
				{tipo === "task" ? (
					<select
						className="field attesa-valore"
						data-testid="attesa-task"
						aria-label="Il task da aspettare"
						value={taskId}
						onChange={event => setTaskId(event.target.value)}
					>
						<option value="">{tasks ? "Scegli il task…" : "Carico i task…"}</option>
						{options.map(task => (
							<option key={task.id} value={task.id}>
								{task.titolo} ({phaseLabel(task.fase)})
							</option>
						))}
					</select>
				) : null}
				{tipo === "condizione" ? (
					<input
						className="field attesa-valore"
						data-testid="attesa-testo"
						aria-label="La condizione"
						maxLength={TESTO_MAX}
						placeholder="dopo il rilascio delle modifiche…"
						value={testo}
						onChange={event => setTesto(event.target.value)}
						onKeyDown={onKey}
					/>
				) : null}
				<Button
					variant="secondary"
					icon={Plus}
					data-testid="attesa-aggiungi"
					disabled={disabled}
					onClick={add}
				>
					Aggiungi attesa
				</Button>
			</div>
			{error ? (
				<p className="alert attesa-add-error" role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}

/**
 * La sezione «Attese» del modulo «Nuovo task», facoltativa: le attese restano
 * nella bozza e partono con il task. `tasks`: quelli della bacheca, per la
 * tendina.
 */
export function AtteseFields({
	value,
	tasks,
	onChange
}: {
	value: Attesa[];
	tasks: Task[] | null;
	onChange: (value: Attesa[]) => void;
}) {
	const exclude = new Set(value.map(attesa => attesa.taskId ?? "").filter(Boolean));
	return (
		<div className="tf attese-fields" data-testid="attese-fields">
			<span className="tf-label">Attese</span>
			<span className="hint">
				Facoltative: finché non sono soddisfatte il task resta «In attesa» nel Backlog.
			</span>
			{value.length > 0 ? (
				<ul className="attese-list">
					{value.map((attesa, index) => (
						<AttesaRow
							key={`${index}-${attesa.tipo}`}
							attesa={draftView(attesa, tasks)}
							orgId=""
							linked={false}
							onTogli={() => onChange(value.filter((_, i) => i !== index))}
						/>
					))}
				</ul>
			) : null}
			{value.length < ATTESE_MAX ? (
				<AttesaAdd
					tasks={tasks}
					exclude={exclude}
					onAdd={attesa => {
						onChange([...value, attesa]);
						return true;
					}}
				/>
			) : (
				<p className="hint">Al più {ATTESE_MAX} attese per task.</p>
			)}
		</div>
	);
}

/**
 * Il riquadro «Attese» del dettaglio: tutte le attese con il loro stato. Chi
 * è almeno membro, solo nel Backlog, le toglie (✕), le aggiunge e segna «È
 * pronto» su una condizione o un task che manca. Ogni cambio si salva subito:
 * la lista intera, con gli `id`, così le «È pronto» date restano. Non c'è se
 * il task non ha attese e non si possono aggiungere.
 */
export default function AtteseBox({
	task,
	orgId,
	canWrite,
	onChanged
}: {
	task: Task;
	orgId: string;
	canWrite: boolean;
	onChanged: () => unknown;
}) {
	const [tasks, setTasks] = useState<Task[] | null>(null);
	const [pending, setPending] = useState(false);
	const busy = useRef(false);
	const [error, setError] = useState("");
	const attese = task.attese ?? [];
	const editable = canWrite && task.fase === "backlog";
	if (!editable && attese.length === 0) return null;

	// Ogni cambio manda la lista intera: i comandi restano fermi finché il
	// task non è riletto, altrimenti un secondo clic manderebbe la lista
	// vecchia e disfarebbe il primo. Il blocco è anche in un ref: due clic
	// nello stesso istante vedono ancora `pending` falso.
	async function run(fn: () => Promise<unknown>): Promise<boolean> {
		if (busy.current) return false;
		busy.current = true;
		setPending(true);
		setError("");
		try {
			try {
				await fn();
			} catch (failure) {
				setError(`Non salvato: ${(failure as Error).message}`);
				return false;
			}
			// Salvato: una rilettura che non riesce non è un errore del
			// salvataggio (la pagina mostra il suo avviso e riprova).
			try {
				await onChanged();
			} catch {
				// niente: il dettaglio dice già che la bacheca non risponde
			}
			return true;
		} finally {
			busy.current = false;
			setPending(false);
		}
	}

	// Solo le attese: titolo, agente, descrizione e avviso restano come sono.
	const save = (next: Attesa[]) =>
		run(() => api("PATCH", tasksUrl(orgId, task.id), { attese: next }));

	const loadTasks = () => {
		api<Task[]>("GET", tasksUrl(orgId)).then(setTasks, () => setTasks([]));
	};

	const exclude = new Set([
		task.id,
		...attese.map(attesa => attesa.taskId ?? "").filter(Boolean)
	]);

	return (
		<Card as="section" className="task-box attese-box" data-testid="attese-box">
			<h2 className="box-title">Attese</h2>
			{attese.length === 0 ? (
				<p className="hint" data-testid="attese-empty">
					Nessuna attesa: il task si può avviare quando vuoi.
				</p>
			) : (
				<ul className="attese-list">
					{attese.map(attesa => (
						<AttesaRow
							key={attesa.id}
							attesa={attesa}
							orgId={orgId}
							linked
							disabled={pending}
							onPronta={
								editable && !attesa.soddisfatta && attesa.tipo !== "data"
									? () => run(() => api("POST", segnaProntaUrl(orgId, task.id, attesa.id)))
									: undefined
							}
							onTogli={
								editable
									? () =>
											save(
												attese
													.filter(other => other.id !== attesa.id)
													.map(attesaInput)
											)
									: undefined
							}
						/>
					))}
				</ul>
			)}
			{error ? <p className="alert attesa-add-error">{error}</p> : null}
			{editable ? (
				attese.length < ATTESE_MAX ? (
					<AttesaAdd
						tasks={tasks}
						exclude={exclude}
						disabled={pending}
						onNeedTasks={loadTasks}
						onAdd={attesa => save([...attese.map(attesaInput), attesa])}
					/>
				) : (
					<p className="hint">Al più {ATTESE_MAX} attese per task.</p>
				)
			) : task.fase !== "backlog" ? (
				<p className="hint">Le attese si cambiano solo nel Backlog.</p>
			) : null}
		</Card>
	);
}
