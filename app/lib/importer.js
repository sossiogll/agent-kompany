"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { orgMeta } = require("./db");
const { createRepo } = require("./repo");
const { TASK_ID, listOrgs, loadOrg, listAgents, getTask, taskDir } = require("./store");

const RUN_FILE = /^run-(\d+)\.jsonl$/;

/** L'ultimo evento `result` di un registro: il suo costo è cumulativo. */
function lastResult(file) {
	let last = null;
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const event = JSON.parse(line);
			if (event?.type === "result") last = event;
		} catch {
			// riga troncata: si salta
		}
	}
	return last;
}

function runsOf(aiRoot, orgId, task) {
	const work = path.join(taskDir(aiRoot, orgId, task.id), "work");
	if (!fs.existsSync(work)) return [];
	return fs
		.readdirSync(work)
		.flatMap(name => {
			const match = name.match(RUN_FILE);
			return match ? [{ name, startedAt: Number(match[1]) }] : [];
		})
		.sort((a, b) => a.startedAt - b.startedAt)
		.map(({ name, startedAt }) => {
			const result = lastResult(path.join(work, name));
			return {
				orgId,
				taskId: task.id,
				agente: task.agente,
				phase: task.lavoro,
				sessione: task.sessione,
				startedAt,
				// Il registro non dice quando è finito; un giro importato è comunque
				// chiuso, non in corso.
				endedAt: startedAt,
				ok: result ? !result.is_error : null,
				costUsd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null
			};
		});
}

function agentsOf(aiRoot, orgId) {
	// Un'organizzazione può non avere ancora la cartella agents/.
	if (!fs.existsSync(path.join(aiRoot, orgId, "agents"))) return [];
	return listAgents(aiRoot, orgId);
}

function tasksOf(aiRoot, orgId) {
	const dir = path.join(aiRoot, orgId, "tasks");
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter(name => TASK_ID.test(name))
		.sort()
		.flatMap(name => {
			try {
				// `consegnati` resta sul disco: non è una colonna.
				const task = getTask(aiRoot, orgId, name);
				delete task.consegnati;
				return [task];
			} catch (error) {
				console.warn(`Task ${orgId}/${name} saltato: ${error.message}`);
				return [];
			}
		});
}

// La cartella di un task, senza la copia del repo dello sviluppatore e senza
// link: un link copiato porterebbe fuori dalla cartella del task.
function copyTaskDir(from, to) {
	fs.cpSync(from, to, {
		recursive: true,
		filter: source =>
			!fs.lstatSync(source).isSymbolicLink() && source !== path.join(from, "repo")
	});
}

/**
 * Importa una volta sola organizzazioni, agenti, task ed esecuzioni dai file
 * vecchi in `sourceRoot` (org.json, agents/*.md, tasks/<id>/task.md). Ogni
 * organizzazione nasce con repo.createOrg nella cartella delle organizzazioni
 * `aiRoot`, e le cartelle dei task si copiano nella sua tasks/. Con
 * organizzazioni già nell'elenco non fa nulla.
 */
async function importFromFiles({ sourceRoot, aiRoot, call }) {
	if ((await call("db-organizzazioni.count", {})) > 0 || !fs.existsSync(sourceRoot)) {
		return { imported: false, orgs: 0, agents: 0, tasks: 0 };
	}
	const repo = createRepo({ aiRoot, call });
	const totals = { imported: true, orgs: 0, agents: 0, tasks: 0 };
	for (const { id: orgId } of listOrgs(sourceRoot)) {
		await repo.createOrg(loadOrg(sourceRoot, orgId));
		const db = (action, params) => call(action, params, orgMeta(orgId));
		totals.orgs++;
		for (const agent of agentsOf(sourceRoot, orgId)) {
			await db("db-agents.create", {
				orgId,
				nome: agent.nome,
				ruolo: agent.ruolo,
				skill: agent.skill,
				istruzioni: agent.body,
				attivo: true,
				createdAt: Date.now()
			});
			totals.agents++;
		}
		for (const task of tasksOf(sourceRoot, orgId)) {
			await db("db-tasks.create", { ...task, orgId });
			totals.tasks++;
			for (const run of runsOf(sourceRoot, orgId, task)) await db("db-runs.create", run);
			copyTaskDir(taskDir(sourceRoot, orgId, task.id), taskDir(aiRoot, orgId, task.id));
		}
	}
	return totals;
}

module.exports = { importFromFiles };
