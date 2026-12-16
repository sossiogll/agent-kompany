"use strict";

// Il riepilogo per la barra dei menu e le notifiche: GET /api/riepilogo con la
// sessione della finestra, ogni 20 s (il timer lo tiene main.js).
// - 401: «Accedi», nessun avviso, e niente più richieste finché la finestra
//   non carica una pagina nuova (riprendi()): niente errori a ripetizione.
// - Errore di rete o del server: «Il server non risponde», si riprova al giro dopo.

const { menuDa, menuSenzaServer } = require("./barra");
const { nuove } = require("./notifiche");

const ATTESA_MS = 10 * 1000;

const SOTTOTITOLI = {
	decidere: "Aspetta una tua decisione",
	errore: "Si è fermato con un errore",
	pubblicare: "Da pubblicare adesso"
};

const testoAvviso = avviso => ({ title: avviso.titolo, subtitle: SOTTOTITOLI[avviso.tipo] });

const indirizzoTask = (base, { orgId, taskId }) =>
	`${base}/o/${encodeURIComponent(orgId)}/tasks/${encodeURIComponent(taskId)}`;

const indirizzoUscita = (base, { orgId, uscitaId }) =>
	`${base}/o/${encodeURIComponent(orgId)}/pubblicazioni/${encodeURIComponent(uscitaId)}`;

// Dove porta il clic su un avviso: la scheda dell'uscita o il task.
const indirizzoAvviso = (base, avviso) =>
	avviso.tipo === "pubblicare" ? indirizzoUscita(base, avviso) : indirizzoTask(base, avviso);

const indirizzoOrg = (base, orgId) => `${base}/o/${encodeURIComponent(orgId)}/dashboard`;

/**
 * creaControllo({ base: () => indirizzo|null, fetch, mostra(menu), notifica(avviso), timeoutMs })
 * → { interroga(), riprendi(), sospeso() }
 * interroga() fa un giro (uno alla volta) e dice com'è andato: "ok", "accedi",
 * "sospeso", "non-risponde", "senza-server", "cambiato" (il server è cambiato
 * a metà giro: la risposta non vale più) o "errore" (un errore inatteso, nel
 * log: interroga e riprendi non rifiutano mai).
 */
function creaControllo({ base, fetch, mostra, notifica, timeoutMs = ATTESA_MS }) {
	let sospeso = false;
	let notificate = null;
	let ultimaBase = null;
	let inCorso = null;

	async function giro() {
		const radice = base();
		// Un server nuovo: i suoi task si memorizzano al primo giro, senza avvisi.
		if (radice !== ultimaBase) {
			ultimaBase = radice;
			notificate = null;
		}
		if (!radice) {
			mostra(menuSenzaServer());
			return "senza-server";
		}
		if (sospeso) return "sospeso";
		const nonRisponde = () => {
			mostra(menuSenzaServer(`Il server non risponde: ${radice}`));
			return "non-risponde";
		};
		let riepilogo;
		let status;
		try {
			const risposta = await fetch(`${radice}/api/riepilogo`, { signal: AbortSignal.timeout(timeoutMs) });
			status = risposta.status;
			if (risposta.ok) riepilogo = await risposta.json();
		} catch {
			return base() === radice ? nonRisponde() : "cambiato";
		}
		if (base() !== radice) return "cambiato";
		if (status === 401) {
			sospeso = true;
			notificate = null;
			mostra(menuDa(null, { accesso: false }));
			return "accedi";
		}
		if (!riepilogo || typeof riepilogo !== "object") return nonRisponde();
		const esito = nuove(notificate, riepilogo);
		notificate = esito.stato;
		for (const avviso of esito.avvisi) notifica(avviso);
		mostra(menuDa(riepilogo, { accesso: true }));
		return "ok";
	}

	// Mai rifiutata: la chiamano un timer e gli eventi della finestra.
	function interroga() {
		inCorso ??= giro()
			.catch(errore => {
				console.error(`Riepilogo: ${errore?.message ?? errore}`);
				return "errore";
			})
			.finally(() => (inCorso = null));
		return inCorso;
	}

	// Una pagina nuova nella finestra (il login, una ricarica): si torna a interrogare.
	async function riprendi() {
		sospeso = false;
		// Un giro già partito può aver visto la sessione di prima.
		if (inCorso) await inCorso.catch(() => {});
		sospeso = false;
		return interroga();
	}

	return { interroga, riprendi, sospeso: () => sospeso };
}

module.exports = { creaControllo, testoAvviso, indirizzoTask, indirizzoUscita, indirizzoAvviso, indirizzoOrg };
