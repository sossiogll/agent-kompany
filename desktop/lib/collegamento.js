"use strict";

// Un collegamento alla volta. «Riprova» premuto due volte non avvia due
// server: la seconda richiesta riceve il collegamento in corso. Le impostazioni
// salvate durante un collegamento invece (diNuovo) non possono aspettarlo e
// basta, perché quello è partito con le impostazioni di prima: a collegamento
// finito, bene o male, se ne fa un altro (uno solo, per quanti salvataggi
// arrivino), e chi l'ha chiesto aspetta quello.

/**
 * unoAllaVolta(lavoro) → collega({ diNuovo }) → la promessa del collegamento
 * che vale per chi chiama.
 */
function unoAllaVolta(lavoro) {
	let corrente = null;
	let seguente = null;

	function avvia() {
		let promessa;
		try {
			promessa = Promise.resolve(lavoro());
		} catch (errore) {
			promessa = Promise.reject(errore);
		}
		corrente = promessa;
		const libera = () => {
			if (corrente === promessa) corrente = null;
			if (!seguente) return;
			const { risolvi } = seguente;
			seguente = null;
			risolvi(avvia());
		};
		promessa.then(libera, libera);
		return promessa;
	}

	return function collega({ diNuovo = false } = {}) {
		if (!corrente) return avvia();
		if (!diNuovo) return corrente;
		if (!seguente) {
			let risolvi;
			const promessa = new Promise(resolve => (risolvi = resolve));
			seguente = { promessa, risolvi };
		}
		return seguente.promessa;
	};
}

module.exports = { unoAllaVolta };
