import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronRight, ExternalLink, MoreHorizontal, Plus } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router";

import {
	api,
	CAMPAGNA_NOME_MAX,
	campagneUrl,
	canDo,
	LINK_MAX,
	pubblicazioniPage,
	uscitaPage,
	usePubblicazioni,
	useRole,
	type Campagna,
	type Uscita
} from "../api";
import { messageOf } from "../components/pubblicazioni/shared";
import UscitaForm from "../components/pubblicazioni/UscitaForm";
import UscitaRow from "../components/pubblicazioni/UscitaRow";
import { PubblicazioniHead } from "../layout/SectionTabs";
import Button from "../ui/Button";
import Card from "../ui/Card";
import { cx } from "../ui/cx";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

type Filtro = "da-fare" | "tutte";

/** Il filtro scritto nell'indirizzo: `?filtro=tutte`, di partenza «Da fare». */
const filtroOf = (search: string): Filtro =>
	new URLSearchParams(search).get("filtro") === "tutte" ? "tutte" : "da-fare";

interface Gruppo {
	campagna: Campagna;
	// Per data e ora, quelle senza data in fondo (come le manda il server).
	uscite: Uscita[];
	pubblicate: number;
	// 0: qualcosa in ritardo; 1: qualcosa da fare; 2: tutte pubblicate (o nessuna).
	rango: number;
	// La chiave della prima in ritardo o della prossima da fare.
	chiave: string;
}

const chiaveDi = (u: Uscita) => (u.data ? `${u.data} ${u.ora ?? "99:99"}` : "9999");

/**
 * Le campagne in ordine: prima quelle con qualcosa in ritardo, poi per la
 * prossima uscita da fare; quelle tutte pubblicate (e le vuote) in fondo.
 */
function gruppiDi(campagne: Campagna[], uscite: Uscita[]): Gruppo[] {
	return campagne
		.map(campagna => {
			const proprie = uscite.filter(u => u.campagnaId === campagna.id);
			const tardi = proprie.filter(u => u.stato === "in-ritardo");
			const daFare = proprie.filter(u => u.stato !== "pubblicato");
			const rango = tardi.length ? 0 : daFare.length ? 1 : 2;
			const chiave = rango === 0 ? chiaveDi(tardi[0]) : rango === 1 ? chiaveDi(daFare[0]) : "";
			return {
				campagna,
				uscite: proprie,
				pubblicate: proprie.length - daFare.length,
				rango,
				chiave
			};
		})
		.sort(
			(a, b) =>
				a.rango - b.rango ||
				a.chiave.localeCompare(b.chiave) ||
				a.campagna.nome.localeCompare(b.campagna.nome, "it", { sensitivity: "base" })
		);
}

/** Il menu «…» di una campagna: rinomina e, se non ha uscite, elimina. */
function CampagnaMenu({
	campagna,
	vuota,
	onChoose
}: {
	campagna: Campagna;
	vuota: boolean;
	onChoose: (mode: "rinomina" | "elimina") => void;
}) {
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLDivElement>(null);

	// Si chiude con un clic fuori o con Esc, come il menu delle cartelle.
	useEffect(() => {
		if (!open) return;
		const onClick = (event: MouseEvent) => {
			if (!box.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const choose = (mode: "rinomina" | "elimina") => {
		setOpen(false);
		onChoose(mode);
	};

	return (
		<div className="ar-menu-box" ref={box}>
			<button
				type="button"
				className="ar-menu-btn"
				data-testid="pub-campagna-menu"
				data-id={campagna.id}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Azioni della campagna ${campagna.nome}`}
				onClick={() => setOpen(value => !value)}
			>
				<MoreHorizontal size={15} aria-hidden="true" />
			</button>
			{open ? (
				<div className="ar-menu" role="menu">
					<button
						type="button"
						role="menuitem"
						className="ar-menu-item"
						data-testid="pub-campagna-rinomina"
						onClick={() => choose("rinomina")}
					>
						Rinomina
					</button>
					{vuota ? (
						<button
							type="button"
							role="menuitem"
							className="ar-menu-item danger"
							data-testid="pub-campagna-elimina"
							onClick={() => choose("elimina")}
						>
							Elimina
						</button>
					) : (
						<p className="hint pub-menu-note">Si elimina quando non ha più uscite.</p>
					)}
				</div>
			) : null}
		</div>
	);
}

/** Sotto l'intestazione: il nome e il link nuovi, o la conferma dell'eliminazione. */
function CampagnaForm({
	orgId,
	campagna,
	mode,
	onDone
}: {
	orgId: string;
	campagna: Campagna;
	mode: "rinomina" | "elimina";
	onDone: () => void;
}) {
	const [nome, setNome] = useState(campagna.nome);
	const [link, setLink] = useState(campagna.link ?? "");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError("");
		try {
			if (mode === "rinomina")
				await api("PATCH", campagneUrl(orgId, campagna.id), {
					nome,
					link: link.trim() || null
				});
			else await api("DELETE", campagneUrl(orgId, campagna.id));
			onDone();
		} catch (failure) {
			setError(messageOf(failure));
			setPending(false);
		}
	}

	return (
		<form className="ar-folder-form pub-campagna-form" data-testid="pub-campagna-form" onSubmit={submit}>
			{mode === "rinomina" ? (
				<>
					<label className="ar-folder-field">
						<span className="hint">Nome della campagna</span>
						<input
							className="field"
							data-testid="pub-campagna-nome"
							value={nome}
							maxLength={CAMPAGNA_NOME_MAX}
							autoFocus
							onChange={event => setNome(event.target.value)}
						/>
					</label>
					<label className="ar-folder-field">
						<span className="hint">Link dell'articolo (facoltativo)</span>
						<input
							className="field"
							type="url"
							inputMode="url"
							data-testid="pub-campagna-link"
							value={link}
							maxLength={LINK_MAX}
							placeholder="https://…"
							onChange={event => setLink(event.target.value)}
						/>
					</label>
					<p className="hint ar-folder-confirm">
						Anche la sua cartella dell'archivio, «Social/…», prende il nome nuovo.
					</p>
				</>
			) : (
				<p className="hint ar-folder-confirm">
					Elimini la campagna «{campagna.nome}»? La sua cartella e i documenti restano
					nell'archivio.
				</p>
			)}
			{error ? <p className="alert ar-folder-alert">{error}</p> : null}
			<div className="actions">
				<Button
					type="submit"
					variant={mode === "elimina" ? "danger" : "primary"}
					data-testid={mode === "elimina" ? "pub-campagna-elimina-conferma" : "pub-campagna-salva"}
					disabled={pending}
				>
					{mode === "elimina" ? "Elimina" : pending ? "Salvo…" : "Salva"}
				</Button>
				<Button
					variant="secondary"
					data-testid="pub-campagna-annulla"
					disabled={pending}
					onClick={onDone}
				>
					Annulla
				</Button>
			</div>
		</form>
	);
}

/** Una campagna: l'intestazione e le sue uscite; tutta pubblicata (o vuota), chiusa in una riga. */
function CampagnaGroup({
	orgId,
	gruppo,
	filtro,
	canWrite,
	onChanged
}: {
	orgId: string;
	gruppo: Gruppo;
	filtro: Filtro;
	canWrite: boolean;
	onChanged: () => void;
}) {
	const { campagna, uscite, pubblicate } = gruppo;
	const chiusa = gruppo.rango === 2;
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState<"rinomina" | "elimina" | null>(null);
	// Una campagna chiusa, aperta con un clic, mostra le sue uscite pubblicate.
	const shown = filtro === "tutte" || chiusa ? uscite : uscite.filter(u => u.stato !== "pubblicato");
	const visible = !chiusa || open;
	const conteggio =
		uscite.length === 0
			? "Nessuna uscita"
			: `${pubblicate} di ${uscite.length} pubblicate${pubblicate === uscite.length ? " ✓" : ""}`;
	const listId = `pub-campagna-${campagna.id}`;

	const title = (
		<>
			<span className="pub-campagna-nome">{campagna.nome}</span>
			<span className="pub-campagna-conto" data-testid="pub-campagna-conto">
				{conteggio}
			</span>
		</>
	);

	return (
		<Card
			as="section"
			className={cx("pub-campagna", chiusa && "pub-campagna-chiusa")}
			data-testid="pub-campagna"
			data-id={campagna.id}
			data-open={visible ? "" : undefined}
			aria-label={campagna.nome}
		>
			<header className="pub-campagna-head">
				{chiusa && uscite.length > 0 ? (
					<button
						type="button"
						className="pub-campagna-toggle"
						data-testid="pub-campagna-apri"
						aria-expanded={open}
						aria-controls={listId}
						onClick={() => setOpen(value => !value)}
					>
						<ChevronRight
							size={15}
							className={cx("pub-caret", open && "open")}
							aria-hidden="true"
						/>
						{title}
					</button>
				) : (
					<h2 className="pub-campagna-title">{title}</h2>
				)}
				{campagna.link ? (
					<a
						className="pub-campagna-link"
						href={campagna.link}
						target="_blank"
						rel="noopener noreferrer"
						title={campagna.link}
						data-testid="pub-campagna-articolo"
					>
						articolo
						<ExternalLink size={12} aria-hidden="true" />
					</a>
				) : null}
				{canWrite ? (
					<CampagnaMenu
						campagna={campagna}
						vuota={uscite.length === 0}
						onChoose={setEditing}
					/>
				) : null}
			</header>
			{canWrite && editing ? (
				<CampagnaForm
					key={editing}
					orgId={orgId}
					campagna={campagna}
					mode={editing}
					onDone={() => {
						setEditing(null);
						onChanged();
					}}
				/>
			) : null}
			{visible && shown.length > 0 ? (
				<ul className="pub-rows" id={listId}>
					{shown.map(uscita => (
						<UscitaRow key={uscita.id} orgId={orgId} uscita={uscita} />
					))}
				</ul>
			) : null}
		</Card>
	);
}

export default function PubblicazioniPage() {
	const { orgId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	// Un lettore guarda, copia e scarica: niente «Nuova uscita» né menu delle campagne.
	const canWrite = canDo(useRole(orgId), "membro");
	const { pubblicazioni, error, reload } = usePubblicazioni(orgId);
	const filtro = filtroOf(location.search);
	const [nuova, setNuova] = useState(false);

	useEffect(() => setNuova(false), [orgId]);

	const gruppi = useMemo(
		() => (pubblicazioni ? gruppiDi(pubblicazioni.campagne, pubblicazioni.uscite) : []),
		[pubblicazioni]
	);

	return (
		<section className="page pub-page" data-testid="pub-list" data-filtro={filtro}>
			<PubblicazioniHead
				orgId={orgId}
				action={
					canWrite && pubblicazioni && !nuova ? (
						<Button icon={Plus} data-testid="pub-nuova" onClick={() => setNuova(true)}>
							Nuova uscita
						</Button>
					) : null
				}
			/>
			{error ? <ErrorState message={error} onRetry={reload} /> : null}
			{canWrite && nuova && pubblicazioni ? (
				<Card as="section" className="pub-form-box" data-testid="pub-nuova-box">
					<h2 className="pub-box-title">Nuova uscita</h2>
					<UscitaForm
						orgId={orgId}
						campagne={pubblicazioni.campagne}
						onCancel={() => setNuova(false)}
						onSaved={(uscita, avviso) =>
							navigate(uscitaPage(orgId, uscita.id), { state: avviso ? { avviso } : undefined })
						}
					/>
				</Card>
			) : pubblicazioni ? (
				<>
					<div className="tv-toolbar pub-toolbar">
						<div
							className="tv-switch"
							role="group"
							aria-label="Quali uscite"
							data-testid="pub-filtro"
						>
							{(
								[
									["da-fare", "Da fare"],
									["tutte", "Tutte"]
								] as [Filtro, string][]
							).map(([id, label]) => (
								<button
									key={id}
									type="button"
									className={cx("tv-switch-btn", filtro === id && "on")}
									aria-pressed={filtro === id}
									data-testid={`pub-filtro-${id}`}
									onClick={() => navigate(pubblicazioniPage(orgId, { filtro: id }))}
								>
									{label}
								</button>
							))}
						</div>
					</div>
					{gruppi.length === 0 ? (
						<EmptyState data-testid="pub-vuoto">
							{canWrite
								? "Nessuna uscita: i dipendenti le creano consegnando i task, e puoi crearne con «Nuova uscita»"
								: "Nessuna uscita: i dipendenti le creano consegnando i task"}
						</EmptyState>
					) : (
						<div className="pub-gruppi">
							{gruppi.map(gruppo => (
								<CampagnaGroup
									key={gruppo.campagna.id}
									orgId={orgId}
									gruppo={gruppo}
									filtro={filtro}
									canWrite={canWrite}
									onChanged={reload}
								/>
							))}
						</div>
					)}
				</>
			) : !error ? (
				<Loading />
			) : null}
		</section>
	);
}
