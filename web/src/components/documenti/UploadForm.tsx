import { useRef, useState, type FormEvent } from "react";
import { Upload } from "lucide-react";

import { apiForm, documentiUrl, type Cartella, type Documento } from "../../api";
import Button from "../../ui/Button";
import TagInput from "../../ui/TagInput";
import { folderOrder, folderPath } from "./FolderTree";

// Gli stessi limiti del server: un file più grande non parte nemmeno. I video
// (mp4, mov, webm, dall'estensione del nome) fino a 500 MB, il resto 25 MB.
export const MAX_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
export const VIDEO_FORMATS = ["mp4", "mov", "webm"];

const formatOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

export const isVideoFile = (name: string) => VIDEO_FORMATS.includes(formatOf(name));

/** Il messaggio del server per un file troppo grande; vuoto se il file va bene. */
export function sizeError(file: File): string {
	const video = isVideoFile(file.name);
	if (file.size <= (video ? MAX_VIDEO_BYTES : MAX_BYTES)) return "";
	return video
		? "File troppo grande: al più 500 MB per un video"
		: "File troppo grande: al più 25 MB";
}

/** Il titolo di partenza: il nome del file senza l'estensione. */
export const titleFromFile = (name: string) => name.replace(/\.[^.]+$/, "") || name;

/**
 * «Carica»: la scelta del file, con titolo (di partenza il nome del file),
 * cartella (di partenza quella aperta) e tag.
 */
export default function UploadForm({
	orgId,
	cartelle,
	cartellaAperta,
	onUploaded
}: {
	orgId: string;
	cartelle: Cartella[];
	// La cartella aperta nell'elenco; null: «Senza cartella».
	cartellaAperta: number | null;
	onUploaded: (documento: Documento) => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const [file, setFile] = useState<File | null>(null);
	const [titolo, setTitolo] = useState("");
	// Il titolo preso dal file: cambia col file finché non lo si riscrive.
	const [auto, setAuto] = useState("");
	const [cartella, setCartella] = useState("");
	const [tag, setTag] = useState<string[]>([]);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);

	function open() {
		setFile(null);
		setTitolo("");
		setAuto("");
		setCartella(cartellaAperta === null ? "" : String(cartellaAperta));
		setTag([]);
		setError("");
		if (input.current) input.current.value = "";
		dialog.current?.showModal();
	}

	function pick(next: File | null) {
		setFile(next);
		setError(next ? sizeError(next) : "");
		const title = next ? titleFromFile(next.name) : "";
		if (titolo === auto) setTitolo(title);
		setAuto(title);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		if (!file) {
			setError("Scegli un file");
			return;
		}
		const tooBig = sizeError(file);
		if (tooBig) {
			setError(tooBig);
			return;
		}
		setPending(true);
		setError("");
		const form = new FormData();
		form.append("titolo", titolo.trim());
		form.append("cartellaId", cartella);
		form.append("tag", tag.join(","));
		// Il file per ultimo: il server legge i campi mentre arriva il modulo.
		form.append("file", file);
		try {
			const documento = await apiForm<Documento>("POST", documentiUrl(orgId), form);
			dialog.current?.close();
			onUploaded(documento);
		} catch (failure) {
			setError((failure as Error).message || "Qualcosa non ha funzionato");
		}
		setPending(false);
	}

	return (
		<>
			<Button icon={Upload} data-testid="doc-carica" onClick={open}>
				Carica
			</Button>
			<dialog ref={dialog} className="dialog ar-upload" data-testid="doc-upload">
				<form className="dialog-body" onSubmit={submit}>
					<h2 className="dialog-title">Carica un documento</h2>
					<label className="tf">
						<span className="tf-label">File</span>
						<input
							ref={input}
							type="file"
							className="field ar-file"
							data-testid="doc-upload-file"
							onChange={event => pick(event.target.files?.[0] ?? null)}
						/>
						<span className="hint">Un file per volta, al più 25 MB (un video mp4, mov o webm fino a 500 MB).</span>
					</label>
					<label className="tf">
						<span className="tf-label">Titolo</span>
						<input
							className="field"
							data-testid="doc-upload-titolo"
							value={titolo}
							maxLength={200}
							placeholder="Di partenza il nome del file"
							onChange={event => setTitolo(event.target.value)}
						/>
					</label>
					<label className="tf">
						<span className="tf-label">Cartella</span>
						<select
							className="field"
							data-testid="doc-upload-cartella"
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
							testId="doc-upload-tag"
						/>
					</div>
					{error ? <p className="alert">{error}</p> : null}
					<div className="actions">
						<Button type="submit" data-testid="doc-upload-invia" disabled={pending}>
							{pending ? "Carico…" : "Carica"}
						</Button>
						<Button
							variant="secondary"
							data-testid="doc-upload-annulla"
							onClick={() => dialog.current?.close()}
						>
							Annulla
						</Button>
					</div>
				</form>
			</dialog>
		</>
	);
}
