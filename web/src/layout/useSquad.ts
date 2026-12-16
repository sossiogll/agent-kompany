import { useCallback, useEffect, useRef, useState } from "react";

import {
	agentsUrl,
	api,
	awaitsYou,
	tasksUrl,
	useEvents,
	type Agent,
	type AgentState,
	type Task
} from "../api";

// La squadra come nella bozza (direzioni.html, A): prima chi lavora, poi chi
// aspetta Alessandro, chi è in coda, chi è libero, chi è disattivato; a pari
// stato, per nome. Solo qui: la pagina Agents tiene l'ordine per nome.
const STATE_ORDER: AgentState[] = [
	"al-lavoro",
	"aspetta-te",
	"in-coda",
	"in-pausa",
	"libero",
	"disattivato"
];

const bySquadOrder = (a: Agent, b: Agent) =>
	STATE_ORDER.indexOf(a.stato) - STATE_ORDER.indexOf(b.stato) ||
	a.nome.localeCompare(b.nome, "it");

/**
 * Per la sidebar: gli agenti dell'organizzazione con il loro stato e quanti task
 * aspettano Alessandro (in «Da confermare»). `agents` è null finché non arriva
 * la prima risposta. Si ricarica sugli eventi `task`, `agent` e `org`
 * dell'organizzazione (la pausa dell'azienda manda solo l'ultimo) e a ogni
 * riapertura dello stream. Gli agenti sono in
 * ordine di stato, poi di nome.
 */
export function useSquad(orgId: string) {
	const [agents, setAgents] = useState<Agent[] | null>(null);
	const [waiting, setWaiting] = useState(0);
	const latest = useRef(0);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		if (!orgId) return;
		try {
			const [list, tasks] = await Promise.all([
				api<Agent[]>("GET", agentsUrl(orgId)),
				api<Task[]>("GET", tasksUrl(orgId))
			]);
			if (turn !== latest.current) return;
			setAgents([...list].sort(bySquadOrder));
			setWaiting(tasks.filter(awaitsYou).length);
		} catch {
			// Server giù o organizzazione sparita: la sidebar tiene ciò che aveva,
			// la pagina mostra l'errore.
		}
	}, [orgId]);

	useEffect(() => {
		setAgents(null);
		setWaiting(0);
		load();
	}, [load]);

	useEvents(event => {
		if (event.type === "reconnect") load();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		else if (event.type === "org" && event.data.id === orgId) load();
	});

	return { agents, waiting };
}
