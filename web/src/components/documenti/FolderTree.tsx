import {
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type CSSProperties,
	type FormEvent
} from "react";
import { Folder, Inbox, Layers, MoreHorizontal, Plus } from "lucide-react";

import { api, cartelleUrl, type Cartella, type Documento } from "../../api";
import Button from "../../ui/Button";
import { cx } from "../../ui/cx";

/** Che cosa mostra l'elenco: tutti i documenti, quelli senza cartella o una cartella (con le sottocartelle). */
export type Selezione = "tutti" | "senza" | number;

/** Le cartelle in ordine d'albero: ogni madre seguita dalle sue figlie, per nome, con la profondità. */
export function folderOrder(cartelle: Cartella[]): { cartella: Cartella; depth: number }[] {
	const ids = new Set(cartelle.map(c => c.id));
	const children = new Map<number | null, Cartella[]>();
	for (const cartella of cartelle) {
		// Una madre che non c'è più: la cartella sta in cima.
		const padre = cartella.padreId !== null && ids.has(cartella.padreId) ? cartella.padreId : null;
		children.set(padre, [...(children.get(padre) ?? []), cartella]);
	}
	const out: { cartella: Cartella; depth: number }[] = [];
	const seen = new Set<number>();
	const walk = (padre: number | null, depth: number) => {
		const list = [...(children.get(padre) ?? [])].sort((a, b) =>
			a.nome.localeCompare(b.nome, "it", { sensitivity: "base" })
		);
		for (const cartella of list) {
			if (seen.has(cartella.id)) continue;
			seen.add(cartella.id);
			out.push({ cartella, depth });
			walk(cartella.id, depth + 1);
		}
	};
	walk(null, 0);
	return out;
}

/** La cartella `id` e tutte quelle che stanno dentro, a ogni livello. */
export function withDescendants(cartelle: Cartella[], id: number): Set<number> {
	const found = new Set([id]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const cartella of cartelle)
			if (cartella.padreId !== null && found.has(cartella.padreId) && !found.has(cartella.id)) {
				found.add(cartella.id);
				grew = true;
			}
	}
	return found;
}

/** «Marketing / Piani»: il percorso dalla cima; vuoto se la cartella non c'è. */
export function folderPath(cartelle: Cartella[], id: number | null): string {
	const byId = new Map(cartelle.map(c => [c.id, c]));
	const names: string[] = [];
	const seen = new Set<number>();
	for (let at = id; at !== null && byId.has(at) && !seen.has(at); at = byId.get(at)!.padreId) {
		seen.add(at);
		names.unshift(byId.get(at)!.nome);
	}
	return names.join(" / ");
}

// Quanti documenti ha ogni cartella, sottocartelle comprese.
function countsOf(cartelle: Cartella[], documenti: Documento[]): Map<number, number> {
	const byId = new Map(cartelle.map(c => [c.id, c]));
	const counts = new Map<number, number>();
	for (const doc of documenti) {
		const seen = new Set<number>();
		for (let at = doc.cartellaId; at !== null && byId.has(at) && !seen.has(at); at = byId.get(at)!.padreId) {
			seen.add(at);
			counts.set(at, (counts.get(at) ?? 0) + 1);
		}
	}
	return counts;
}

// Sotto i 720 px l'albero diventa una tendina sopra l'elenco.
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

type Mode = "nuova" | "rinomina" | "sposta" | "elimina";

// Che cosa si sta facendo: con «nuova» `id` è la madre (null: in cima),
// altrimenti la cartella stessa.
interface Editing {
	id: number | null;
	mode: Mode;
}

const MENU: [Mode, string][] = [
	["nuova", "Nuova sottocartella"],
	["rinomina", "Rinomina"],
	["sposta", "Sposta"],
	["elimina", "Elimina"]
];

/** Il pulsante «…» di una cartella e il suo menu. */
function FolderMenu({
	cartella,
	open,
	onOpen,
	onChoose
}: {
	cartella: Cartella;
	open: boolean;
	onOpen: (open: boolean) => void;
	onChoose: (mode: Mode) => void;
}) {
	const box = useRef<HTMLDivElement>(null);

	// Si chiude con un clic fuori o con Esc, come il menu delle organizzazioni.
	useEffect(() => {
		if (!open) return;
		const onClick = (event: MouseEvent) => {
			if (!box.current?.contains(event.target as Node)) onOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onOpen(false);
		};
		document.addEventListener("mousedown", onClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open, onOpen]);

	return (
		<div className="ar-menu-box" ref={box}>
			<button
				type="button"
				className="ar-menu-btn"
				data-testid="doc-folder-menu"
				data-id={cartella.id}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Azioni della cartella ${cartella.nome}`}
				onClick={() => onOpen(!open)}
			>
				<MoreHorizontal size={15} aria-hidden="true" />
			</button>
			{open ? (
				<div className="ar-menu" role="menu" data-testid="doc-folder-menu-list">
					{MENU.map(([mode, label]) => (
						<button
							key={mode}
							type="button"
							role="menuitem"
							className={cx("ar-menu-item", mode === "elimina" && "danger")}
							data-testid={`doc-folder-${mode}`}
							onClick={() => onChoose(mode)}
						>
							{label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

/** Il modulo sotto la cartella: nome, madre o conferma dell'eliminazione. */
function FolderForm({
	orgId,
	cartelle,
	editing,
	onDone,
	onCancel
}: {
	orgId: string;
	cartelle: Cartella[];
	editing: Editing;
	onDone: () => void;
	onCancel: () => void;
}) {
	const current =
		editing.mode === "nuova" ? null : (cartelle.find(c => c.id === editing.id) ?? null);
	const [nome, setNome] = useState(editing.mode === "rinomina" ? (current?.nome ?? "") : "");
	const [padre, setPadre] = useState(current?.padreId == null ? "" : String(current.padreId));
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	// Dove può andare: in cima o in una cartella che non sta dentro di lei.
	const targets = useMemo(() => {
		if (!current) return [];
		const inside = withDescendants(cartelle, current.id);
		return folderOrder(cartelle).filter(({ cartella }) => !inside.has(cartella.id));
	}, [cartelle, current]);

	if (editing.mode !== "nuova" && !current) return null;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			if (editing.mode === "nuova")
				await api("POST", cartelleUrl(orgId), { nome, padreId: editing.id });
			else if (editing.mode === "rinomina")
				await api("PATCH", cartelleUrl(orgId, current!.id), { nome });
			else if (editing.mode === "sposta")
				await api("PATCH", cartelleUrl(orgId, current!.id), {
					padreId: padre === "" ? null : Number(padre)
				});
			else await api("DELETE", cartelleUrl(orgId, current!.id));
			onDone();
		} catch (failure) {
			setError((failure as Error).message || "Qualcosa non ha funzionato");
			setPending(false);
		}
	}

	const madre = current ? folderPath(cartelle, current.padreId) : "";
	const where =
		editing.mode === "nuova" && editing.id !== null ? folderPath(cartelle, editing.id) : "";

	return (
		<form className="ar-folder-form" data-testid="doc-folder-form" onSubmit={submit}>
			{editing.mode === "nuova" || editing.mode === "rinomina" ? (
				<label className="ar-folder-field">
					<span className="hint">
						{editing.mode === "rinomina"
							? "Nuovo nome"
							: where
								? `Nuova cartella in «${where}»`
								: "Nuova cartella"}
					</span>
					<input
						className="field"
						data-testid="doc-folder-name"
						value={nome}
						maxLength={80}
						autoFocus
						onChange={event => setNome(event.target.value)}
					/>
				</label>
			) : null}
			{editing.mode === "sposta" ? (
				<label className="ar-folder-field">
					<span className="hint">Sposta «{current!.nome}» in</span>
					<select
						className="field"
						data-testid="doc-folder-parent"
						value={padre}
						onChange={event => setPadre(event.target.value)}
					>
						<option value="">In cima</option>
						{targets.map(({ cartella }) => (
							<option key={cartella.id} value={cartella.id}>
								{folderPath(cartelle, cartella.id)}
							</option>
						))}
					</select>
				</label>
			) : null}
			{editing.mode === "elimina" ? (
				<p className="hint ar-folder-confirm">
					{madre
						? `Elimini «${current!.nome}»? I documenti e le sottocartelle salgono in «${madre}».`
						: `Elimini «${current!.nome}»? Le sottocartelle salgono in cima e i documenti vanno in «Senza cartella».`}
				</p>
			) : null}
			{error ? <p className="alert ar-folder-alert">{error}</p> : null}
			<div className="actions">
				{editing.mode === "elimina" ? (
					<Button
						type="submit"
						variant="danger"
						data-testid="doc-folder-elimina-conferma"
						disabled={pending}
					>
						Elimina
					</Button>
				) : (
					<Button
						type="submit"
						data-testid="doc-folder-save"
						disabled={
							pending ||
							(editing.mode === "sposta"
								? padre === (current!.padreId === null ? "" : String(current!.padreId))
								: !nome.trim())
						}
					>
						{editing.mode === "sposta" ? "Sposta" : editing.mode === "nuova" ? "Crea" : "Salva"}
					</Button>
				)}
				<Button
					variant="secondary"
					data-testid="doc-folder-cancel"
					disabled={pending}
					onClick={onCancel}
				>
					Annulla
				</Button>
			</div>
		</form>
	);
}

interface Props {
	orgId: string;
	cartelle: Cartella[];
	documenti: Documento[];
	selected: Selezione;
	onSelect: (next: Selezione) => void;
	// Un membro crea, rinomina, sposta ed elimina le cartelle; un lettore no.
	canWrite: boolean;
	// Dopo una modifica: l'elenco si ricarica (arriva anche l'evento).
	onChanged: () => void;
}

/**
 * Le cartelle con i conteggi: «Tutti», «Senza cartella» e l'albero, ogni
 * cartella col suo menu. Sotto i 720 px una tendina, con il menu della
 * cartella scelta accanto.
 */
export default function FolderTree({
	orgId,
	cartelle,
	documenti,
	selected,
	onSelect,
	canWrite,
	onChanged
}: Props) {
	const narrow = useNarrow();
	const [menuFor, setMenuFor] = useState<number | null>(null);
	const [editing, setEditing] = useState<Editing | null>(null);
	const order = useMemo(() => folderOrder(cartelle), [cartelle]);
	const counts = useMemo(() => countsOf(cartelle, documenti), [cartelle, documenti]);
	const senza = documenti.filter(doc => doc.cartellaId === null).length;

	const choose = (cartella: Cartella, mode: Mode) => {
		setMenuFor(null);
		setEditing({ id: cartella.id, mode });
	};

	const done = () => {
		const finished = editing;
		setEditing(null);
		// La cartella aperta non c'è più: si apre la madre, che ora ha il suo contenuto.
		if (finished?.mode === "elimina" && finished.id === selected) {
			const padre = cartelle.find(c => c.id === finished.id)?.padreId ?? null;
			onSelect(padre ?? "tutti");
		}
		onChanged();
	};

	const form = (key: string) =>
		editing ? (
			<FolderForm
				key={key}
				orgId={orgId}
				cartelle={cartelle}
				editing={editing}
				onDone={done}
				onCancel={() => setEditing(null)}
			/>
		) : null;
	const editingKey = editing ? `${editing.mode}-${editing.id}` : "";

	const newButton = canWrite ? (
		<Button
			variant={narrow ? "secondary" : "ghost"}
			icon={Plus}
			className="ar-folder-new"
			data-testid="doc-folder-new"
			aria-label="Nuova cartella"
			onClick={() => {
				setMenuFor(null);
				setEditing({ id: null, mode: "nuova" });
			}}
		>
			Cartella
		</Button>
	) : null;

	if (narrow) {
		const current = typeof selected === "number" ? cartelle.find(c => c.id === selected) : undefined;
		return (
			<div className="ar-folder-bar">
				<div className="ar-folder-bar-top">
					<label className="ar-folder-select">
						<span className="sr-only">Cartella</span>
						<select
							className="field"
							data-testid="doc-folder-select"
							value={String(selected)}
							onChange={event => {
								const value = event.target.value;
								onSelect(value === "tutti" || value === "senza" ? value : Number(value));
							}}
						>
							<option value="tutti">Tutti ({documenti.length})</option>
							<option value="senza">Senza cartella ({senza})</option>
							{order.map(({ cartella }) => (
								<option key={cartella.id} value={cartella.id}>
									{folderPath(cartelle, cartella.id)} ({counts.get(cartella.id) ?? 0})
								</option>
							))}
						</select>
					</label>
					{canWrite && current ? (
						<FolderMenu
							cartella={current}
							open={menuFor === current.id}
							onOpen={open => setMenuFor(open ? current.id : null)}
							onChoose={mode => choose(current, mode)}
						/>
					) : null}
					{newButton}
				</div>
				{form(editingKey)}
			</div>
		);
	}

	const entry = (
		value: "tutti" | "senza",
		label: string,
		count: number,
		Icon: typeof Folder
	) => (
		<li>
			<div className="ar-folder-row">
				<button
					type="button"
					className={cx("ar-folder", selected === value && "on")}
					data-testid={`doc-folder-${value}`}
					aria-current={selected === value ? "true" : undefined}
					onClick={() => onSelect(value)}
				>
					<Icon size={15} aria-hidden="true" />
					<span className="ar-folder-name">{label}</span>
					<span className="ar-folder-count" data-testid="doc-folder-count">
						{count}
					</span>
				</button>
			</div>
		</li>
	);

	return (
		<nav className="box ar-tree" data-testid="doc-tree" aria-label="Cartelle">
			<ul className="ar-tree-list">
				{entry("tutti", "Tutti", documenti.length, Layers)}
				{entry("senza", "Senza cartella", senza, Inbox)}
				{order.map(({ cartella, depth }) => (
					<li key={cartella.id} style={{ "--depth": depth } as CSSProperties}>
						<div className="ar-folder-row ar-folder-nested">
							<button
								type="button"
								className={cx("ar-folder", selected === cartella.id && "on")}
								data-testid="doc-folder"
								data-id={cartella.id}
								aria-current={selected === cartella.id ? "true" : undefined}
								title={folderPath(cartelle, cartella.id)}
								onClick={() => onSelect(cartella.id)}
							>
								<Folder size={15} aria-hidden="true" />
								<span className="ar-folder-name">{cartella.nome}</span>
								<span className="ar-folder-count" data-testid="doc-folder-count">
									{counts.get(cartella.id) ?? 0}
								</span>
							</button>
							{canWrite ? (
								<FolderMenu
									cartella={cartella}
									open={menuFor === cartella.id}
									onOpen={open => setMenuFor(open ? cartella.id : null)}
									onChoose={mode => choose(cartella, mode)}
								/>
							) : null}
						</div>
						{editing && editing.id === cartella.id ? form(editingKey) : null}
					</li>
				))}
			</ul>
			{editing && editing.id === null ? form(editingKey) : newButton}
		</nav>
	);
}
