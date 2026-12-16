import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FilePen, RefreshCw, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";

import {
	api,
	apiForm,
	canDo,
	documentiPage,
	documentiUrl,
	documentoFileUrl,
	isTextFormat,
	tasksUrl,
	useEvents,
	useRole,
	type Archivio,
	type Cartella,
	type Documento,
	type Task
} from "../api";
import DocMeta from "../components/documenti/DocMeta";
import { sizeError } from "../components/documenti/UploadForm";
import MarkdownField from "../components/MarkdownField";
import MarkdownText from "../components/MarkdownText";
import Button from "../ui/Button";
import Card from "../ui/Card";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

// Il testo modificato: al più 2 MB, come accetta il server.
const TEXT_MAX = 2 * 1024 * 1024;

// Le immagini che il browser mostra: le altre si scaricano.
const IMAGES = ["png", "jpg", "jpeg", "gif", "webp"];
// I video che il player del browser riproduce (il server li serve a intervalli).
const VIDEOS = ["mp4", "mov", "webm"];

const statusOf = (failure: unknown) => (failure as { status?: number }).status;
const messageOf = (failure: unknown) =>
	(failure as Error).message || "Qualcosa non ha funzionato";

/** L'anteprima: markdown, testo, immagine, video, PDF, o «Anteprima non disponibile». */
function Preview({
	orgId,
	documento,
	testo,
	error
}: {
	orgId: string;
	documento: Documento;
	// Il contenuto dei formati di testo; null finché non arriva.
	testo: string | null;
	error: string;
}) {
	// Con la data della modifica: un file sostituito si rilegge.
	const src = `${documentoFileUrl(orgId, documento.id)}?v=${documento.modificato}`;
	const { formato } = documento;

	if (isTextFormat(formato)) {
		if (testo === null) return error ? <ErrorState message={error} /> : <Loading />;
		if (!testo.trim()) return <p className="hint">Il documento è vuoto.</p>;
		return formato === "md" ? (
			<MarkdownText className="ar-md" text={testo} />
		) : (
			<pre className="ar-pre">{testo}</pre>
		);
	}
	if (IMAGES.includes(formato))
		return <img className="ar-img" src={src} alt={documento.titolo} />;
	// Un video parte solo quando lo si avvia: il file può pesare centinaia di MB.
	if (VIDEOS.includes(formato))
		return (
			<video
				className="ar-video"
				src={src}
				controls
				preload="metadata"
				aria-label={documento.titolo}
				data-testid="doc-preview-video"
			/>
		);
	// Il visore del PDF può mancare (l'app del Mac): sopra c'è sempre il link per scaricarlo.
	if (formato === "pdf")
		return (
			<>
				<p className="hint ar-pdf-note">
					Non si vede?{" "}
					<a
						href={documentoFileUrl(orgId, documento.id, true)}
						download={documento.file}
						data-testid="doc-preview-scarica"
					>
						Scarica il PDF
					</a>
				</p>
				<iframe className="ar-pdf" src={src} title={documento.titolo} />
			</>
		);
	return (
		<EmptyState
			title="Anteprima non disponibile"
			action={
				<a
					className="btn secondary"
					href={documentoFileUrl(orgId, documento.id, true)}
					download={documento.file}
					data-testid="doc-preview-scarica"
				>
					<Download size={15} aria-hidden="true" />
					Scarica
				</a>
			}
		>
			Questo formato si apre scaricando il file.
		</EmptyState>
	);
}

export default function DocumentoPage() {
	const { orgId = "", id = "" } = useParams();
	const docId = Number(id);
	const navigate = useNavigate();
	// Un lettore vede e scarica; modifica, sostituisce ed elimina solo un membro.
	const canWrite = canDo(useRole(orgId), "membro");
	const [doc, setDoc] = useState<Documento | null>(null);
	const [cartelle, setCartelle] = useState<Cartella[]>([]);
	const [loadError, setLoadError] = useState("");
	const [testo, setTesto] = useState<string | null>(null);
	const [previewError, setPreviewError] = useState("");
	const [taskGone, setTaskGone] = useState<boolean | null>(null);
	// Il testo nell'editor; null: non si modifica.
	const [draft, setDraft] = useState<string | null>(null);
	const [actionError, setActionError] = useState("");
	const [pending, setPending] = useState(false);
	const [asking, setAsking] = useState(false);
	const [taskTurn, setTaskTurn] = useState(0);
	const replace = useRef<HTMLInputElement>(null);
	const latest = useRef(0);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [next, archivio] = await Promise.all([
				api<Documento>("GET", documentiUrl(orgId, docId)),
				api<Archivio>("GET", documentiUrl(orgId))
			]);
			if (turn !== latest.current) return;
			setDoc(next);
			setCartelle(archivio.cartelle);
			setLoadError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			// Eliminato (anche da un'altra scheda): non c'è più niente da mostrare.
			if (statusOf(failure) === 404) {
				setDoc(null);
				setLoadError(messageOf(failure));
			} else setLoadError(OFFLINE);
		}
	}, [orgId, docId]);

	useEffect(() => {
		setDoc(null);
		setTesto(null);
		setDraft(null);
		setAsking(false);
		setActionError("");
		load();
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if (event.type === "documenti" && event.data.orgId === orgId) load();
		// Il task d'origine eliminato: il link diventa testo.
		else if (
			event.type === "task" &&
			event.data.orgId === orgId &&
			doc?.taskId &&
			event.data.id === doc.taskId
		)
			setTaskTurn(n => n + 1);
	});

	// Il contenuto dei formati di testo, riletto a ogni modifica del documento.
	const textual = doc !== null && isTextFormat(doc.formato);
	const version = doc ? `${doc.id}:${doc.modificato}:${doc.formato}` : "";
	useEffect(() => {
		if (!doc || !textual) {
			setTesto(null);
			return;
		}
		let gone = false;
		api<string>("GET", documentoFileUrl(orgId, doc.id)).then(
			text => {
				if (gone) return;
				setTesto(typeof text === "string" ? text : JSON.stringify(text, null, 2));
				setPreviewError("");
			},
			failure => {
				if (!gone) setPreviewError(messageOf(failure));
			}
		);
		return () => {
			gone = true;
		};
		// Si rilegge quando cambia la versione del documento, non a ogni ricarica.
	}, [orgId, version, textual]);

	// Il task d'origine c'è ancora? Se no, il suo titolo resta come testo. Un
	// task con lo stesso id ma un'altra data di creazione è un altro, rifatto
	// dopo che quello del documento è stato eliminato.
	const taskId = doc?.taskId ?? null;
	const taskCreato = doc?.taskCreato ?? null;
	useEffect(() => {
		setTaskGone(null);
		if (!taskId) return;
		let gone = false;
		api<Task>("GET", tasksUrl(orgId, taskId)).then(
			task => {
				if (!gone) setTaskGone(task.creato !== taskCreato);
			},
			failure => {
				if (!gone) setTaskGone(statusOf(failure) === 404 ? true : null);
			}
		);
		return () => {
			gone = true;
		};
	}, [orgId, taskId, taskCreato, taskTurn]);

	const list = documentiPage(
		orgId,
		doc?.cartellaId != null && cartelle.some(c => c.id === doc.cartellaId)
			? { cartella: doc.cartellaId }
			: {}
	);
	const crumb = (title?: string) => (
		<nav className="crumb" aria-label="Percorso" data-testid="crumb">
			<Link to={list} data-testid="doc-back">
				Documenti
			</Link>
			{title ? (
				<>
					<span aria-hidden="true">›</span>
					<span className="crumb-here" aria-current="page">
						{title}
					</span>
				</>
			) : null}
		</nav>
	);

	if (!doc)
		return (
			<section className="page ar-doc-page" data-testid="doc-page">
				{crumb()}
				{loadError ? <ErrorState message={loadError} onRetry={load} /> : <Loading />}
			</section>
		);

	async function act(work: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setActionError("");
		try {
			await work();
		} catch (failure) {
			setActionError(messageOf(failure));
		}
		setPending(false);
	}

	const save = () =>
		act(async () => {
			const text = draft ?? "";
			if (new Blob([text]).size > TEXT_MAX) throw new Error("Testo troppo lungo: al più 2 MB");
			const next = await api<Documento>("PUT", `${documentiUrl(orgId, doc.id)}/testo`, {
				testo: text
			});
			setTesto(text);
			setDraft(null);
			setDoc(next);
		});

	const replaceWith = (file: File) =>
		act(async () => {
			const tooBig = sizeError(file);
			if (tooBig) throw new Error(tooBig);
			const form = new FormData();
			form.append("file", file);
			const next = await apiForm<Documento>("PUT", `${documentiUrl(orgId, doc.id)}/file`, form);
			setDraft(null);
			setDoc(next);
		});

	const remove = () =>
		act(async () => {
			await api("DELETE", documentiUrl(orgId, doc.id));
			navigate(list, { replace: true });
		});

	const actions = (
		<div className="actions ar-actions" data-testid="doc-actions">
			<a
				className="btn secondary"
				href={documentoFileUrl(orgId, doc.id, true)}
				download={doc.file}
				data-testid="doc-scarica"
			>
				<Download size={15} aria-hidden="true" />
				Scarica
			</a>
			{canWrite && textual && draft === null ? (
				<Button
					variant="secondary"
					icon={FilePen}
					data-testid="doc-modifica"
					disabled={pending || testo === null}
					onClick={() => setDraft(testo ?? "")}
				>
					Modifica
				</Button>
			) : null}
			{canWrite ? (
				<>
					<Button
						variant="secondary"
						icon={RefreshCw}
						data-testid="doc-sostituisci"
						disabled={pending}
						onClick={() => replace.current?.click()}
					>
						Sostituisci
					</Button>
					<input
						ref={replace}
						type="file"
						hidden
						data-testid="doc-sostituisci-file"
						onChange={event => {
							const file = event.target.files?.[0];
							event.target.value = "";
							if (file) replaceWith(file);
						}}
					/>
					<Button
						variant="secondary"
						icon={Trash2}
						data-testid="doc-elimina"
						disabled={pending}
						onClick={() => setAsking(true)}
					>
						Elimina
					</Button>
				</>
			) : null}
		</div>
	);

	return (
		<section className="page ar-doc-page" data-testid="doc-page">
			{crumb(doc.titolo)}
			<DocMeta
				orgId={orgId}
				documento={doc}
				cartelle={cartelle}
				taskGone={taskGone}
				canWrite={canWrite}
				actions={actions}
				onSaved={setDoc}
			/>
			{loadError ? <ErrorState message={loadError} onRetry={load} /> : null}
			{canWrite && asking ? (
				<Card as="section" className="ar-confirm" data-testid="doc-elimina-box">
					<p className="hint">
						Elimini «{doc.titolo}»? Il documento e il suo file si cancellano, e non si torna
						indietro.
					</p>
					<div className="actions">
						<Button
							variant="danger"
							icon={Trash2}
							data-testid="doc-elimina-conferma"
							disabled={pending}
							onClick={remove}
						>
							Elimina
						</Button>
						<Button
							variant="secondary"
							data-testid="doc-elimina-annulla"
							disabled={pending}
							onClick={() => setAsking(false)}
						>
							Annulla
						</Button>
					</div>
				</Card>
			) : null}
			{actionError ? <ErrorState message={actionError} /> : null}
			{canWrite && draft !== null ? (
				<Card as="section" className="ar-editor" data-testid="doc-editor-box">
					{doc.formato === "md" ? (
						<MarkdownField
							label="Testo"
							value={draft}
							onChange={setDraft}
							testId="doc-editor"
							tabsId="doc-editor"
							rows={18}
						/>
					) : (
						<label className="tf">
							<span className="tf-label">Testo</span>
							<textarea
								className="field"
								data-testid="doc-editor"
								rows={18}
								spellCheck={false}
								value={draft}
								onChange={event => setDraft(event.target.value)}
							/>
						</label>
					)}
					<div className="actions">
						<Button data-testid="doc-salva" disabled={pending} onClick={save}>
							{pending ? "Salvo…" : "Salva"}
						</Button>
						<Button
							variant="secondary"
							data-testid="doc-annulla"
							disabled={pending}
							onClick={() => setDraft(null)}
						>
							Annulla
						</Button>
					</div>
				</Card>
			) : (
				<Card as="section" className="ar-preview" data-testid="doc-preview" data-formato={doc.formato}>
					<Preview orgId={orgId} documento={doc} testo={testo} error={previewError} />
				</Card>
			)}
		</section>
	);
}
