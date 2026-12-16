"use strict";

const { AI_ROOT, DATA_DIR, LEGACY_DB } = require("../lib/paths");
const { lockDataDir, migrateToInstances } = require("../lib/passaggio");

// La data di oggi, AAAA-MM-GG, nel fuso del computer: il nome della copia di sicurezza.
function today() {
	const now = new Date();
	const pad = n => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * La cartella dati, alla partenza: un solo programma alla volta, e il
 * passaggio, una volta sola, dal database unico di prima a un database per
 * organizzazione (lib/passaggio). tasks, orgs e agents aspettano questo
 * servizio: quando partono le organizzazioni sono già registrate, e
 * l'importazione dai file di prima non trova l'elenco vuoto. Un errore ferma
 * la partenza del programma.
 */
module.exports = {
	name: "istanze",

	dependencies: ["db-organizzazioni"],

	settings: {
		dataDir: DATA_DIR,
		// Il database di prima e la cartella con i task di ogni organizzazione.
		legacyDb: LEGACY_DB,
		legacyRoot: AI_ROOT
	},

	async started() {
		const { dataDir, legacyDb, legacyRoot } = this.settings;
		this.release = lockDataDir(dataDir);
		try {
			const result = await migrateToInstances({
				legacyDb,
				legacyRoot,
				dataDir,
				register: org => this.broker.call("db-organizzazioni.create", org),
				// Un'organizzazione che non è nell'elenco è già tolta.
				unregister: id =>
					this.broker.call("db-organizzazioni.remove", { id }).catch(error => {
						if (error.code !== 404) throw error;
					}),
				registered: () => this.broker.call("db-organizzazioni.count", {}),
				today: today(),
				warn: message => this.logger.warn(message)
			});
			if (result.motivo)
				this.logger.warn(
					`Il database di prima ${legacyDb} c'è ancora, ma il passaggio non parte: ${result.motivo}`
				);
			if (!result.fatto) return;
			this.logger.info(
				`Passaggio alle istanze fatto: ${result.orgs.length} organizzazioni in ${dataDir}; ` +
					`il database di prima è ora ${legacyDb}.migrato`
			);
			for (const { id, righe, task } of result.orgs) {
				const conti = Object.entries(righe)
					.map(([tabella, n]) => `${tabella} ${n}`)
					.join(", ");
				this.logger.info(`Passaggio alle istanze: ${id}, righe ${conti}; task ${task}`);
			}
		} catch (error) {
			this.release();
			this.release = null;
			throw error;
		}
	},

	stopped() {
		this.release?.();
		this.release = null;
	}
};
