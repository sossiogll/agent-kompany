"use strict";

const { createArchivio, documentoDelTask } = require("./archivio");
const { isOrgNotFound, orgMeta } = require("./db");
const { PERMESSI_DI_PRIMA, withOrgAccess } = require("./permissions");

// Le migrazioni girano in ogni organizzazione, una dopo l'altra: `fn` riceve le
// chiamate ai servizi dati di quell'organizzazione (e il suo id) e restituisce
// quante righe ha cambiato. Un'organizzazione nell'elenco senza la sua
// cartella si salta con un avviso: le altre non restano ferme per lei.
async function inEveryOrg(call, fn, warn) {
	let changed = 0;
	for (const { id } of await call("db-organizzazioni.find", { sort: "id" })) {
		try {
			changed += await fn((action, params) => call(action, params, orgMeta(id)), id);
		} catch (error) {
			if (!isOrgNotFound(error)) throw error;
			warn(
				`Migrazioni: organizzazione ${id} saltata, è nell'elenco ma la sua cartella non c'è`
			);
		}
	}
	return changed;
}

const consoleWarn = message => console.warn(message);

/**
 * Il plugin passa dall'organizzazione all'agente. Ogni agente senza plugin
 * prende quello della sua organizzazione (nessuno, se lei non ne ha) e le sue
 * skill ricevono il nome del plugin davanti: `seo-audit` diventa
 * `claude-seo:seo-audit`. La colonna `orgs.plugin` resta com'è.
 *
 * Gira a ogni avvio: un agente che ha già i suoi plugin non si tocca, e un
 * agente che non cambia non si riscrive. Restituisce quanti agenti ha cambiato.
 */
function migratePluginsToAgents(call, warn = consoleWarn) {
	return inEveryOrg(call, migrateOrgPlugins, warn);
}

async function migrateOrgPlugins(call) {
	let changed = 0;
	for (const org of await call("db-orgs.find", {})) {
		const plugin = typeof org.plugin === "string" && org.plugin ? org.plugin : null;
		for (const agent of await call("db-agents.find", { query: { orgId: org.id } })) {
			const current = Array.isArray(agent.plugins) ? agent.plugins : [];
			if (current.length > 0) continue;
			// I plugin sono di Claude Code: un dipendente GPT non ne ha.
			if (agent.fornitore && agent.fornitore !== "claude") continue;
			const skill = Array.isArray(agent.skill) ? agent.skill : [];
			const plugins = plugin ? [plugin] : [];
			// Senza un plugin a cui legarle, le skill restano come sono.
			const prefixed = plugin
				? skill.map(name => (String(name).includes(":") ? name : `${plugin}:${name}`))
				: skill;
			const same =
				Array.isArray(agent.plugins) &&
				plugins.length === 0 &&
				prefixed.every((name, i) => name === skill[i]);
			if (same) continue;
			await call("db-agents.update", { id: agent.id, plugins, skill: prefixed });
			changed++;
		}
	}
	return changed;
}

/**
 * I permessi passano all'agente. Gli agenti che ci sono già, con la colonna
 * vuota, ricevono quelli che avevano di fatto: ricerca e lettura web sì,
 * nient'altro. Gli agenti nuovi li hanno già salvati (services/agents), tutti
 * spenti se non scelti.
 *
 * Gira a ogni avvio: un agente che ha i suoi permessi non si tocca.
 * Restituisce quanti agenti ha cambiato.
 */
function migrateAgentPermissions(call, warn = consoleWarn) {
	return inEveryOrg(call, migrateOrgPermissions, warn);
}

async function migrateOrgPermissions(call) {
	let changed = 0;
	for (const agent of await call("db-agents.find", {})) {
		const { permessi } = agent;
		if (permessi && typeof permessi === "object" && !Array.isArray(permessi)) continue;
		await call("db-agents.update", { id: agent.id, permessi: PERMESSI_DI_PRIMA });
		changed++;
	}
	return changed;
}

/**
 * Cartelle da leggere e credenziali passano dall'organizzazione all'agente:
 * ogni agente le riceve in lettura (accanto alle sue, senza doppioni), poi
 * l'organizzazione resta senza. Nessuno perde quello che leggeva; chi non ne
 * ha bisogno si toglie dal modulo dell'agente.
 *
 * Gira a ogni avvio: un'organizzazione senza cartelle né credenziali non si
 * tocca. Se si ferma a metà, la volta dopo riparte senza doppioni.
 * Restituisce quanti agenti ha cambiato.
 */
function migrateOrgAccessToAgents(call, warn = consoleWarn) {
	return inEveryOrg(call, migrateOrgAccess, warn);
}

async function migrateOrgAccess(call) {
	let changed = 0;
	for (const org of await call("db-orgs.find", {})) {
		const read = Array.isArray(org.read) ? org.read : [];
		const credentials = Array.isArray(org.credentials) ? org.credentials : [];
		if (read.length === 0 && credentials.length === 0) continue;
		for (const agent of await call("db-agents.find", { query: { orgId: org.id } })) {
			const { value, changed: different } = withOrgAccess(agent.permessi, {
				read,
				credentials
			});
			if (!different) continue;
			await call("db-agents.update", { id: agent.id, permessi: value });
			changed++;
		}
		await call("db-orgs.update", { id: org.id, read: [], credentials: [] });
	}
	return changed;
}

/**
 * I task proposti da un agente prima del campo `propostoDa` hanno solo
 * `creatoDa` col nome dell'agente: era l'unica strada che lo scriveva diverso
 * da «Alessandro» (lib/workflow, delega). Ricevono `propostoDa` = quel nome.
 *
 * Gira a ogni avvio: un task che ha già `propostoDa` non si tocca.
 * Restituisce quanti task ha cambiato.
 */
function migrateTaskProvenance(call, warn = consoleWarn) {
	return inEveryOrg(call, migrateOrgProvenance, warn);
}

async function migrateOrgProvenance(call) {
	let changed = 0;
	for (const task of await call("db-tasks.find", {})) {
		const autore = String(task.creatoDa ?? "").trim();
		if (task.propostoDa || !autore || autore === "Alessandro") continue;
		await call("db-tasks.update", { id: task.id, propostoDa: autore });
		changed++;
	}
	return changed;
}

/**
 * La delega a mano (`permessi.delega`) lascia il posto all'organigramma: chi
 * può proporre task a chi lo dice «Risponde a» (lib/organigramma). Ogni agente
 * perde la chiave; se la lista non era vuota lo si dice, perché la sua
 * delega non si traduce da sola in una gerarchia.
 *
 * Gira a ogni avvio: un agente senza la chiave non si tocca. Restituisce
 * quanti agenti ha cambiato.
 */
function migrateDelegaToHierarchy(call, warn = consoleWarn) {
	return inEveryOrg(call, orgCall => migrateOrgDelega(orgCall, warn), warn);
}

async function migrateOrgDelega(call, warn) {
	let changed = 0;
	for (const org of await call("db-orgs.find", {})) {
		for (const agent of await call("db-agents.find", { query: { orgId: org.id } })) {
			const { permessi } = agent;
			if (!permessi || typeof permessi !== "object" || Array.isArray(permessi)) continue;
			if (!("delega" in permessi)) continue;
			const { delega, ...resto } = permessi;
			await call("db-agents.update", { id: agent.id, permessi: resto });
			changed++;
			if (Array.isArray(delega) && delega.length > 0)
				warn(
					`Migrazioni: la delega di ${agent.nome} (${org.name ?? org.id}) è tolta: ora vale l'organigramma`
				);
		}
	}
	return changed;
}

/**
 * I documenti consegnati prima dell'archivio ci entrano: ogni .md di
 * deliverables/ di ogni task (lib/archivio, importLegacy), copiato e non
 * spostato. Il task si segna (`documentiImportati`), anche senza documenti.
 *
 * Solo i task con `documentiImportati` null, cioè di prima dell'archivio: i
 * nuovi nascono con la lista vuota (lib/repo), e una loro consegna fallita non
 * entra nell'archivio. Gira a ogni avvio: un task già segnato non si guarda
 * più, così un documento importato ed eliminato da una persona non torna. Restituisce quanti
 * documenti ha importato.
 *
 * I documenti importati prima della colonna `taskCreato` ricevono la data di
 * creazione del loro task, se il task li nomina in documentiImportati: un
 * task eliminato e rifatto con lo stesso id non si prende quelli dell'altro.
 */
function migrateDeliveredDocuments(call, aiRoot, warn = consoleWarn) {
	const archivio = createArchivio({ aiRoot, call });
	return inEveryOrg(
		call,
		async (orgCall, orgId) => {
			let imported = 0;
			for (const task of await orgCall("db-tasks.find", { query: { orgId } })) {
				if (task.documentiImportati !== null && task.documentiImportati !== undefined) {
					await fillTaskCreato(orgCall, orgId, task);
					continue;
				}
				// Un task che non si legge (permessi, disco) non ferma l'avvio: resta
				// da segnare e si riprova al prossimo. Così anche un suo file che non
				// si legge o non si scrive (lib/archivio); un file saltato apposta no.
				try {
					const { importati, avvisi } = await archivio.importLegacy(orgId, task);
					for (const avviso of avvisi)
						warn(`Migrazioni: documenti del task ${task.id} (${orgId}): ${avviso}`);
					imported += importati;
				} catch (error) {
					if (isOrgNotFound(error)) throw error;
					warn(
						`Migrazioni: documenti del task ${task.id} (${orgId}) non importati: ${error.message}`
					);
				}
			}
			return imported;
		},
		warn
	);
}

// taskCreato nei documenti di un task già segnato che non lo hanno.
async function fillTaskCreato(orgCall, orgId, task) {
	if (!task.creato || !task.documentiImportati.length) return;
	const documenti = await orgCall("db-documenti.find", { query: { orgId, taskId: task.id } });
	for (const doc of documenti)
		if (!doc.taskCreato && documentoDelTask(task.documentiImportati, doc))
			await orgCall("db-documenti.update", { id: doc.id, taskCreato: task.creato });
}

module.exports = {
	migrateAgentPermissions,
	migrateDelegaToHierarchy,
	migrateDeliveredDocuments,
	migrateOrgAccessToAgents,
	migratePluginsToAgents,
	migrateTaskProvenance
};
