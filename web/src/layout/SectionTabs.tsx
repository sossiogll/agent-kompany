import { useLayoutEffect, useRef, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";

import { canDo, useRole, type CervelloVista } from "../api";

const at = (orgId: string, page: string) => `/o/${encodeURIComponent(orgId)}/${page}`;

interface Tab {
	id: string;
	label: string;
	page: string;
	// Una vista della stessa pagina, nell'indirizzo come ?vista=…; senza, la
	// scheda è la pagina e si accende col suo indirizzo.
	vista?: string;
	active?: boolean;
}

interface Props {
	orgId: string;
	title: string;
	tabs: Tab[];
	label: string;
	// A destra del titolo: per esempio «Nuovo dipendente».
	action?: ReactNode;
}

/**
 * L'intestazione di una sezione con più viste: il titolo e, sotto, le schede.
 * Ogni scheda resta una pagina col suo indirizzo. Con una scheda sola le
 * schede non si mostrano.
 */
function SectionHead({ orgId, title, tabs, label, action }: Props) {
	const nav = useRef<HTMLElement>(null);
	const { pathname, search } = useLocation();
	// Sul telefono le schede scorrono di lato: quella accesa resta in vista,
	// senza far scorrere la pagina.
	useLayoutEffect(() => {
		const box = nav.current;
		const on = box?.querySelector<HTMLElement>(".page-tab.active");
		if (!box || !on) return;
		if (on.offsetLeft < box.scrollLeft) box.scrollLeft = on.offsetLeft;
		else if (on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)
			box.scrollLeft = on.offsetLeft + on.offsetWidth - box.clientWidth;
	}, [pathname, search]);
	return (
		<header className="page-head tabs-head">
			<div className="tabs-head-top">
				<h1 className="page-title">{title}</h1>
				{action}
			</div>
			{tabs.length > 1 ? (
				<nav className="page-tabs" aria-label={label} data-testid="page-tabs" ref={nav}>
					{tabs.map(tab => (
						<NavLink
							key={tab.id}
							to={at(orgId, tab.page) + (tab.vista ? `?vista=${tab.vista}` : "")}
							end
							className={({ isActive }) =>
								(tab.active ?? isActive) ? "page-tab active" : "page-tab"
							}
							aria-current={tab.active ? "page" : undefined}
							data-testid={`tab-${tab.id}`}
						>
							{tab.label}
						</NavLink>
					))}
				</nav>
			) : null}
		</header>
	);
}

// Impostazioni: Generali, Persone e AI collegate solo per gli amministratori;
// l'Azienda la leggono tutti.
const SETTINGS = [
	{ id: "generali", label: "Generali", page: "settings", admin: true },
	{ id: "azienda", label: "Azienda", page: "azienda", admin: false },
	{ id: "persone", label: "Persone", page: "persone", admin: true },
	{ id: "ai", label: "AI collegate", page: "ai", admin: true }
];

/** Le pagine raggiunte dalla voce «Impostazioni» della sidebar. */
export const SETTINGS_PAGES = SETTINGS.map(tab => tab.page);

/** Dove porta «Impostazioni»: Generali, o l'Azienda per chi non amministra. */
export const settingsHome = (orgId: string, admin: boolean) =>
	at(orgId, admin ? "settings" : "azienda");

/** Impostazioni: Generali · Azienda · Persone · AI collegate. */
export function SettingsTabs({ orgId }: { orgId: string }) {
	const admin = canDo(useRole(orgId), "amministratore");
	return (
		<SectionHead
			orgId={orgId}
			title="Impostazioni"
			label="Impostazioni"
			tabs={SETTINGS.filter(tab => admin || !tab.admin)}
		/>
	);
}

// Dipendenti: l'elenco e l'organigramma.
const DIPENDENTI = [
	{ id: "elenco", label: "Elenco", page: "agents" },
	{ id: "organigramma", label: "Organigramma", page: "organigramma" }
];

/** Le pagine della voce «Dipendenti»: le due viste, il dettaglio e il modulo. */
export const isDipendentiPath = (orgId: string, pathname: string) =>
	pathname === at(orgId, "agents") ||
	pathname.startsWith(`${at(orgId, "agents")}/`) ||
	pathname === at(orgId, "new-agent") ||
	pathname === at(orgId, "organigramma");

/** Dipendenti: Elenco · Organigramma. */
export function DipendentiTabs({ orgId, action }: { orgId: string; action?: ReactNode }) {
	return (
		<SectionHead
			orgId={orgId}
			title="Dipendenti"
			label="Viste dei dipendenti"
			tabs={DIPENDENTI}
			action={action}
		/>
	);
}

/** Documenti: una vista sola, quindi niente schede; a destra ricerca e «Carica». */
export function DocumentiHead({ orgId, action }: { orgId: string; action?: ReactNode }) {
	return (
		<SectionHead
			orgId={orgId}
			title="Documenti"
			label="Documenti"
			tabs={[{ id: "documenti", label: "Documenti", page: "documenti" }]}
			action={action}
		/>
	);
}

// Pubblicazioni: le stesse uscite per campagna o sul calendario; la scheda di
// un'uscita (/pubblicazioni/<id>) non ha schede.
const PUBBLICAZIONI = [
	{ id: "campagne", label: "Campagne", page: "pubblicazioni" },
	{ id: "calendario", label: "Calendario", page: "pubblicazioni/calendario" }
];

/** Pubblicazioni: Campagne · Calendario; a destra «Nuova uscita». */
export function PubblicazioniHead({ orgId, action }: { orgId: string; action?: ReactNode }) {
	return (
		<SectionHead
			orgId={orgId}
			title="Pubblicazioni"
			label="Viste delle pubblicazioni"
			tabs={PUBBLICAZIONI}
			action={action}
		/>
	);
}

// Cervello: le viste delle stesse note, nell'indirizzo come ?vista=…, così
// la pagina di una nota (/cervello/<id>) resta quella.
export const CERVELLO_VISTE: { id: CervelloVista; label: string }[] = [
	{ id: "argomenti", label: "Argomenti" },
	{ id: "da-rivedere", label: "Da rivedere" },
	{ id: "mappa", label: "Mappa" }
];

/** La vista scelta nell'indirizzo; gli argomenti se manca o non esiste. */
export const cervelloVistaOf = (search: string): CervelloVista => {
	const vista = new URLSearchParams(search).get("vista");
	return CERVELLO_VISTE.find(v => v.id === vista)?.id ?? "argomenti";
};

/** Cervello: Argomenti · Da rivedere (n) · Mappa; a destra ricerca e «Nuova nota». */
export function CervelloTabs({
	orgId,
	vista,
	daRivedere,
	action
}: {
	orgId: string;
	vista: CervelloVista;
	// Le note da rivedere, nell'etichetta della scheda; null finché non si sa.
	daRivedere: number | null;
	action?: ReactNode;
}) {
	return (
		<SectionHead
			orgId={orgId}
			title="Cervello"
			label="Viste del cervello"
			tabs={CERVELLO_VISTE.map(v => ({
				id: v.id,
				label: v.id === "da-rivedere" && daRivedere ? `${v.label} (${daRivedere})` : v.label,
				page: "cervello",
				vista: v.id === "argomenti" ? undefined : v.id,
				active: v.id === vista
			}))}
			action={action}
		/>
	);
}

// Tasks: la bacheca e le altre viste degli stessi task, nell'indirizzo come
// ?vista=…, così i link ai task (/tasks/<id>) restano quelli.
export const TASK_VIEWS = [
	{ id: "bacheca", label: "Bacheca" },
	{ id: "elenco", label: "Elenco" },
	{ id: "dipendenti", label: "Per dipendente" },
	{ id: "calendario", label: "Calendario" }
] as const;

export type TaskView = (typeof TASK_VIEWS)[number]["id"];

/** La vista scelta nell'indirizzo; la bacheca se manca o non esiste. */
export const taskViewOf = (search: string): TaskView => {
	const vista = new URLSearchParams(search).get("vista");
	return TASK_VIEWS.find(v => v.id === vista)?.id ?? "bacheca";
};

/** Tasks: Bacheca · Elenco · Per dipendente · Calendario. */
export function TasksTabs({
	orgId,
	view,
	action
}: {
	orgId: string;
	view: TaskView;
	action?: ReactNode;
}) {
	return (
		<SectionHead
			orgId={orgId}
			title="Tasks"
			label="Viste dei task"
			tabs={TASK_VIEWS.map(v => ({
				id: v.id,
				label: v.label,
				page: "tasks",
				vista: v.id === "bacheca" ? undefined : v.id,
				active: v.id === view
			}))}
			action={action}
		/>
	);
}
