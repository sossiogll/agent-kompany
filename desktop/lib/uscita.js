"use strict";

// «Esci» con dei giri in corso sul server di questo Mac: uscendo il server si
// spegne e i giri si interrompono, quindi prima si chiede.

// Quanto si aspetta il conteggio dei giri prima di uscire senza chiedere.
const ATTESA_GIRI_MS = 3000;

const messaggioGiri = n =>
	`Ci sono ${n} giri in corso: uscendo si interrompono e potrai riprovarli. Esci lo stesso?`;

// Quanti giri lavorano, in tutte le organizzazioni del riepilogo. `alLavoro`
// può essere un numero o l'elenco dei giri.
function contaGiri(riepilogo) {
	if (!riepilogo || !Array.isArray(riepilogo.orgs)) return 0;
	let totale = 0;
	for (const org of riepilogo.orgs) {
		const alLavoro = org?.alLavoro;
		if (Array.isArray(alLavoro)) totale += alLavoro.length;
		else if (Number.isInteger(alLavoro) && alLavoro > 0) totale += alLavoro;
	}
	return totale;
}

// Una promessa che, dopo `ms`, vale `valore`, se non è finita prima.
function entro(promessa, ms, valore) {
	let timer;
	return Promise.race([
		promessa,
		new Promise(resolve => {
			timer = setTimeout(() => resolve(valore), ms);
		})
	]).finally(() => clearTimeout(timer));
}

// I giri in corso secondo GET /api/riepilogo, con la sessione della finestra
// (`fetch` è session.defaultSession.fetch). Senza riepilogo (rotta che non c'è
// ancora, sessione scaduta, server giù o bloccato oltre `timeoutMs`) non si sa:
// 0, e si esce senza chiedere. Un server che non risponde non deve tenere
// l'app accesa: lo spegnimento poi lo uccide, al più dopo 20 s.
async function giriDalServer({ base, fetch, timeoutMs = ATTESA_GIRI_MS }) {
	const controllo = new AbortController();
	const conteggio = (async () => {
		const risposta = await fetch(`${base}/api/riepilogo`, { signal: controllo.signal });
		if (!risposta.ok) return 0;
		return contaGiri(await risposta.json());
	})().catch(() => 0);
	const giri = await entro(conteggio, timeoutMs, 0);
	controllo.abort();
	return giri;
}

// true se si può uscire: nessun giro, oppure l'utente conferma. Anche un
// conteggio che fallisce o non finisce entro `timeoutMs` vale «nessun giro».
async function chiediUscita({ giriInCorso, conferma, timeoutMs = ATTESA_GIRI_MS }) {
	let giri;
	try {
		giri = await entro(Promise.resolve().then(giriInCorso), timeoutMs, 0);
	} catch {
		return true;
	}
	if (!(giri > 0)) return true;
	return Boolean(await conferma(messaggioGiri(giri)));
}

/**
 * L'uscita dell'app. → esci({ chiedi })
 * - `chiedi: true` («Esci», Cmd+Q, before-quit): con il server locale acceso
 *   chiede se ci sono giri; «Annulla» lascia tutto com'è, e la volta dopo si
 *   richiede. Una seconda richiesta mentre la domanda è in corso esce senza
 *   aspettarla.
 * - `chiedi: false`: spegne subito, anche con la domanda ancora aperta.
 * Lo spegnimento (`spegni`, poi `termina`) avviene una volta sola; se `spegni`
 * o la domanda falliscono l'app esce lo stesso.
 */
function gestoreUscita({ serverAcceso, giriInCorso, conferma, spegni, termina, timeoutMs }) {
	let spegnimento = null;
	let domanda = null;

	const spegniEdEsci = () => {
		spegnimento ??= Promise.resolve()
			.then(spegni)
			.catch(errore => console.error(errore))
			.then(termina);
		return spegnimento;
	};

	return function esci({ chiedi }) {
		// Una seconda richiesta con la domanda in corso (conteggio o dialogo):
		// Electron trasforma SIGTERM, SIGINT e lo spegnimento del Mac in un
		// before-quit, e con il dialogo aperto menu e tastiera sono bloccati.
		if (spegnimento || domanda || !chiedi || !serverAcceso()) return spegniEdEsci();
		domanda = chiediUscita({
			giriInCorso,
			// Uno spegnimento già partito non chiede più. Una domanda che fallisce
			// (il dialogo non si apre) vale «Esci»: come senza domanda.
			conferma: async testo => {
				if (spegnimento) return false;
				try {
					return await conferma(testo);
				} catch (errore) {
					console.error(errore);
					return true;
				}
			},
			timeoutMs
		})
			.then(si => (si ? spegniEdEsci() : undefined))
			.finally(() => (domanda = null));
		return domanda;
	};
}

module.exports = { messaggioGiri, contaGiri, giriDalServer, chiediUscita, gestoreUscita };
