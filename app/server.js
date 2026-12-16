"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Runner, ServiceBroker } = require("moleculer");

const { notePort } = require("./lib/passaggio");

/**
 * La bacheca avviata da codice: `npm start` (node server.js) e l'app del Mac,
 * che lancia questo file in un utilityProcess di Electron con
 * AI_COMPANY_PORT=0 (la porta la sceglie il sistema).
 *
 * Carica moleculer.config.js e tutti i services/**\/*.service.js, avvia il
 * broker e scrive nel log la porta vera. Dentro un utilityProcess
 * (process.parentPort) manda { tipo: "pronto", porta }, oppure
 * { tipo: "errore", messaggio } se la partenza fallisce, e allora esce con 1.
 * Al messaggio { tipo: "spegni" }, a SIGTERM e a SIGINT ferma il broker ed
 * esce con 0.
 */

const SERVIZI = path.join(__dirname, "services");

// Le opzioni del broker come le prepara moleculer-runner per `npm start` di
// prima: moleculer.config.js, i valori predefiniti di Moleculer e le variabili
// d'ambiente (LOGLEVEL, MOL_…). I segnali li gestisce avvia(), non il broker.
function opzioni() {
	const runner = new Runner();
	runner.flags = {};
	runner.mergeOptions(require("./moleculer.config"));
	return { ...runner.config, skipProcessEventRegistration: true };
}

// Tutti i *.service.js, anche nelle sottocartelle (services/db), in un ordine
// fisso. Senza glob: il percorso dell'app può contenere caratteri speciali.
function fileDeiServizi(dir = SERVIZI) {
	return fs
		.readdirSync(dir, { recursive: true })
		.filter(file => file.endsWith(".service.js"))
		.sort()
		.map(file => path.join(dir, file));
}

const messaggioDi = error => String(error?.message ?? error);

async function avvia({ parentPort = process.parentPort, esci = code => process.exit(code) } = {}) {
	const broker = new ServiceBroker(opzioni());

	// Una chiusura sola, anche se arrivano più segnali o un segnale e
	// «spegni». broker.stop() di norma non rifiuta (gli errori dei servizi li
	// scrive lui); se rifiuta lo stesso, l'errore si scrive e si esce con 0:
	// il processo non ha altro da fare, e un rifiuto non deve diventare 1.
	let chiusura = null;
	const spegni = () => {
		chiusura ??= broker
			.stop()
			.catch(error => broker.logger.error(error))
			.then(() => esci(0));
		return chiusura;
	};
	process.on("SIGTERM", spegni);
	process.on("SIGINT", spegni);
	// In Electron il messaggio arriva come MessageEvent: i dati sono in `data`.
	parentPort?.on("message", evento => {
		if (evento?.data?.tipo === "spegni") spegni();
	});

	try {
		for (const file of fileDeiServizi()) broker.loadService(file);
		await broker.start();
	} catch (error) {
		const messaggio = messaggioDi(error);
		// Su stderr anche con il log spento (LOGGER=false); su una pipe la
		// scrittura può finire dopo: si esce quando è finita.
		await new Promise(resolve =>
			process.stderr.write(`ai-company non parte: ${messaggio}\n`, resolve)
		);
		parentPort?.postMessage({ tipo: "errore", messaggio });
		// postMessage non ha una richiamata: un attimo perché il messaggio parta.
		await new Promise(resolve => setTimeout(resolve, 200));
		return esci(1);
	}

	const porta = broker.getLocalService("api").server.address().port;
	broker.logger.info(`ai-company in ascolto su http://127.0.0.1:${porta}`);
	// La porta accanto al pid della cartella dati: l'app del Mac la trova lì.
	const istanze = broker.getLocalService("istanze");
	try {
		if (istanze) notePort(istanze.settings.dataDir, porta);
	} catch (error) {
		broker.logger.warn(`Porta non scritta in in-uso.pid: ${messaggioDi(error)}`);
	}
	parentPort?.postMessage({ tipo: "pronto", porta });
	return { broker, porta };
}

module.exports = { avvia, fileDeiServizi, messaggioDi };

if (require.main === module) avvia();
