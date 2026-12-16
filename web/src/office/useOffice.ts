import { useCallback, useEffect, useRef, useState } from "react";

import {
	agentsUrl,
	api,
	cervelloUrl,
	tasksUrl,
	useEvents,
	type Agent,
	type ArgomentoNote,
	type Task
} from "../api";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/**
 * Per l'ufficio: gli agenti in ordine di nome (ognuno tiene la sua scrivania
 * anche quando cambia stato) e, per chi lavora, l'ultima riga del diario del
 * giro in corso. Gli agenti si ricaricano sugli eventi `task`, `agent` e `org`
 * dell'organizzazione e a ogni riapertura dello stream; le righe del diario
 * arrivano dal vivo con gli eventi `activity`, senza chiedere nulla al server.
 * Per la libreria, gli argomenti del Cervello con le loro note: si ricaricano
 * sugli eventi `cervello`; se non si leggono la libreria resta vuota, la
 * pagina no.
 */
export function useOffice(orgId: string) {
	const [agents, setAgents] = useState<Agent[] | null>(null);
	const [lines, setLines] = useState<Record<string, string>>({});
	const [error, setError] = useState("");
	const latest = useRef(0);
	const [cervello, setCervello] = useState<ArgomentoNote[] | null>(null);
	const latestCervello = useRef(0);

	const loadCervello = useCallback(async () => {
		const turn = ++latestCervello.current;
		try {
			const { argomenti } = await api<{ argomenti: ArgomentoNote[] }>(
				"GET",
				cervelloUrl(orgId)
			);
			if (turn === latestCervello.current) setCervello(argomenti);
		} catch {
			// La libreria aspetta il prossimo evento.
		}
	}, [orgId]);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const [list, tasks] = await Promise.all([
				api<Agent[]>("GET", agentsUrl(orgId)),
				api<Task[]>("GET", tasksUrl(orgId))
			]);
			if (turn !== latest.current) return;
			const byId = new Map(tasks.map(task => [task.id, task]));
			setAgents([...list].sort((a, b) => a.nome.localeCompare(b.nome, "it")));
			// Il server sa l'ultima riga del giro in corso; se non la sa ancora,
			// resta quella arrivata dal vivo.
			setLines(live => {
				const next: Record<string, string> = {};
				for (const agent of list) {
					if (!agent.lavoro) continue;
					const known = byId.get(agent.lavoro.taskId)?.ultimo || live[agent.nome];
					if (known) next[agent.nome] = known;
				}
				return next;
			});
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			setError((failure as Error).message || OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setAgents(null);
		setLines({});
		load();
	}, [load]);

	useEffect(() => {
		setCervello(null);
		loadCervello();
	}, [loadCervello]);

	useEvents(event => {
		if (event.type === "reconnect") {
			load();
			loadCervello();
		} else if (event.type === "cervello" && event.data.orgId === orgId) loadCervello();
		else if ((event.type === "task" || event.type === "agent") && event.data.orgId === orgId)
			load();
		// La pausa dell'azienda cambia lo stato di tutti e manda solo questo.
		else if (event.type === "org" && event.data.id === orgId) load();
		else if (event.type === "activity" && event.data.orgId === orgId) {
			const { agente, text } = event.data;
			setLines(live => (live[agente] === text ? live : { ...live, [agente]: text }));
		}
	});

	return { agents, lines, cervello, error, reload: load };
}
