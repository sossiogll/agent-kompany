import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router";

import {
	api,
	canDo,
	cervelloPage,
	cervelloUrl,
	noteUrl,
	useEvents,
	useRole,
	type ArgomentoNote,
	type MappaCervello,
	type NotaBreve
} from "../api";
import ArgomentiList from "../components/cervello/ArgomentiList";
import CodaDaRivedere from "../components/cervello/CodaDaRivedere";
import MappaNote from "../components/cervello/MappaNote";
import NoteList from "../components/cervello/NoteList";
import NuovaNota from "../components/cervello/NuovaNota";
import {
	messageOf,
	OFFLINE,
	statusOf,
	useColori,
	useNarrow,
	useRicarica
} from "../components/cervello/shared";
import { CervelloTabs, cervelloVistaOf } from "../layout/SectionTabs";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

/** Ciò che la pagina ha letto: gli argomenti sempre, il resto secondo la vista. */
interface Dati {
	argomenti: ArgomentoNote[];
	// L'elenco della vista (argomento scelto, coda, o tutte sul telefono).
	note: NotaBreve[] | null;
	// La mappa; nella coda serve per i titoli delle note in contrasto o da aggiornare.
	mappa: MappaCervello | null;
}

/** I filtri scritti nell'indirizzo: `?vista=…&argomento=<nome>&q=…`. */
function filtriOf(search: string) {
	const params = new URLSearchParams(search);
	return {
		vista: cervelloVistaOf(search),
		argomento: params.get("argomento") ?? "",
		q: params.get("q") ?? ""
	};
}

export default function CervelloPage() {
	const { orgId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	// Un lettore vede tutto: niente «Nuova nota», niente azioni sulle note.
	const canWrite = canDo(useRole(orgId), "membro");
	const narrow = useNarrow();
	const filtri = useMemo(() => filtriOf(location.search), [location.search]);
	const { vista, argomento, q } = filtri;
	const [dati, setDati] = useState<Dati | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);
	// La ricerca nel campo: l'indirizzo la segue, senza rallentare chi scrive.
	const [query, setQuery] = useState(q);

	// Un indirizzo nuovo che non viene dalla ricerca (una scheda, un link,
	// Indietro) porta la sua ricerca nel campo.
	useEffect(() => {
		if ((location.state as { ricerca?: boolean } | null)?.ricerca) return;
		setQuery(q);
		// Solo a ogni indirizzo nuovo.
	}, [location.key]);

	// La mappa sul telefono è l'elenco di tutte le note.
	const mappaVera = vista === "mappa" && !narrow;

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const elenco =
				vista === "argomenti"
					? noteUrl(orgId, undefined, { argomento, q })
					: vista === "da-rivedere"
						? noteUrl(orgId, undefined, { stato: "da-rivedere", q })
						: // Sulla mappa l'elenco serve solo per la ricerca (o al posto della mappa).
							!mappaVera || q.trim()
							? noteUrl(orgId, undefined, { q })
							: null;
			const [argomenti, note, mappa] = await Promise.all([
				api<{ argomenti: ArgomentoNote[] }>("GET", cervelloUrl(orgId)),
				elenco ? api<{ note: NotaBreve[] }>("GET", elenco) : null,
				vista === "da-rivedere" || mappaVera
					? api<MappaCervello>("GET", `${cervelloUrl(orgId)}/mappa`)
					: null
			]);
			if (turn !== latest.current) return;
			setDati({ argomenti: argomenti.argomenti, note: note?.note ?? null, mappa });
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			// Il server spiega i suoi no (permessi, organizzazione che non c'è);
			// senza risposta, o con un guasto, il messaggio di sempre.
			const status = statusOf(failure);
			setError(status !== undefined && status < 500 ? messageOf(failure) : OFFLINE);
		}
	}, [orgId, vista, argomento, q, mappaVera]);

	// Cambiando vista o argomento si legge subito; la ricerca aspetta che si
	// smetta di scrivere (`ricarica`), e così le raffiche di eventi.
	const ricarica = useRicarica(load);
	const prima = useRef({ orgId, vista, argomento, mappaVera });
	useEffect(() => {
		const before = prima.current;
		prima.current = { orgId, vista, argomento, mappaVera };
		const subito =
			before.orgId !== orgId ||
			before.vista !== vista ||
			before.argomento !== argomento ||
			before.mappaVera !== mappaVera;
		if (subito || dati === null) {
			if (before.orgId !== orgId || before.vista !== vista) setDati(null);
			load();
		} else ricarica();
		// `load` cambia con i filtri: è lui che fa ripartire la lettura.
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") ricarica();
		else if (event.type === "cervello" && event.data.orgId === orgId) ricarica();
	});

	const nomi = useMemo(() => (dati?.argomenti ?? []).map(a => a.argomento), [dati]);
	const colore = useColori(nomi);
	const daRivedere = dati ? dati.argomenti.reduce((n, a) => n + a.daRivedere, 0) : null;

	// I titoli delle note vive, per «in contrasto con» e «proposta di aggiornamento di».
	const titoli = useMemo(
		() => new Map((dati?.mappa?.nodi ?? []).map(n => [n.id, n.titolo])),
		[dati]
	);
	// Con una ricerca sulla mappa: le note trovate restano accese.
	const evidenziate = useMemo(
		() =>
			vista === "mappa" && q.trim() && dati?.note ? new Set(dati.note.map(n => n.id)) : null,
		[vista, q, dati]
	);

	const go = (next: { argomento?: string; q?: string }, ricerca = false) =>
		navigate(
			cervelloPage(orgId, {
				vista,
				argomento: argomento || undefined,
				q: query.trim() ? query : undefined,
				...next
			}),
			ricerca ? { replace: true, state: { ricerca: true } } : undefined
		);

	const cercando = Boolean(q.trim());
	const vuotoTesto = canWrite
		? "Nessuna nota: i dipendenti le scrivono alla fine dei giri, e puoi scriverne con «Nuova nota»"
		: "Nessuna nota: i dipendenti le scrivono alla fine dei giri";

	let corpo = null;
	if (dati && vista === "argomenti") {
		const note = dati.note ?? [];
		corpo = (
			<div className="cv-layout">
				<ArgomentiList
					argomenti={dati.argomenti}
					selezionato={argomento}
					onSelect={nome => go({ argomento: nome || undefined })}
					colore={colore}
				/>
				<div className="cv-main">
					{argomento ? <h2 className="cv-main-title">{argomento}</h2> : null}
					{note.length ? (
						<NoteList orgId={orgId} note={note} colore={colore} conArgomento={!argomento} />
					) : (
						<EmptyState data-testid="cervello-vuoto">
							{cercando
								? "Nessuna nota trovata"
								: argomento
									? "Nessuna nota in questo argomento"
									: vuotoTesto}
						</EmptyState>
					)}
				</div>
			</div>
		);
	} else if (dati && vista === "da-rivedere") {
		const note = dati.note ?? [];
		corpo = (
			<section className="cv-review" data-testid="cervello-da-rivedere" aria-label="Da rivedere">
				{note.length ? (
					<>
						<p className="hint cv-review-hint">
							{canWrite
								? "Le note dei dipendenti aspettano qui finché non le confermi, correggi o scarti. Quelle in contrasto con una nota confermata stanno in cima."
								: "Le note dei dipendenti aspettano qui finché un membro non le conferma, corregge o scarta."}
						</p>
						<CodaDaRivedere
							orgId={orgId}
							note={note}
							colore={colore}
							titoli={titoli}
							argomenti={nomi}
							canWrite={canWrite}
							onChanged={load}
						/>
					</>
				) : (
					<EmptyState data-testid="cervello-vuoto">
						{cercando ? "Nessuna nota trovata" : "Niente da rivedere"}
					</EmptyState>
				)}
			</section>
		);
	} else if (dati && vista === "mappa") {
		corpo = mappaVera ? (
			<section className="box cv-map-card" data-testid="cervello-mappa" aria-label="Mappa">
				{dati.mappa && dati.mappa.nodi.length ? (
					<>
						<p className="hint cv-map-hint">
							Le note collegate dai [[titoli]] scritti nel testo. Un clic su un punto apre la
							nota.
							{evidenziate ? ` Trovate: ${evidenziate.size}.` : ""}
						</p>
						<MappaNote
							orgId={orgId}
							mappa={dati.mappa}
							colore={colore}
							evidenziate={evidenziate}
						/>
					</>
				) : (
					<EmptyState data-testid="cervello-vuoto">{vuotoTesto}</EmptyState>
				)}
			</section>
		) : (
			// Sul telefono la mappa non si legge: al suo posto l'elenco di tutte le note.
			<section className="cv-main" aria-label="Note">
				<p className="hint">Sullo schermo piccolo la mappa lascia il posto all'elenco.</p>
				{dati.note?.length ? (
					<NoteList orgId={orgId} note={dati.note} colore={colore} conArgomento />
				) : (
					<EmptyState data-testid="cervello-vuoto">
						{cercando ? "Nessuna nota trovata" : vuotoTesto}
					</EmptyState>
				)}
			</section>
		);
	}

	return (
		<section className="page cv-page" data-testid="cervello-page">
			<CervelloTabs
				orgId={orgId}
				vista={vista}
				daRivedere={daRivedere}
				action={
					<>
						<label className="search cv-search" data-testid="cervello-cerca-box">
							<Search size={15} aria-hidden="true" />
							<span className="sr-only">Cerca nelle note</span>
							<input
								type="search"
								data-testid="cervello-cerca"
								placeholder="Cerca…"
								value={query}
								onChange={event => {
									const value = event.target.value;
									setQuery(value);
									go({ q: value.trim() ? value : undefined }, true);
								}}
							/>
						</label>
						{canWrite && dati ? (
							<NuovaNota orgId={orgId} argomenti={nomi} argomentoAperto={argomento} />
						) : null}
					</>
				}
			/>
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{corpo}
			{!dati && !error ? <Loading /> : null}
		</section>
	);
}
