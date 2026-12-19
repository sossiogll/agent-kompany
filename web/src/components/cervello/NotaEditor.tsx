import { useId, useState, type FormEvent } from "react";

import {
	NOTA_ARGOMENTO_MAX,
	NOTA_TESTO_MAX,
	NOTA_TITOLO_MAX,
	TIPI_NOTA,
	type TipoNota
} from "../../api";
import Button from "../../ui/Button";
import MarkdownField from "../../ui/MarkdownField";
import { messageOf } from "./shared";

/** Ciò che una persona scrive di una nota. */
export interface CampiNota {
	titolo: string;
	argomento: string;
	tipo: TipoNota;
	testo: string;
}

export const NOTA_VUOTA: CampiNota = { titolo: "", argomento: "", tipo: "fatto", testo: "" };

/**
 * Il modulo di una nota: titolo, argomento (uno di quelli che ci sono o uno
 * nuovo), tipo e testo in markdown. Per una proposta di aggiornamento solo
 * tipo e testo: titolo e argomento restano quelli della nota da cambiare.
 * Gli errori del server (titolo doppio, testo troppo lungo) restano sopra i
 * pulsanti; `onSave` li lancia.
 */
export default function NotaEditor({
	iniziale,
	argomenti,
	proposta = false,
	saveLabel,
	onSave,
	onCancel,
	testId = "nota-editor"
}: {
	iniziale: CampiNota;
	argomenti: string[];
	proposta?: boolean;
	saveLabel: string;
	onSave: (campi: CampiNota) => Promise<void>;
	onCancel: () => void;
	testId?: string;
}) {
	const id = useId();
	const [campi, setCampi] = useState(iniziale);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const set = (next: Partial<CampiNota>) => setCampi(prev => ({ ...prev, ...next }));

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			await onSave(campi);
		} catch (failure) {
			setError(messageOf(failure));
		}
		setPending(false);
	}

	return (
		<form className="cv-editor" data-testid={testId} onSubmit={submit}>
			{proposta ? (
				<p className="hint cv-editor-note">
					Titolo e argomento restano quelli della nota che la proposta vuole aggiornare.
				</p>
			) : (
				<div className="cv-editor-row">
					<label className="tf cv-editor-titolo">
						<span className="tf-label">Titolo</span>
						<input
							className="field"
							data-testid={`${testId}-titolo`}
							value={campi.titolo}
							maxLength={NOTA_TITOLO_MAX}
							required
							onChange={event => set({ titolo: event.target.value })}
						/>
					</label>
					<label className="tf">
						<span className="tf-label">Argomento</span>
						<input
							className="field"
							data-testid={`${testId}-argomento`}
							list={`${id}-argomenti`}
							value={campi.argomento}
							maxLength={NOTA_ARGOMENTO_MAX}
							placeholder="Generale"
							onChange={event => set({ argomento: event.target.value })}
						/>
						<datalist id={`${id}-argomenti`}>
							{argomenti.map(nome => (
								<option key={nome} value={nome} />
							))}
						</datalist>
					</label>
				</div>
			)}
			<label className="tf cv-editor-tipo">
				<span className="tf-label">Tipo</span>
				<select
					className="field"
					data-testid={`${testId}-tipo`}
					value={campi.tipo}
					onChange={event => set({ tipo: event.target.value as TipoNota })}
				>
					{TIPI_NOTA.map(([tipo, label]) => (
						<option key={tipo} value={tipo}>
							{label}
						</option>
					))}
				</select>
			</label>
			<MarkdownField
				label="Testo"
				value={campi.testo}
				onChange={testo => set({ testo })}
				testId={`${testId}-testo`}
				tabsId={testId}
				rows={10}
				maxLength={NOTA_TESTO_MAX}
				hint="In markdown. Per collegare un'altra nota scrivi [[Titolo della nota]]."
			/>
			{error ? (
				<p className="alert" role="alert" data-testid={`${testId}-errore`}>
					{error}
				</p>
			) : null}
			<div className="actions">
				<Button
					type="submit"
					data-testid={`${testId}-salva`}
					disabled={pending || (!proposta && !campi.titolo.trim())}
				>
					{pending ? "Salvo…" : saveLabel}
				</Button>
				<Button
					variant="secondary"
					data-testid={`${testId}-annulla`}
					disabled={pending}
					onClick={onCancel}
				>
					Annulla
				</Button>
			</div>
		</form>
	);
}
