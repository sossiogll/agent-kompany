import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import {
	api,
	canDo,
	documentiPage,
	documentiUrl,
	documentoPage,
	useEvents,
	useRole,
	type Archivio,
	type Cartella,
	type Documento,
	type DocumentiFiltri
} from "../api";
import { formatLabel } from "../components/documenti/DocMeta";
import FolderTree, {
	folderPath,
	withDescendants,
	type Selezione
} from "../components/documenti/FolderTree";
import UploadForm from "../components/documenti/UploadForm";
import { dateTime, shortDate } from "../components/taskviews/shared";
import { DocumentiHead } from "../layout/SectionTabs";
import EmptyState from "../ui/EmptyState";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/** Per la ricerca: minuscole e senza accenti, come nei task. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** I filtri scritti nell'indirizzo: `?cartella=<id|senza>&autore=<nome>&tag=a,b&q=…`. */
function filtriOf(search: string): Required<Omit<DocumentiFiltri, "cartella">> & {
	cartella?: number | "senza";
} {
	const params = new URLSearchParams(search);
	const raw = params.get("cartella") ?? "";
	const tag = (params.get("tag") ?? "")
		.split(",")
		.map(t => t.trim().toLowerCase())
		.filter(Boolean);
	return {
		cartella: raw === "senza" ? "senza" : /^\d+$/.test(raw) ? Number(raw) : undefined,
		autore: params.get("autore") ?? "",
		tag: [...new Set(tag)],
		q: params.get("q") ?? ""
	};
}

type Key = "titolo" | "autore" | "cartella" | "tag" | "formato" | "modificato";

const HEADS: [Key, string][] = [
	["titolo", "Titolo"],
	["autore", "Autore"],
	["cartella", "Cartella"],
	["tag", "Tag"],
	["formato", "Formato"],
	["modificato", "Modificato"]
];

const text = (value: string) => value.toLocaleLowerCase("it");

/**
 * I documenti in tabella: titolo, autore, cartella, tag, formato e quando
 * sono cambiati. Un clic sull'intestazione ordina, un altro inverte. Di
 * partenza i modificati più di recente in cima.
 */
function DocTable({
	orgId,
	documenti,
	cartelle
}: {
	orgId: string;
	documenti: Documento[];
	cartelle: Cartella[];
}) {
	const [sort, setSort] = useState<{ key: Key; down: boolean }>({ key: "modificato", down: true });
	const paths = useMemo(
		() => new Map(cartelle.map(c => [c.id, folderPath(cartelle, c.id)])),
		[cartelle]
	);

	const rows = useMemo(() => {
		// Il valore su cui si ordina; i vuoti vanno sempre in fondo.
		const valueOf = (doc: Documento): string | number | null => {
			switch (sort.key) {
				case "titolo":
					return text(doc.titolo);
				case "autore":
					return doc.autore ? text(doc.autore) : null;
				case "cartella":
					return doc.cartellaId !== null ? text(paths.get(doc.cartellaId) ?? "") || null : null;
				case "tag":
					return doc.tag.length ? doc.tag.join(" ") : null;
				case "formato":
					return doc.formato || null;
				case "modificato":
					return doc.modificato;
			}
		};
		const sign = sort.down ? -1 : 1;
		return [...documenti].sort((a, b) => {
			const x = valueOf(a);
			const y = valueOf(b);
			if (x === null && y === null) return b.id - a.id;
			if (x === null) return 1;
			if (y === null) return -1;
			const order =
				typeof x === "number" && typeof y === "number"
					? x - y
					: String(x).localeCompare(String(y), "it");
			return order * sign || b.id - a.id;
		});
	}, [documenti, sort, paths]);

	return (
		<div className="box tv-table-box ar-table-box" data-testid="doc-table">
			<table className="tv-table ar-table">
				<thead>
					<tr>
						{HEADS.map(([key, label]) => {
							const on = sort.key === key;
							return (
								<th
									key={key}
									scope="col"
									aria-sort={on ? (sort.down ? "descending" : "ascending") : "none"}
								>
									<button
										type="button"
										className="tv-sort"
										data-testid={`doc-sort-${key}`}
										onClick={() =>
											setSort(prev =>
												prev.key === key
													? { key, down: !prev.down }
													: { key, down: key === "modificato" }
											)
										}
									>
										{label}
										{on ? (
											sort.down ? (
												<ArrowDown size={13} aria-hidden="true" />
											) : (
												<ArrowUp size={13} aria-hidden="true" />
											)
										) : null}
									</button>
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody>
					{rows.map(doc => (
						<tr key={doc.id} data-testid="doc-row" data-id={doc.id}>
							<td className="tv-title ar-title">
								<Link to={documentoPage(orgId, doc.id)} data-testid="doc-link">
									{doc.titolo}
								</Link>
								<span className="ar-file-name">{doc.file}</span>
							</td>
							<td>{doc.autore || <span className="hint">—</span>}</td>
							<td>
								{doc.cartellaId !== null && paths.has(doc.cartellaId) ? (
									paths.get(doc.cartellaId)
								) : (
									<span className="hint">—</span>
								)}
							</td>
							<td>
								{doc.tag.length ? (
									<span className="ar-tags">
										{doc.tag.map(t => (
											<span key={t} className="ar-tag">
												{t}
											</span>
										))}
									</span>
								) : (
									<span className="hint">—</span>
								)}
							</td>
							<td className="ar-formato">{formatLabel(doc.formato)}</td>
							<td title={dateTime(doc.modificato)}>{shortDate(doc.modificato)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function DocumentiPage() {
	const { orgId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	// Un lettore legge e scarica: niente «Carica» né menu delle cartelle.
	const canWrite = canDo(useRole(orgId), "membro");
	const [archivio, setArchivio] = useState<Archivio | null>(null);
	const [error, setError] = useState("");
	const latest = useRef(0);
	const filtri = useMemo(() => filtriOf(location.search), [location.search]);
	// La ricerca nel campo: l'indirizzo la segue, senza rallentare chi scrive.
	const [query, setQuery] = useState(filtri.q);

	// Un indirizzo nuovo che non viene dalla ricerca (un link, Indietro, la
	// voce della sidebar) porta la sua ricerca nel campo.
	useEffect(() => {
		if ((location.state as { ricerca?: boolean } | null)?.ricerca) return;
		setQuery(filtri.q);
		// Solo a ogni indirizzo nuovo.
	}, [location.key]);

	// Solo l'ultima richiesta conta: una risposta lenta non copre una più nuova.
	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const next = await api<Archivio>("GET", documentiUrl(orgId));
			if (turn !== latest.current) return;
			setArchivio(next);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setArchivio(null);
		load();
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if (event.type === "documenti" && event.data.orgId === orgId) load();
	});

	const cartelle = archivio?.cartelle ?? [];
	const documenti = archivio?.documenti ?? [];
	// Una cartella dell'indirizzo che non c'è (più): si vedono tutti.
	const selected: Selezione =
		filtri.cartella === "senza"
			? "senza"
			: typeof filtri.cartella === "number" && cartelle.some(c => c.id === filtri.cartella)
				? filtri.cartella
				: "tutti";

	const go = (next: DocumentiFiltri, ricerca = false) =>
		navigate(
			documentiPage(orgId, {
				cartella: selected === "tutti" ? undefined : selected,
				autore: filtri.autore,
				tag: filtri.tag,
				q: query.trim() ? query : undefined,
				...next
			}),
			ricerca ? { replace: true, state: { ricerca: true } } : undefined
		);

	const autori = useMemo(() => {
		const names = new Set(documenti.map(doc => doc.autore).filter(Boolean));
		if (filtri.autore) names.add(filtri.autore);
		return [...names].sort((a, b) => a.localeCompare(b, "it"));
	}, [documenti, filtri.autore]);

	const tagLiberi = useMemo(() => {
		const all = new Set(documenti.flatMap(doc => doc.tag));
		for (const t of filtri.tag) all.delete(t);
		return [...all].sort((a, b) => a.localeCompare(b, "it"));
	}, [documenti, filtri.tag]);

	const shown = useMemo(() => {
		const inside = typeof selected === "number" ? withDescendants(cartelle, selected) : null;
		const words = fold(query).trim();
		return documenti.filter(doc => {
			if (selected === "senza" && doc.cartellaId !== null) return false;
			if (inside && (doc.cartellaId === null || !inside.has(doc.cartellaId))) return false;
			if (filtri.autore && doc.autore !== filtri.autore) return false;
			if (!filtri.tag.every(t => doc.tag.includes(t))) return false;
			if (words && !fold(`${doc.titolo}\n${doc.file}\n${doc.tag.join(" ")}\n${doc.autore}`).includes(words))
				return false;
			return true;
		});
	}, [documenti, cartelle, selected, filtri.autore, filtri.tag, query]);

	const filtering = Boolean(filtri.autore || filtri.tag.length || query.trim());

	return (
		<section className="page ar-page" data-testid="documenti-page">
			<DocumentiHead
				orgId={orgId}
				action={
					<>
						<label className="search" data-testid="doc-search-box">
							<Search size={15} aria-hidden="true" />
							<span className="sr-only">Cerca documenti</span>
							<input
								type="search"
								data-testid="doc-search"
								placeholder="Cerca…"
								value={query}
								onChange={event => {
									const value = event.target.value;
									setQuery(value);
									go({ q: value.trim() ? value : undefined }, true);
								}}
							/>
						</label>
						{canWrite && archivio ? (
							<UploadForm
								orgId={orgId}
								cartelle={cartelle}
								cartellaAperta={typeof selected === "number" ? selected : null}
								onUploaded={load}
							/>
						) : null}
					</>
				}
			/>
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{archivio ? (
				<div className="ar-layout">
					<FolderTree
						orgId={orgId}
						cartelle={cartelle}
						documenti={documenti}
						selected={selected}
						onSelect={next => go({ cartella: next === "tutti" ? undefined : next })}
						canWrite={canWrite}
						onChanged={load}
					/>
					<div className="ar-main">
						<div className="ar-filters" data-testid="doc-filters">
							<label className="ar-filter">
								<span className="ar-filter-label">Autore</span>
								<select
									className="field"
									data-testid="doc-autore"
									value={filtri.autore}
									onChange={event => go({ autore: event.target.value || undefined })}
								>
									<option value="">Tutti</option>
									{autori.map(nome => (
										<option key={nome} value={nome}>
											{nome}
										</option>
									))}
								</select>
							</label>
							<div className="ar-filter ar-tag-filter" data-testid="doc-tag-filter">
								<span className="ar-filter-label">Tag</span>
								{filtri.tag.map(t => (
									<span key={t} className="tag ar-tag-chip" data-testid="doc-tag-chip">
										<span className="tag-text">{t}</span>
										<button
											type="button"
											className="tag-x"
											data-testid="doc-tag-remove"
											aria-label={`Togli il filtro ${t}`}
											onClick={() => go({ tag: filtri.tag.filter(x => x !== t) })}
										>
											<X size={12} aria-hidden="true" />
										</button>
									</span>
								))}
								{tagLiberi.length ? (
									<select
										className="field ar-tag-add"
										data-testid="doc-tag-add"
										aria-label="Filtra per tag"
										value=""
										onChange={event => {
											if (event.target.value)
												go({ tag: [...filtri.tag, event.target.value] });
										}}
									>
										<option value="">+ Tag</option>
										{tagLiberi.map(t => (
											<option key={t} value={t}>
												{t}
											</option>
										))}
									</select>
								) : filtri.tag.length === 0 ? (
									<span className="hint">Nessun tag</span>
								) : null}
							</div>
						</div>
						{shown.length === 0 ? (
							<EmptyState data-testid="doc-empty">
								{filtering
									? "Nessun documento trovato"
									: selected !== "tutti"
										? "Nessun documento in questa cartella"
										: canWrite
											? "Nessun documento: i dipendenti li salvano consegnando i task, e puoi caricarne con «Carica»"
											: "Nessun documento: i dipendenti li salvano consegnando i task"}
							</EmptyState>
						) : (
							<DocTable orgId={orgId} documenti={shown} cartelle={cartelle} />
						)}
					</div>
				</div>
			) : !error ? (
				<Loading />
			) : null}
		</section>
	);
}
