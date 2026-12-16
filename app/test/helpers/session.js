"use strict";

const http = require("node:http");

const { seedUser } = require("./seed");

const COOKIE = "ai_company_sessione";

// Il proprietario delle prove di prima: si chiama come chi le ha scritte, così
// i task creati dall'API hanno ancora `creatoDa` «Alessandro».
const PROPRIETARIO = {
	nome: "Alessandro",
	email: "proprietario@example.com",
	password: "password-del-proprietario",
	proprietario: true
};

/**
 * Entra come dalla pagina di accesso, con POST /api/accesso/entra sul server
 * della porta `port`: il cookie della sessione (`ai_company_sessione=<token>`)
 * da rimandare nell'intestazione Cookie. Un accesso rifiutato è un errore.
 */
function login(port, email, password) {
	const host = `127.0.0.1:${port}`;
	const headers = { Host: host, Origin: `http://${host}`, "Content-Type": "application/json" };
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port, method: "POST", path: "/api/accesso/entra", headers },
			res => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", chunk => {
					text += chunk;
				});
				res.on("end", () => {
					const cookie = (res.headers["set-cookie"] ?? [])
						.map(line => line.split(";")[0])
						.find(value => value.startsWith(`${COOKIE}=`));
					if (res.statusCode !== 200 || !cookie)
						return reject(new Error(`Accesso rifiutato (${res.statusCode}): ${text}`));
					resolve(cookie);
				});
			}
		);
		req.on("error", reject);
		req.end(JSON.stringify({ email, password }));
	});
}

/**
 * Il cookie del proprietario: lo crea in db-utenti se non c'è ancora (anche
 * dopo un riavvio del broker sulla stessa cartella dati) e gli apre una
 * sessione in db-sessioni come fa accesso.entra, senza verificare la password:
 * scrypt non entra nei tempi delle prove (una ha requestTimeout di 50 ms).
 * L'accesso vero lo prova `login`.
 */
async function ownerCookie(call) {
	const { newToken } = require("../../lib/accesso");
	const { email } = PROPRIETARIO;
	let [owner] = await call("db-utenti.find", { query: { email }, limit: 1 });
	owner ??= await seedUser(call, PROPRIETARIO);
	const { token, hash } = newToken();
	const now = Date.now();
	await call("db-sessioni.create", {
		id: hash,
		utenteId: owner.id,
		createdAt: now,
		usataAt: now
	});
	return `${COOKIE}=${token}`;
}

module.exports = { login, ownerCookie, PROPRIETARIO };
