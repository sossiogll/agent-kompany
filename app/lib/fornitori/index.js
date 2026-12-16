"use strict";

// I fornitori di AI dei dipendenti: un modulo ciascuno, con la stessa interfaccia
// (vedi lib/fornitori/claude.js). `get` carica il modulo solo quando serve.

const ELENCO = ["claude", "codex"];
const NOMI = { claude: "Claude", codex: "GPT" };

const CARICATORI = {
	claude: () => require("./claude"),
	codex: () => require("./codex")
};

function controlla(id) {
	if (!ELENCO.includes(id)) throw new Error(`Fornitore sconosciuto: ${id}`);
}

/** L'adattatore del fornitore `id`. */
function get(id) {
	controlla(id);
	return CARICATORI[id]();
}

/** Il nome da mostrare («Claude», «GPT»). */
function nome(id) {
	controlla(id);
	return NOMI[id];
}

// Quelli usabili dai dipendenti di un'organizzazione, se l'amministratore non
// ha scelto: Claude sì (i dipendenti di prima), GPT no finché qualcuno non lo
// accende in Impostazioni → AI collegate.
const USABILI_DI_BASE = Object.freeze({ claude: true, codex: false });

/**
 * Le impostazioni dei fornitori di un'organizzazione (la colonna `fornitori`
 * di db-orgs) nella forma completa: `{ claude: { usabile }, codex: { usabile } }`.
 * Quello che manca o non è un booleano vale quello di base; un fornitore
 * sconosciuto si ignora.
 */
function impostazioniDi(valore) {
	const salvate = valore && typeof valore === "object" && !Array.isArray(valore) ? valore : {};
	return Object.fromEntries(
		ELENCO.map(id => {
			const scelto = salvate[id]?.usabile;
			return [id, { usabile: typeof scelto === "boolean" ? scelto : USABILI_DI_BASE[id] }];
		})
	);
}

/** Il fornitore `id` è usabile dai dipendenti dell'organizzazione? */
function usabile(impostazioni, id) {
	if (!ELENCO.includes(id)) return false;
	return impostazioniDi(impostazioni)[id].usabile;
}

/** Il giro di un dipendente il cui fornitore l'organizzazione ha spento. */
function nonAttivo(id) {
	return `${nome(id)} non è attivo per questa organizzazione: riattivalo in Impostazioni → AI collegate o cambia AI al dipendente`;
}

/** Un dipendente Claude senza plugin non parte; gli altri non ne hanno. */
function senzaPlugin(agent) {
	return (agent?.fornitore ?? "claude") === "claude" && (agent?.plugins ?? []).length === 0;
}

module.exports = { ELENCO, get, nome, impostazioniDi, usabile, nonAttivo, senzaPlugin };
