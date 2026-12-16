import { useState, type FormEvent, type ReactNode } from "react";
import { Pencil } from "lucide-react";
import { Link } from "react-router";

import { api, documentiUrl, taskPage, type Cartella, type Documento } from "../../api";
import Button from "../../ui/Button";
import Card from "../../ui/Card";
import TagInput from "../../ui/TagInput";
import { dateTime } from "../taskviews/shared";
import { folderOrder, folderPath } from "./FolderTree";

const SIZE = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });

/** «820 byte», «12 KB», «1,2 MB». */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} byte`;
	if (bytes < 1024 * 1024) return `${SIZE.format(bytes / 1024)} KB`;
	return `${SIZE.format(bytes / (1024 * 1024))} MB`;
}

/** Il formato come si legge: «MD», «PDF»; «—» se il file non ha estensione. */
export const formatLabel = (formato: string) => (formato ? formato.toUpperCase() : "—");

/** Titolo, cartella e tag: si cambiano insieme, con Salva. */
function DetailsForm({
	orgId,
	documento,
	cartelle,
	onSaved,
	onCancel
}: {
	orgId: string;
	documento: Documento;
	cartelle: Cartella[];
	onSaved: (documento: Documento) => void;
	onCancel: () => void;
}) {
	const [titolo, setTitolo] = useState(documento.titolo);
	const [cartella, setCartella] = useState(
		documento.cartellaId === null ? "" : String(documento.cartellaId)
	);
	const [tag, setTag] = useState(documento.tag);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			const next = await api<Documento>("PATCH", documentiUrl(orgId, documento.id), {
				titolo,
				cartellaId: cartella === "" ? null : Number(cartella),
				tag
			});
			onSaved(next);
		} catch (failure) {
			setError((failure as Error).message || "Qualcosa non ha funzionato");
			setPending(false);
		}
	}

	return (
		<form className="ar-details" data-testid="doc-dettagli-form" onSubmit={submit}>
			<label className="tf">
				<span className="tf-label">Titolo</span>
				<input
					className="field"
					data-testid="doc-edit-titolo"
					value={titolo}
					maxLength={200}
					onChange={event => setTitolo(event.target.value)}
				/>
			</label>
			<label className="tf">
				<span className="tf-label">Cartella</span>
				<select
					className="field"
					data-testid="doc-edit-cartella"
					value={cartella}
					onChange={event => setCartella(event.target.value)}
				>
					<option value="">Senza cartella</option>
					{folderOrder(cartelle).map(({ cartella: c }) => (
						<option key={c.id} value={c.id}>
							{folderPath(cartelle, c.id)}
						</option>
					))}
				</select>
			</label>
			<div className="tf">
				<span className="tf-label">Tag</span>
				<TagInput
					values={tag}
					onChange={setTag}
					label="Aggiungi un tag"
					placeholder="seo, piano…"
					testId="doc-edit-tag"
				/>
			</div>
			{error ? <p className="alert">{error}</p> : null}
			<div className="actions">
				<Button
					type="submit"
					data-testid="doc-dettagli-salva"
					disabled={pending || !titolo.trim()}
				>
					Salva
				</Button>
				<Button
					variant="secondary"
					data-testid="doc-dettagli-annulla"
					disabled={pending}
					onClick={onCancel}
				>
					Annulla
				</Button>
			</div>
		</form>
	);
}

/**
 * In alto nella pagina del documento: il titolo con le azioni, poi autore,
 * task d'origine, cartella, tag, date e dimensione. Un membro cambia titolo,
 * cartella e tag da qui.
 */
export default function DocMeta({
	orgId,
	documento,
	cartelle,
	taskGone,
	canWrite,
	actions,
	onSaved
}: {
	orgId: string;
	documento: Documento;
	cartelle: Cartella[];
	// Il task d'origine non c'è più (eliminato, o rifatto con lo stesso id e
	// un'altra data di creazione): il suo titolo come testo. null: non si sa ancora.
	taskGone: boolean | null;
	canWrite: boolean;
	actions?: ReactNode;
	onSaved: (documento: Documento) => void;
}) {
	const [editing, setEditing] = useState(false);
	const cartella = folderPath(cartelle, documento.cartellaId);
	const taskLabel = documento.taskTitolo || documento.taskId || "";

	return (
		<>
			<header className="ar-doc-head">
				<h1 className="page-title" data-testid="doc-titolo">
					{documento.titolo}
				</h1>
				{actions}
			</header>
			<Card as="section" className="ar-meta" data-testid="doc-meta">
				<dl className="ar-meta-list">
					<div>
						<dt>Autore</dt>
						<dd data-testid="doc-meta-autore">
							{documento.autore || "—"}
							{documento.autoreTipo === "dipendente" ? (
								<span className="hint"> · dipendente</span>
							) : null}
						</dd>
					</div>
					{taskLabel ? (
						<div>
							<dt>Task</dt>
							<dd>
								{documento.taskId && taskGone === false ? (
									<Link data-testid="doc-task" to={taskPage(orgId, documento.taskId)}>
										{taskLabel}
									</Link>
								) : (
									<span data-testid="doc-task">
										{taskLabel}
										{taskGone ? <span className="hint"> · eliminato</span> : null}
									</span>
								)}
							</dd>
						</div>
					) : null}
					<div>
						<dt>Cartella</dt>
						<dd data-testid="doc-meta-cartella">{cartella || "Senza cartella"}</dd>
					</div>
					<div>
						<dt>Tag</dt>
						<dd data-testid="doc-meta-tag">
							{documento.tag.length ? (
								<span className="ar-tags">
									{documento.tag.map(t => (
										<span key={t} className="ar-tag">
											{t}
										</span>
									))}
								</span>
							) : (
								<span className="hint">Nessuno</span>
							)}
						</dd>
					</div>
					<div>
						<dt>Creato</dt>
						<dd>{dateTime(documento.creato)}</dd>
					</div>
					<div>
						<dt>Modificato</dt>
						<dd data-testid="doc-meta-modificato">
							{dateTime(documento.modificato)}
							{documento.modificatoDa ? ` · ${documento.modificatoDa}` : ""}
						</dd>
					</div>
					<div>
						<dt>File</dt>
						<dd>
							<span className="ar-file-name">{documento.file}</span>
							<span className="hint">
								{" "}
								· {formatLabel(documento.formato)} · {formatSize(documento.dimensione)}
							</span>
						</dd>
					</div>
				</dl>
				{canWrite ? (
					editing ? (
						<DetailsForm
							orgId={orgId}
							documento={documento}
							cartelle={cartelle}
							onSaved={next => {
								setEditing(false);
								onSaved(next);
							}}
							onCancel={() => setEditing(false)}
						/>
					) : (
						<div className="actions">
							<Button
								variant="secondary"
								icon={Pencil}
								data-testid="doc-dettagli"
								onClick={() => setEditing(true)}
							>
								Titolo, cartella e tag
							</Button>
						</div>
					)
				) : null}
			</Card>
		</>
	);
}
