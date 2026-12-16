import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, FolderOpen, Hand, LoaderCircle } from "lucide-react";
import { Link } from "react-router";

import {
	api,
	documentoFileUrl,
	documentoPage,
	pubblicazioniUrl,
	taskPage,
	uscitaZipUrl,
	type Grafica,
	type Task,
	type UscitaDettaglio
} from "../../api";
import Button from "../../ui/Button";
import Card from "../../ui/Card";
import { cx } from "../../ui/cx";
import { CopyButton, isImage, isVideo, messageOf, Miniatura } from "./shared";

/** Chi può fare la grafica: i dipendenti attivi e quello proposto. */
export interface Grafici {
	agenti: string[];
	predefinito: string;
}

/**
 * «Chiedi la grafica»: un task nel Backlog per il dipendente scelto (di
 * partenza chi ha fatto le altre grafiche della campagna), per tutti i posti
 * vuoti dell'uscita.
 */
function ChiediGrafica({
	orgId,
	uscitaId,
	grafici,
	onChiesta
}: {
	orgId: string;
	uscitaId: number;
	grafici: Grafici;
	onChiesta: (task: Task) => void;
}) {
	const [open, setOpen] = useState(false);
	const [agente, setAgente] = useState(grafici.predefinito);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	if (grafici.agenti.length === 0)
		return <p className="hint">Nessun dipendente attivo a cui chiederla.</p>;

	if (!open)
		return (
			<Button
				variant="secondary"
				icon={Hand}
				data-testid="pub-chiedi-grafica"
				onClick={() => {
					setAgente(grafici.agenti.includes(grafici.predefinito) ? grafici.predefinito : grafici.agenti[0]);
					setError("");
					setOpen(true);
				}}
			>
				Chiedi la grafica
			</Button>
		);

	async function chiedi() {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			const task = await api<Task>("POST", `${pubblicazioniUrl(orgId, uscitaId)}/chiedi-grafica`, {
				agente
			});
			setOpen(false);
			onChiesta(task);
		} catch (failure) {
			setError(messageOf(failure));
		}
		setPending(false);
	}

	return (
		<div className="pub-chiedi" data-testid="pub-chiedi-box">
			<label className="tf">
				<span className="tf-label">A chi la chiedi</span>
				<select
					className="field"
					data-testid="pub-chiedi-agente"
					value={agente}
					onChange={event => setAgente(event.target.value)}
				>
					{grafici.agenti.map(nome => (
						<option key={nome} value={nome}>
							{nome}
						</option>
					))}
				</select>
			</label>
			<p className="hint">
				Nasce un task nel Backlog per tutti i posti vuoti di questa uscita: lo avvii tu.
			</p>
			{error ? <p className="alert">{error}</p> : null}
			<div className="actions">
				<Button data-testid="pub-chiedi-conferma" disabled={pending} onClick={chiedi}>
					{pending ? "Chiedo…" : "Chiedi"}
				</Button>
				<Button
					variant="secondary"
					data-testid="pub-chiedi-annulla"
					disabled={pending}
					onClick={() => setOpen(false)}
				>
					Annulla
				</Button>
			</div>
		</div>
	);
}

/** Una grafica grande: l'immagine o il player, il testo alternativo, «Scarica» e «Apri in archivio». */
function Visore({
	orgId,
	grafica,
	numero,
	children
}: {
	orgId: string;
	grafica: Grafica;
	// Il numero nella striscia; null se la grafica è una sola.
	numero: number | null;
	// Nel posto vuoto: «Chiedi la grafica».
	children?: ReactNode;
}) {
	const doc = grafica.documento;
	if (!doc)
		return (
			<div className="pub-visore pub-vuota" data-testid="pub-visore" data-vuota="">
				<p className="pub-vuota-title">
					{numero !== null ? `${numero}. ` : ""}
					{grafica.tipo === "video" ? "Manca il video" : "Manca la grafica"}
				</p>
				{grafica.descrizione ? (
					<p className="pub-vuota-text" data-testid="pub-grafica-descrizione">
						{grafica.descrizione}
					</p>
				) : (
					<p className="hint">Nessuna descrizione di cosa deve mostrare.</p>
				)}
				{children}
			</div>
		);
	const src = documentoFileUrl(orgId, doc.id);
	return (
		<div className="pub-visore" data-testid="pub-visore">
			{isImage(doc.formato) ? (
				<img className="pub-big" src={src} alt={grafica.alt || doc.titolo} />
			) : isVideo(doc.formato) ? (
				<video
					className="pub-big pub-video"
					src={src}
					controls
					preload="metadata"
					aria-label={grafica.alt || doc.titolo}
					data-testid="pub-video"
				/>
			) : (
				<p className="pub-big pub-thumb-file">{doc.file}</p>
			)}
			{grafica.alt ? (
				<div className="pub-alt">
					<p className="pub-alt-text">
						<b>Testo alternativo:</b> <span data-testid="pub-alt">{grafica.alt}</span>
					</p>
					<CopyButton text={grafica.alt} label="Copia" testId="pub-copia-alt" />
				</div>
			) : null}
			<div className="actions">
				<a
					className="btn"
					href={documentoFileUrl(orgId, doc.id, true)}
					download={doc.file}
					data-testid="pub-scarica"
				>
					<Download size={15} aria-hidden="true" />
					Scarica
				</a>
				<Link
					className="btn secondary"
					to={documentoPage(orgId, doc.id)}
					data-testid="pub-apri-archivio"
				>
					<FolderOpen size={15} aria-hidden="true" />
					Apri in archivio
				</Link>
			</div>
		</div>
	);
}

/**
 * «Scarica tutte»: un link allo zip, mai letto in memoria. Il server legge ogni
 * file prima del primo byte (con i video ci vuole un po'): finché il browser
 * non comincia a scaricare non si sa, quindi il pulsante dice «Preparo lo
 * zip…» per un tempo che cresce con i video, e intanto non riparte.
 */
function ScaricaTutte({ orgId, uscita }: { orgId: string; uscita: UscitaDettaglio }) {
	const [pending, setPending] = useState(false);
	const timer = useRef(0);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const video = uscita.grafiche.filter(g => isVideo(g.documento?.formato)).length;
	return (
		<>
			<a
				className={cx("btn", pending && "pub-pending")}
				href={uscitaZipUrl(orgId, uscita.id)}
				download
				aria-disabled={pending || undefined}
				data-testid="pub-scarica-tutte"
				data-pending={pending ? "" : undefined}
				onClick={event => {
					if (pending) {
						event.preventDefault();
						return;
					}
					setPending(true);
					window.clearTimeout(timer.current);
					timer.current = window.setTimeout(
						() => setPending(false),
						Math.min(60_000, 4000 + video * 15_000)
					);
				}}
			>
				{pending ? (
					<LoaderCircle size={15} className="spin" aria-hidden="true" />
				) : (
					<Download size={15} aria-hidden="true" />
				)}
				{pending ? "Preparo lo zip…" : "Scarica tutte (zip, numerate)"}
			</a>
			<span className="sr-only" role="status">
				{pending ? "Preparo lo zip: lo scaricamento parte da solo" : ""}
			</span>
		</>
	);
}

/**
 * Le grafiche della scheda: una sola, grande; più di una, una striscia in
 * ordine e, sotto, quella scelta in grande. Un posto vuoto dice cosa deve
 * contenere e, a chi può, «Chiedi la grafica».
 */
export default function GraficheStrip({
	orgId,
	uscita,
	grafici
}: {
	orgId: string;
	uscita: UscitaDettaglio;
	// null: niente «Chiedi la grafica» (un lettore, o un'uscita già pubblicata).
	grafici: Grafici | null;
}) {
	const { grafiche } = uscita;
	const [chosen, setChosen] = useState<number | null>(null);
	const [chiesta, setChiesta] = useState<Task | null>(null);
	if (grafiche.length === 0) return null;
	const selected = grafiche.find(g => g.id === chosen) ?? grafiche[0];
	const many = grafiche.length > 1;
	const piene = grafiche.filter(g => g.documento).length;
	const title = !many
		? grafiche[0].tipo === "video"
			? "Video"
			: "Immagine"
		: uscita.formato === "carosello"
			? `Slide · ${grafiche.length}, nell'ordine di pubblicazione`
			: `Grafiche · ${grafiche.length}, in ordine`;

	const chiedi =
		chiesta ? (
			<p className="alert ok pub-chiesta" role="status" data-testid="pub-chiesta">
				Chiesta a {chiesta.agente}:{" "}
				<Link to={taskPage(orgId, chiesta.id)}>{chiesta.titolo}</Link> (nel Backlog)
			</p>
		) : grafici ? (
			<ChiediGrafica orgId={orgId} uscitaId={uscita.id} grafici={grafici} onChiesta={setChiesta} />
		) : null;

	return (
		<Card as="section" className="pub-box pub-grafiche-box" data-testid="pub-grafiche-box">
			<div className="pub-box-head">
				<h2 className="pub-box-title">{title}</h2>
				{piene > 1 ? <ScaricaTutte orgId={orgId} uscita={uscita} /> : null}
			</div>
			{many ? (
				<ol className="pub-strip" data-testid="pub-grafiche">
					{grafiche.map((g, i) => (
						<li key={g.id}>
							<button
								type="button"
								className={cx("pub-strip-item", g.id === selected.id && "on")}
								data-testid="pub-grafica"
								data-id={g.id}
								aria-pressed={g.id === selected.id}
								aria-label={`${i + 1}: ${g.documento ? g.alt || g.documento.titolo : "posto vuoto"}`}
								onClick={() => setChosen(g.id)}
							>
								<Miniatura orgId={orgId} grafiche={[g]} />
								<span className="pub-strip-num" aria-hidden="true">
									{i + 1}
								</span>
							</button>
						</li>
					))}
				</ol>
			) : null}
			<Visore
				orgId={orgId}
				grafica={selected}
				numero={many ? grafiche.indexOf(selected) + 1 : null}
			>
				{chiedi}
			</Visore>
		</Card>
	);
}
