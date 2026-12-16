import { useState } from "react";
import { Ban, Check, GitCompare, Pencil, TriangleAlert } from "lucide-react";
import { Link } from "react-router";

import {
	api,
	notaPage,
	noteUrl,
	taskPage,
	tipoNotaLabel,
	type Nota,
	type NotaBreve
} from "../../api";
import Button from "../../ui/Button";
import ErrorState from "../../ui/ErrorState";
import { dateTime, shortDate } from "../taskviews/shared";
import NotaEditor from "./NotaEditor";
import { messageOf, PuntoNota } from "./shared";

/** Il titolo di un'altra nota come link; se non si conosce, «una nota». */
function AltraNota({
	orgId,
	id,
	titoli
}: {
	orgId: string;
	id: number;
	titoli: Map<number, string>;
}) {
	const titolo = titoli.get(id);
	return <Link to={notaPage(orgId, id)}>{titolo ? `«${titolo}»` : "una nota"}</Link>;
}

/**
 * Una nota della coda: chi l'ha scritta e in quale task, le prime righe e,
 * per un membro, Conferma (o, per una proposta di aggiornamento, il
 * confronto con la nota da cambiare), Correggi e Scarta.
 */
function RigaDaRivedere({
	orgId,
	nota,
	colore,
	titoli,
	argomenti,
	canWrite,
	onChanged
}: {
	orgId: string;
	nota: NotaBreve;
	colore: string;
	titoli: Map<number, string>;
	argomenti: string[];
	canWrite: boolean;
	onChanged: () => void;
}) {
	// La nota intera, per correggerla; null: non si corregge.
	const [intera, setIntera] = useState<Nota | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const proposta = nota.sostituisce !== null;
	const fonte = nota.fonte ?? { tipo: "persona", nome: "" };

	async function act(work: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await work();
		} catch (failure) {
			setError(messageOf(failure));
		}
		setPending(false);
	}

	const cambia = (campi: Record<string, unknown>) =>
		act(async () => {
			await api("PATCH", noteUrl(orgId, nota.id), campi);
			onChanged();
		});

	return (
		<li
			className={nota.contrasto !== null ? "cv-queue-row cv-contrasto" : "cv-queue-row"}
			data-testid="cervello-nota-riga"
			data-id={nota.id}
			data-contrasto={nota.contrasto !== null ? "1" : undefined}
		>
			<div className="cv-queue-head">
				<PuntoNota stato={nota.stato} colore={colore} />
				<Link className="cv-note-title" to={notaPage(orgId, nota.id)}>
					{nota.titolo}
				</Link>
				<span className="cv-queue-tags">
					<span className="cv-note-topic">{nota.argomento}</span>
					<span className="cv-note-type">{tipoNotaLabel(nota.tipo).toLowerCase()}</span>
				</span>
			</div>
			{nota.contrasto !== null ? (
				<p className="cv-flag cv-flag-warn">
					<TriangleAlert size={14} aria-hidden="true" />
					<span>
						In contrasto con <AltraNota orgId={orgId} id={nota.contrasto} titoli={titoli} />
					</span>
				</p>
			) : null}
			{proposta ? (
				<p className="cv-flag">
					<GitCompare size={14} aria-hidden="true" />
					<span>
						Proposta di aggiornamento di{" "}
						<AltraNota orgId={orgId} id={nota.sostituisce!} titoli={titoli} />
					</span>
				</p>
			) : null}
			{nota.anteprima ? <p className="cv-queue-text">{nota.anteprima}</p> : null}
			<p className="hint cv-queue-source">
				{fonte.nome || "Senza fonte"}
				{fonte.tipo === "dipendente" ? " · dipendente" : ""}
				{fonte.taskId ? (
					<>
						{" · "}
						<Link to={taskPage(orgId, fonte.taskId)}>{fonte.taskTitolo || fonte.taskId}</Link>
					</>
				) : null}
				{nota.creato ? <span title={dateTime(nota.creato)}> · {shortDate(nota.creato)}</span> : null}
			</p>
			{canWrite && intera ? (
				<NotaEditor
					iniziale={{
						titolo: intera.titolo,
						argomento: intera.argomento,
						tipo: intera.tipo,
						testo: intera.testo
					}}
					argomenti={argomenti}
					proposta={proposta}
					saveLabel={proposta ? "Salva la proposta" : "Conferma con le correzioni"}
					onCancel={() => setIntera(null)}
					onSave={async campi => {
						await api(
							"PATCH",
							noteUrl(orgId, nota.id),
							proposta
								? { tipo: campi.tipo, testo: campi.testo }
								: { ...campi, stato: "confermata" }
						);
						setIntera(null);
						onChanged();
					}}
				/>
			) : canWrite ? (
				<div className="actions cv-queue-actions">
					{proposta ? (
						<Link
							className="btn"
							to={notaPage(orgId, nota.id)}
							data-testid="nota-confronta"
						>
							<GitCompare size={15} aria-hidden="true" />
							Confronta e applica
						</Link>
					) : (
						<Button
							icon={Check}
							data-testid="nota-conferma"
							disabled={pending}
							onClick={() => cambia({ stato: "confermata" })}
						>
							Conferma
						</Button>
					)}
					<Button
						variant="secondary"
						icon={Pencil}
						data-testid="nota-modifica"
						disabled={pending}
						onClick={() =>
							act(async () => setIntera(await api<Nota>("GET", noteUrl(orgId, nota.id))))
						}
					>
						Correggi
					</Button>
					<Button
						variant="secondary"
						icon={Ban}
						data-testid="nota-scarta"
						disabled={pending}
						onClick={() => cambia({ stato: "scartata" })}
					>
						Scarta
					</Button>
				</div>
			) : null}
			{error ? <ErrorState message={error} /> : null}
		</li>
	);
}

/**
 * La coda delle note da rivedere: quelle in contrasto con una confermata in
 * cima (l'ordine lo dà il server), poi le altre, le più recenti prima.
 */
export default function CodaDaRivedere({
	orgId,
	note,
	colore,
	titoli,
	argomenti,
	canWrite,
	onChanged
}: {
	orgId: string;
	note: NotaBreve[];
	colore: (argomento: string) => string;
	titoli: Map<number, string>;
	argomenti: string[];
	canWrite: boolean;
	onChanged: () => void;
}) {
	return (
		<ul className="cv-queue">
			{note.map(nota => (
				<RigaDaRivedere
					key={nota.id}
					orgId={orgId}
					nota={nota}
					colore={colore(nota.argomento)}
					titoli={titoli}
					argomenti={argomenti}
					canWrite={canWrite}
					onChanged={onChanged}
				/>
			))}
		</ul>
	);
}
