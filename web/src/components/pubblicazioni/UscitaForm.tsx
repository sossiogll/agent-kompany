import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, FolderOpen, Plus, Search, Trash2, Upload, X } from "lucide-react";

import {
	ACCOUNT_MAX,
	api,
	apiForm,
	AVVERTENZE_MAX,
	AVVERTENZA_MAX,
	CAMPAGNA_NOME_MAX,
	CANALI,
	documentiUrl,
	documentoFileUrl,
	FORMATI_USCITA,
	GRAFICA_TESTO_MAX,
	GRAFICHE_MAX,
	LINK_MAX,
	PRIMO_COMMENTO_MAX,
	pubblicazioniUrl,
	USCITA_TESTO_MAX,
	type Archivio,
	type Campagna,
	type Canale,
	type Documento,
	type FormatoUscita,
	type Grafica,
	type GraficaInput,
	type UscitaDettaglio,
	type UscitaInput
} from "../../api";
import Button from "../../ui/Button";
import { folderPath } from "../documenti/FolderTree";
import { isVideoFile, sizeError, titleFromFile } from "../documenti/UploadForm";
import { IMAGES, isImage, messageOf, VIDEOS } from "./shared";

const NUOVA = "nuova";

/** Per la ricerca: minuscole e senza accenti, come in Documenti. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const megabytes = (bytes: number) =>
	`${(bytes / 1024 / 1024).toLocaleString("it-IT", { maximumFractionDigits: 1 })} MB`;

/** Una grafica nel modulo: `file` è quello scelto da caricare al salvataggio. */
interface GraficaBozza {
	key: number;
	id?: number;
	tipo: "immagine" | "video";
	descrizione: string;
	alt: string;
	documentoId: number | null;
	stessaDi: number | null;
	// Il documento che la riempie ora, per mostrarlo.
	documento: Grafica["documento"];
	file: File | null;
}

interface Bozza {
	// L'id della campagna, «nuova» o vuoto (da scegliere).
	campagna: string;
	campagnaNome: string;
	campagnaLink: string;
	canale: Canale;
	account: string;
	formato: FormatoUscita;
	data: string;
	ora: string;
	testo: string;
	variante: string;
	primoCommento: string;
	link: string;
	// Una per riga.
	avvertenze: string;
	grafiche: GraficaBozza[];
}

let nextKey = 1;

// Le grafiche come le manda il modulo.
function graficheInput(grafiche: GraficaBozza[]): GraficaInput[] {
	return grafiche.map(g => ({
		...(g.id === undefined ? {} : { id: g.id }),
		tipo: g.tipo,
		descrizione: g.descrizione,
		alt: g.alt,
		documentoId: g.documentoId,
		stessaDi: g.stessaDi
	}));
}

function bozzaDi(uscita: UscitaDettaglio | undefined, campagne: Campagna[], campagnaId?: number): Bozza {
	if (!uscita)
		return {
			campagna:
				campagnaId !== undefined && campagne.some(c => c.id === campagnaId)
					? String(campagnaId)
					: campagne.length
						? ""
						: NUOVA,
			campagnaNome: "",
			campagnaLink: "",
			canale: "linkedin",
			account: "",
			formato: "post",
			data: "",
			ora: "",
			testo: "",
			variante: "",
			primoCommento: "",
			link: "",
			avvertenze: "",
			grafiche: []
		};
	return {
		campagna: String(uscita.campagnaId),
		campagnaNome: "",
		campagnaLink: "",
		canale: uscita.canale,
		account: uscita.account,
		formato: uscita.formato,
		data: uscita.data ?? "",
		ora: uscita.ora ?? "",
		testo: uscita.testo,
		variante: uscita.variante,
		primoCommento: uscita.primoCommento,
		link: uscita.link ?? "",
		avvertenze: uscita.avvertenze.join("\n"),
		grafiche: uscita.grafiche.map(g => ({
			key: nextKey++,
			id: g.id,
			tipo: g.tipo,
			descrizione: g.descrizione,
			alt: g.alt,
			documentoId: g.documentoId,
			stessaDi: g.stessaDi,
			documento: g.documento,
			file: null
		}))
	};
}

/**
 * La scelta di un documento dell'archivio per una grafica: le immagini (o i
 * video) con la ricerca come in Documenti; prima quelli della cartella della
 * campagna, poi i modificati più di recente.
 */
function DocPicker({
	orgId,
	tipo,
	cartellaId,
	onPick,
	onClose
}: {
	orgId: string;
	tipo: "immagine" | "video";
	cartellaId: number | null;
	onPick: (documento: Documento) => void;
	onClose: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const titleId = useId();
	const [archivio, setArchivio] = useState<Archivio | null>(null);
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");

	useEffect(() => {
		dialog.current?.showModal();
		let gone = false;
		api<Archivio>("GET", documentiUrl(orgId)).then(
			next => {
				if (!gone) setArchivio(next);
			},
			failure => {
				if (!gone) setError(messageOf(failure));
			}
		);
		return () => {
			gone = true;
		};
	}, [orgId]);

	const formati = tipo === "video" ? VIDEOS : IMAGES;
	const shown = useMemo(() => {
		if (!archivio) return [];
		const words = fold(query).trim();
		return archivio.documenti
			.filter(doc => formati.includes(doc.formato))
			.filter(
				doc =>
					!words ||
					fold(`${doc.titolo}\n${doc.file}\n${doc.tag.join(" ")}\n${doc.autore}`).includes(words)
			)
			.sort(
				(a, b) =>
					Number(b.cartellaId === cartellaId && cartellaId !== null) -
						Number(a.cartellaId === cartellaId && cartellaId !== null) ||
					b.modificato - a.modificato
			);
	}, [archivio, query, formati, cartellaId]);

	// Un elenco lungo non si mostra tutto: la ricerca lo stringe.
	const LIMIT = 60;

	// Fuori dal modulo dell'uscita: Invio nella ricerca non deve salvarla.
	return createPortal(
		<dialog
			ref={dialog}
			className="dialog pub-picker"
			data-testid="pub-doc-picker"
			aria-labelledby={titleId}
			onClose={onClose}
		>
			<div className="dialog-body">
				<h2 className="dialog-title" id={titleId}>
					{tipo === "video" ? "Scegli un video dall'archivio" : "Scegli un'immagine dall'archivio"}
				</h2>
				<label className="search pub-picker-search">
					<Search size={15} aria-hidden="true" />
					<span className="sr-only">Cerca documenti</span>
					<input
						type="search"
						data-testid="pub-doc-search"
						placeholder="Cerca…"
						value={query}
						autoFocus
						onChange={event => setQuery(event.target.value)}
					/>
				</label>
				{error ? <p className="alert">{error}</p> : null}
				{!archivio && !error ? <p className="hint">Caricamento…</p> : null}
				{archivio && shown.length === 0 ? (
					<p className="hint" data-testid="pub-doc-vuoto">
						{query.trim()
							? "Nessun documento trovato"
							: tipo === "video"
								? "Nessun video nell'archivio"
								: "Nessuna immagine nell'archivio"}
					</p>
				) : null}
				{shown.length ? (
					<ul className="pub-picker-list">
						{shown.slice(0, LIMIT).map(doc => (
							<li key={doc.id}>
								<button
									type="button"
									className="pub-picker-item"
									data-testid="pub-doc-option"
									data-id={doc.id}
									onClick={() => onPick(doc)}
								>
									{isImage(doc.formato) ? (
										<img
											className="pub-thumb pub-thumb-sm"
											src={documentoFileUrl(orgId, doc.id)}
											alt=""
											loading="lazy"
										/>
									) : (
										<span className="pub-thumb pub-thumb-sm pub-thumb-file">{doc.formato}</span>
									)}
									<span className="pub-picker-text">
										<span className="pub-picker-title">{doc.titolo}</span>
										<span className="hint">
											{[folderPath(archivio?.cartelle ?? [], doc.cartellaId), doc.file]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				) : null}
				{shown.length > LIMIT ? (
					<p className="hint">
						Ne vedi {LIMIT} di {shown.length}: cerca per trovare gli altri.
					</p>
				) : null}
				<div className="actions">
					<Button
						variant="secondary"
						data-testid="pub-doc-chiudi"
						onClick={() => dialog.current?.close()}
					>
						Annulla
					</Button>
				</div>
			</div>
		</dialog>,
		document.body
	);
}

/** Una grafica del modulo: tipo, descrizione, testo alternativo, documento; su, giù, togli. */
function GraficaFields({
	orgId,
	grafica,
	index,
	count,
	etichetta,
	onChange,
	onMove,
	onRemove,
	onChoose
}: {
	orgId: string;
	grafica: GraficaBozza;
	index: number;
	count: number;
	etichetta: string;
	onChange: (next: Partial<GraficaBozza>) => void;
	onMove: (delta: number) => void;
	onRemove: () => void;
	onChoose: () => void;
}) {
	const input = useRef<HTMLInputElement>(null);
	const [error, setError] = useState("");
	const nome = `${etichetta} ${index + 1}`;

	function pick(file: File | null) {
		if (!file) return;
		// Gli stessi limiti del server: i video fino a 500 MB, il resto 25 MB.
		const tooBig = sizeError(file);
		setError(tooBig);
		if (tooBig) return;
		const video = isVideoFile(file.name);
		// Il tipo segue il file scelto.
		onChange({ file, tipo: video ? "video" : "immagine" });
	}

	return (
		<li className="pub-form-grafica" data-testid="pub-form-grafica" data-index={index}>
			<div className="pub-form-grafica-head">
				<b>{nome}</b>
				<span className="pub-form-grafica-moves">
					<Button
						variant="ghost"
						icon={ArrowUp}
						aria-label={`Sposta su ${nome}`}
						data-testid="pub-form-grafica-su"
						disabled={index === 0}
						onClick={() => onMove(-1)}
					/>
					<Button
						variant="ghost"
						icon={ArrowDown}
						aria-label={`Sposta giù ${nome}`}
						data-testid="pub-form-grafica-giu"
						disabled={index === count - 1}
						onClick={() => onMove(1)}
					/>
					<Button
						variant="ghost"
						icon={Trash2}
						aria-label={`Togli ${nome}`}
						data-testid="pub-form-grafica-togli"
						onClick={onRemove}
					/>
				</span>
			</div>
			<div className="pub-form-row">
				<label className="tf">
					<span className="tf-label">Tipo</span>
					<select
						className="field"
						data-testid="pub-form-grafica-tipo"
						value={grafica.tipo}
						onChange={event => onChange({ tipo: event.target.value as GraficaBozza["tipo"] })}
					>
						<option value="immagine">Immagine</option>
						<option value="video">Video</option>
					</select>
				</label>
			</div>
			<div className="pub-form-row pub-form-row-wide">
				<label className="tf">
					<span className="tf-label">Cosa deve mostrare</span>
					<textarea
						className="field pub-form-text"
						rows={2}
						maxLength={GRAFICA_TESTO_MAX}
						data-testid="pub-form-grafica-descrizione"
						value={grafica.descrizione}
						onChange={event => onChange({ descrizione: event.target.value })}
					/>
				</label>
				<label className="tf">
					<span className="tf-label">Testo alternativo</span>
					<textarea
						className="field pub-form-text"
						rows={2}
						maxLength={GRAFICA_TESTO_MAX}
						data-testid="pub-form-grafica-alt"
						value={grafica.alt}
						onChange={event => onChange({ alt: event.target.value })}
					/>
				</label>
			</div>
			<div className="pub-form-doc">
				<span className="tf-label">Documento</span>
				<p className="pub-form-doc-now" data-testid="pub-form-grafica-documento">
					{grafica.file ? (
						<>
							Da caricare: <b>{grafica.file.name}</b> ({megabytes(grafica.file.size)}), va nella
							cartella della campagna
						</>
					) : grafica.documento ? (
						<>
							{isImage(grafica.documento.formato) ? (
								<img
									className="pub-thumb pub-thumb-sm"
									src={documentoFileUrl(orgId, grafica.documento.id)}
									alt=""
									loading="lazy"
								/>
							) : null}
							<b>{grafica.documento.titolo}</b>{" "}
							<span className="hint">{grafica.documento.file}</span>
						</>
					) : (
						<span className="hint">Vuota: manca ancora il documento</span>
					)}
				</p>
				<div className="actions">
					<Button
						variant="secondary"
						icon={FolderOpen}
						data-testid="pub-form-grafica-scegli"
						onClick={onChoose}
					>
						Scegli dall'archivio
					</Button>
					<Button
						variant="secondary"
						icon={Upload}
						data-testid="pub-form-grafica-carica"
						onClick={() => input.current?.click()}
					>
						Carica
					</Button>
					<input
						ref={input}
						type="file"
						hidden
						accept={grafica.tipo === "video" ? "video/mp4,video/quicktime,video/webm" : "image/*"}
						data-testid="pub-form-grafica-file"
						onChange={event => {
							const file = event.target.files?.[0] ?? null;
							event.target.value = "";
							pick(file);
						}}
					/>
					{grafica.file || grafica.documento ? (
						<Button
							variant="ghost"
							icon={X}
							data-testid="pub-form-grafica-svuota"
							onClick={() =>
								onChange(
									grafica.file
										? { file: null }
										: { documentoId: null, stessaDi: null, documento: null }
								)
							}
						>
							{grafica.file ? "Non caricare" : "Togli il documento"}
						</Button>
					) : null}
				</div>
				{error ? <p className="alert">{error}</p> : null}
			</div>
		</li>
	);
}

/**
 * Il modulo di un'uscita, per «Modifica» e (vuoto) per «Nuova uscita»:
 * campagna (una che c'è o una nuova), canale, account, formato, data e ora,
 * testo, variante, primo commento, link, avvertenze e le grafiche in ordine.
 * Un file caricato per una grafica va nella cartella della campagna: si carica
 * dopo aver salvato l'uscita, quando la campagna (anche nuova) ha la sua
 * cartella. Se un caricamento non riesce l'uscita resta salvata e `onSaved`
 * riceve l'avviso.
 */
export default function UscitaForm({
	orgId,
	campagne,
	uscita,
	campagnaId,
	onSaved,
	onCancel
}: {
	orgId: string;
	campagne: Campagna[];
	// L'uscita da modificare; senza, una nuova.
	uscita?: UscitaDettaglio;
	// Per una nuova: la campagna di partenza.
	campagnaId?: number;
	onSaved: (uscita: UscitaDettaglio, avviso: string) => void;
	onCancel: () => void;
}) {
	const [bozza, setBozza] = useState(() => bozzaDi(uscita, campagne, campagnaId));
	// Le grafiche all'apertura: se non le tocchi, «Salva» non le manda, così
	// non disfa una grafica agganciata nel frattempo (da Maria, o da un'altra
	// scheda).
	const [graficheDiPartenza] = useState(() => JSON.stringify(graficheInput(bozza.grafiche)));
	const [choosing, setChoosing] = useState<number | null>(null);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const set = (next: Partial<Bozza>) => setBozza(prev => ({ ...prev, ...next }));
	const setGrafica = (key: number, next: Partial<GraficaBozza>) =>
		setBozza(prev => ({
			...prev,
			grafiche: prev.grafiche.map(g => (g.key === key ? { ...g, ...next } : g))
		}));

	const ordinate = useMemo(
		() => [...campagne].sort((a, b) => a.nome.localeCompare(b.nome, "it", { sensitivity: "base" })),
		[campagne]
	);
	const scelta = campagne.find(c => String(c.id) === bozza.campagna) ?? null;
	const etichetta = bozza.formato === "carosello" ? "Slide" : "Grafica";
	const righe = bozza.avvertenze.split("\n").filter(riga => riga.trim()).length;

	function move(index: number, delta: number) {
		setBozza(prev => {
			const grafiche = [...prev.grafiche];
			const to = index + delta;
			if (to < 0 || to >= grafiche.length) return prev;
			[grafiche[index], grafiche[to]] = [grafiche[to], grafiche[index]];
			return { ...prev, grafiche };
		});
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		if (!bozza.campagna) {
			setError("Scegli la campagna");
			return;
		}
		setPending(true);
		setError("");
		const body: UscitaInput = {
			...(bozza.campagna === NUOVA
				? {
						campagna: {
							nome: bozza.campagnaNome.trim(),
							...(bozza.campagnaLink.trim() ? { link: bozza.campagnaLink.trim() } : {})
						}
					}
				: { campagnaId: Number(bozza.campagna) }),
			canale: bozza.canale,
			account: bozza.account,
			formato: bozza.formato,
			data: bozza.data || null,
			ora: bozza.ora || null,
			testo: bozza.testo,
			variante: bozza.variante,
			primoCommento: bozza.primoCommento,
			link: bozza.link.trim() || null,
			avvertenze: bozza.avvertenze.split("\n")
		};
		// Aggiunte, tolte, spostate, cambiate o con un file da caricare.
		const graficheToccate =
			bozza.grafiche.some(g => g.file) ||
			JSON.stringify(graficheInput(bozza.grafiche)) !== graficheDiPartenza;
		if (!uscita || graficheToccate) body.grafiche = graficheInput(bozza.grafiche);
		let saved: UscitaDettaglio;
		try {
			saved = uscita
				? await api<UscitaDettaglio>("PATCH", pubblicazioniUrl(orgId, uscita.id), body)
				: await api<UscitaDettaglio>("POST", pubblicazioniUrl(orgId), body);
		} catch (failure) {
			setError(messageOf(failure));
			setPending(false);
			return;
		}
		// L'uscita c'è: da qui in poi un errore non la fa rifare, diventa un avviso.
		let avviso = "";
		const caricati = new Map<number, number>();
		const cartellaId = saved.campagna?.cartellaId ?? null;
		for (const [i, g] of bozza.grafiche.entries()) {
			if (!g.file) continue;
			const form = new FormData();
			form.append("titolo", titleFromFile(g.file.name));
			form.append("cartellaId", cartellaId === null ? "" : String(cartellaId));
			form.append("tag", "");
			// Il file per ultimo: il server legge i campi mentre arriva il modulo.
			form.append("file", g.file);
			try {
				const documento = await apiForm<Documento>("POST", documentiUrl(orgId), form);
				caricati.set(i, documento.id);
			} catch (failure) {
				avviso = `L'uscita è salvata, ma «${g.file.name}» non si è caricato: ${messageOf(failure)}`;
				break;
			}
		}
		if (caricati.size) {
			try {
				saved = await api<UscitaDettaglio>("PUT", `${pubblicazioniUrl(orgId, saved.id)}/grafiche`, {
					grafiche: saved.grafiche.map((g, i) => ({
						id: g.id,
						tipo: g.tipo,
						descrizione: g.descrizione,
						alt: g.alt,
						documentoId: caricati.get(i) ?? g.documentoId,
						stessaDi: caricati.has(i) ? null : g.stessaDi
					}))
				});
			} catch (failure) {
				avviso = `L'uscita è salvata e i file sono nell'archivio, ma non sono agganciati alle grafiche: ${messageOf(failure)}`;
			}
		}
		setPending(false);
		onSaved(saved, avviso);
	}

	const chosen = bozza.grafiche.find(g => g.key === choosing);

	return (
		<form className="pub-form" data-testid="pub-form" onSubmit={submit}>
			<fieldset className="pub-form-sec">
				<legend className="pub-form-legend">L'uscita</legend>
				<div className="pub-form-row">
					<label className="tf">
						<span className="tf-label">Campagna</span>
						<select
							className="field"
							data-testid="pub-form-campagna"
							value={bozza.campagna}
							onChange={event => set({ campagna: event.target.value })}
						>
							{bozza.campagna === "" ? <option value="">Scegli…</option> : null}
							{ordinate.map(c => (
								<option key={c.id} value={c.id}>
									{c.nome}
								</option>
							))}
							<option value={NUOVA}>+ Nuova campagna</option>
						</select>
					</label>
					{bozza.campagna === NUOVA ? (
						<>
							<label className="tf">
								<span className="tf-label">Nome della campagna</span>
								<input
									className="field"
									data-testid="pub-form-campagna-nome"
									value={bozza.campagnaNome}
									maxLength={CAMPAGNA_NOME_MAX}
									placeholder="QR volantini"
									onChange={event => set({ campagnaNome: event.target.value })}
								/>
							</label>
							<label className="tf">
								<span className="tf-label">Link dell'articolo (facoltativo)</span>
								<input
									className="field"
									type="url"
									inputMode="url"
									data-testid="pub-form-campagna-link"
									value={bozza.campagnaLink}
									maxLength={LINK_MAX}
									placeholder="https://…"
									onChange={event => set({ campagnaLink: event.target.value })}
								/>
							</label>
						</>
					) : null}
				</div>
				{bozza.campagna === NUOVA ? (
					<p className="hint pub-form-note">
						La campagna nasce con la sua cartella nell'archivio, «Social/
						{bozza.campagnaNome.trim() || "nome"}».
					</p>
				) : null}
				<div className="pub-form-row">
					<label className="tf">
						<span className="tf-label">Canale</span>
						<select
							className="field"
							data-testid="pub-form-canale"
							value={bozza.canale}
							onChange={event => set({ canale: event.target.value as Canale })}
						>
							{CANALI.map(([id, label]) => (
								<option key={id} value={id}>
									{label}
								</option>
							))}
						</select>
					</label>
					<label className="tf">
						<span className="tf-label">Account</span>
						<input
							className="field"
							data-testid="pub-form-account"
							value={bozza.account}
							maxLength={ACCOUNT_MAX}
							placeholder="Pagina QRevely"
							onChange={event => set({ account: event.target.value })}
						/>
					</label>
					<label className="tf">
						<span className="tf-label">Formato</span>
						<select
							className="field"
							data-testid="pub-form-formato"
							value={bozza.formato}
							onChange={event => set({ formato: event.target.value as FormatoUscita })}
						>
							{FORMATI_USCITA.map(([id, label]) => (
								<option key={id} value={id}>
									{label}
								</option>
							))}
						</select>
					</label>
				</div>
				<div className="pub-form-row">
					<label className="tf">
						<span className="tf-label">Data</span>
						<input
							className="field"
							type="date"
							data-testid="pub-form-data"
							value={bozza.data}
							onChange={event => set({ data: event.target.value })}
						/>
					</label>
					<label className="tf">
						<span className="tf-label">Ora (di Roma)</span>
						<input
							className="field"
							type="time"
							data-testid="pub-form-ora"
							value={bozza.ora}
							onChange={event => set({ ora: event.target.value })}
						/>
					</label>
				</div>
				<p className="hint pub-form-note">
					Senza data l'uscita va in «Da sistemare»; l'ora senza la data non vale.
				</p>
			</fieldset>

			<fieldset className="pub-form-sec">
				<legend className="pub-form-legend">I testi</legend>
				<label className="tf">
					<span className="tf-head">
						<span className="tf-label">Testo</span>
						<span className="hint" aria-live="polite">
							{bozza.testo.length}/{USCITA_TESTO_MAX}
						</span>
					</span>
					<textarea
						className="field pub-form-text"
						rows={10}
						maxLength={USCITA_TESTO_MAX}
						data-testid="pub-form-testo"
						value={bozza.testo}
						onChange={event => set({ testo: event.target.value })}
					/>
				</label>
				<label className="tf">
					<span className="tf-head">
						<span className="tf-label">Variante (facoltativa)</span>
						<span className="hint" aria-live="polite">
							{bozza.variante.length}/{USCITA_TESTO_MAX}
						</span>
					</span>
					<textarea
						className="field pub-form-text"
						rows={5}
						maxLength={USCITA_TESTO_MAX}
						data-testid="pub-form-variante"
						value={bozza.variante}
						onChange={event => set({ variante: event.target.value })}
					/>
				</label>
				<label className="tf">
					<span className="tf-head">
						<span className="tf-label">Primo commento (facoltativo)</span>
						<span className="hint" aria-live="polite">
							{bozza.primoCommento.length}/{PRIMO_COMMENTO_MAX}
						</span>
					</span>
					<textarea
						className="field pub-form-text"
						rows={3}
						maxLength={PRIMO_COMMENTO_MAX}
						data-testid="pub-form-commento"
						value={bozza.primoCommento}
						onChange={event => set({ primoCommento: event.target.value })}
					/>
				</label>
				<label className="tf">
					<span className="tf-label">Link (facoltativo, con gli UTM)</span>
					<input
						className="field"
						type="url"
						inputMode="url"
						data-testid="pub-form-link"
						value={bozza.link}
						maxLength={LINK_MAX}
						placeholder="https://…"
						onChange={event => set({ link: event.target.value })}
					/>
				</label>
				<label className="tf">
					<span className="tf-head">
						<span className="tf-label">Prima di pubblicare (una avvertenza per riga)</span>
						<span className="hint" aria-live="polite">
							{righe}/{AVVERTENZE_MAX} righe, al più {AVVERTENZA_MAX} caratteri l'una
						</span>
					</span>
					<textarea
						className="field pub-form-text"
						rows={3}
						data-testid="pub-form-avvertenze"
						value={bozza.avvertenze}
						placeholder="Non prima delle 9:00, quando l'articolo va online."
						onChange={event => set({ avvertenze: event.target.value })}
					/>
				</label>
			</fieldset>

			<fieldset className="pub-form-sec">
				<legend className="pub-form-legend">
					{bozza.formato === "carosello" ? "Le slide" : "Le grafiche"}
				</legend>
				{bozza.grafiche.length === 0 ? (
					<p className="hint pub-form-note">
						Nessuna grafica. Aggiungine una per ogni immagine o video da pubblicare, nell'ordine.
					</p>
				) : (
					<ol className="pub-form-grafiche">
						{bozza.grafiche.map((g, i) => (
							<GraficaFields
								key={g.key}
								orgId={orgId}
								grafica={g}
								index={i}
								count={bozza.grafiche.length}
								etichetta={etichetta}
								onChange={next => setGrafica(g.key, next)}
								onMove={delta => move(i, delta)}
								onRemove={() =>
									set({ grafiche: bozza.grafiche.filter(other => other.key !== g.key) })
								}
								onChoose={() => setChoosing(g.key)}
							/>
						))}
					</ol>
				)}
				<div className="actions">
					<Button
						variant="secondary"
						icon={Plus}
						data-testid="pub-form-grafica-aggiungi"
						disabled={bozza.grafiche.length >= GRAFICHE_MAX}
						onClick={() =>
							set({
								grafiche: [
									...bozza.grafiche,
									{
										key: nextKey++,
										tipo: bozza.formato === "video" ? "video" : "immagine",
										descrizione: "",
										alt: "",
										documentoId: null,
										stessaDi: null,
										documento: null,
										file: null
									}
								]
							})
						}
					>
						Aggiungi {etichetta === "Slide" ? "una slide" : "una grafica"}
					</Button>
				</div>
				<p className="hint pub-form-note">
					Togliere una grafica non elimina il suo documento dall'archivio.
				</p>
			</fieldset>

			{error ? (
				<p className="alert pub-form-alert" role="alert" data-testid="pub-form-errore">
					{error}
				</p>
			) : null}
			<div className="actions">
				<Button type="submit" data-testid="pub-form-salva" disabled={pending}>
					{pending ? "Salvo…" : uscita ? "Salva" : "Crea l'uscita"}
				</Button>
				<Button
					variant="secondary"
					data-testid="pub-form-annulla"
					disabled={pending}
					onClick={onCancel}
				>
					Annulla
				</Button>
			</div>
			{chosen ? (
				<DocPicker
					orgId={orgId}
					tipo={chosen.tipo}
					cartellaId={scelta?.cartellaId ?? null}
					onClose={() => setChoosing(null)}
					onPick={documento => {
						setGrafica(chosen.key, {
							documentoId: documento.id,
							stessaDi: null,
							file: null,
							documento: {
								id: documento.id,
								titolo: documento.titolo,
								file: documento.file,
								formato: documento.formato
							}
						});
						setChoosing(null);
					}}
				/>
			) : null}
		</form>
	);
}
