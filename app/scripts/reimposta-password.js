"use strict";

/**
 * La password dimenticata, dal terminale del server: `npm run password -- <email>`.
 * Scrive in sistema.sqlite (la cartella dati di lib/paths) un link della
 * password per quell'utente, valido sette giorni e una volta sola, e stampa
 * solo il suo percorso `/invito/<token>`: si apre sull'indirizzo della bacheca.
 * I link della password ancora aperti per lo stesso utente si annullano. Serve
 * soprattutto al proprietario, che non può chiederlo a nessuno.
 *
 * Scrive direttamente nel file, anche con il server acceso (SQLite in WAL).
 */

const fs = require("node:fs");
const knex = require("knex");

const { SYSTEM_DB } = require("../lib/paths");
const { INVITO_DURATA, invitoPath, newToken, normalizeEmail } = require("../lib/accesso");

const NESSUNO = "Nessun utente con questa email";

async function reimposta(given) {
	const email = normalizeEmail(given);
	// Senza il file non c'è nessun utente: knex ne creerebbe uno vuoto.
	if (!email || !fs.existsSync(SYSTEM_DB)) return null;
	const db = knex({
		client: "sqlite3",
		connection: { filename: SYSTEM_DB },
		useNullAsDefault: true,
		pool: {
			min: 1,
			max: 1,
			afterCreate: (connection, done) => connection.run("PRAGMA busy_timeout=5000", done)
		}
	});
	try {
		if (!(await db.schema.hasTable("utenti")) || !(await db.schema.hasTable("inviti")))
			return null;
		const user = await db("utenti").select("id", "email", "attivo").where({ email }).first();
		if (!user || !user.attivo) return null;
		const { token, hash } = newToken();
		const now = Date.now();
		await db.transaction(async trx => {
			await trx("inviti").where({ tipo: "password", utenteId: user.id, usato: false }).del();
			await trx("inviti").insert({
				id: hash,
				tipo: "password",
				orgId: null,
				email: user.email,
				ruolo: null,
				utenteId: user.id,
				creatoDa: null,
				createdAt: now,
				scade: now + INVITO_DURATA,
				usato: false
			});
		});
		return invitoPath(token);
	} finally {
		await db.destroy();
	}
}

async function main() {
	const link = await reimposta(process.argv[2]);
	if (!link) {
		process.stderr.write(`${NESSUNO}\n`);
		process.exitCode = 1;
		return;
	}
	process.stdout.write(`${link}\n`);
}

main().catch(err => {
	process.stderr.write(`${err.message}\n`);
	process.exitCode = 1;
});
