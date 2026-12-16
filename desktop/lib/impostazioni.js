"use strict";

// Impostazioni dell'app: <dir>/impostazioni.json.
// Il file è piccolo e lo scrive solo l'app, ma può restare a metà o essere
// modificato a mano: la lettura non fallisce mai, riparte dai valori di partenza.

const fs = require("node:fs");
const path = require("node:path");

const NOME_FILE = "impostazioni.json";
const PARTENZA = Object.freeze({
	modo: "locale",
	indirizzo: "",
	repository: "",
	avvioAlLogin: false,
	claude: "",
	codex: ""
});
const MODI = ["locale", "server"];

// Restituisce null se l'indirizzo va bene, altrimenti il messaggio d'errore.
function indirizzoValido(testo) {
	if (typeof testo !== "string" || testo.trim() === "") {
		return "Scrivi l'indirizzo del server, per esempio https://ai.esempio.it";
	}
	let url;
	try {
		url = new URL(testo.trim());
	} catch {
		return "L'indirizzo non è valido: deve cominciare con https://";
	}
	if (/\s/.test(testo.trim()) || url.hostname === "") {
		return "L'indirizzo non è valido: manca il nome del server";
	}
	if (url.username || url.password) {
		return "L'indirizzo non deve contenere nome utente o password";
	}
	if (url.protocol === "https:") return null;
	if (url.protocol === "http:") {
		if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
			return url.port ? null : "Per l'indirizzo locale indica la porta, per esempio http://127.0.0.1:4800";
		}
		return "L'indirizzo deve cominciare con https://";
	}
	return "L'indirizzo deve cominciare con https://";
}

// Un messaggio d'errore per ogni campo che non va bene (solo quelli passati).
function controllaCampi(campi) {
	const errori = {};
	if ("modo" in campi && !MODI.includes(campi.modo)) {
		errori.modo = "La modalità deve essere «locale» o «server»";
	}
	if ("indirizzo" in campi && typeof campi.indirizzo !== "string") {
		errori.indirizzo = "L'indirizzo deve essere un testo";
	}
	for (const campo of ["repository", "claude", "codex"]) {
		if (campo in campi && typeof campi[campo] !== "string") {
			errori[campo] = "Deve essere un testo";
		}
	}
	if ("avvioAlLogin" in campi && typeof campi.avvioAlLogin !== "boolean") {
		errori.avvioAlLogin = "Deve essere sì o no";
	}
	return errori;
}

// Tiene dal file solo i campi validi; gli altri tornano al valore di partenza.
function pulisci(grezzo) {
	const risultato = { ...PARTENZA };
	const errori = controllaCampi(grezzo);
	for (const campo of Object.keys(PARTENZA)) {
		if (campo in grezzo && !(campo in errori)) risultato[campo] = grezzo[campo];
	}
	if (risultato.indirizzo !== "" && indirizzoValido(risultato.indirizzo) !== null) {
		risultato.indirizzo = "";
	}
	// In modo server senza un indirizzo utilizzabile l'app non avrebbe nulla da aprire.
	if (risultato.modo === "server" && indirizzoValido(risultato.indirizzo) !== null) {
		risultato.modo = "locale";
	}
	return risultato;
}

function leggi(dir) {
	const file = path.join(dir, NOME_FILE);
	let testo;
	try {
		testo = fs.readFileSync(file, "utf8");
	} catch {
		return { ...PARTENZA };
	}
	let grezzo;
	try {
		grezzo = JSON.parse(testo);
	} catch {
		grezzo = null;
	}
	if (grezzo === null || typeof grezzo !== "object" || Array.isArray(grezzo)) {
		// Si tiene una copia del file rotto, così non si perde nulla.
		try {
			fs.renameSync(file, `${file}.rotto`);
		} catch {
			// niente da fare: si riparte comunque dalla partenza
		}
		return { ...PARTENZA };
	}
	return pulisci(grezzo);
}

function salva(dir, parziali) {
	const nuovi = {};
	for (const campo of Object.keys(PARTENZA)) {
		if (parziali && campo in parziali) {
			const v = parziali[campo];
			nuovi[campo] = typeof v === "string" ? v.trim() : v;
		}
	}
	const errori = controllaCampi(nuovi);
	const completi = { ...leggi(dir), ...nuovi };
	if (completi.modo === "server" && !errori.indirizzo) {
		const messaggio = indirizzoValido(completi.indirizzo);
		if (messaggio !== null) errori.indirizzo = messaggio;
	}
	if (Object.keys(errori).length > 0) return { ok: false, errori };

	const file = path.join(dir, NOME_FILE);
	const temporaneo = `${file}.${process.pid}.tmp`;
	try {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(temporaneo, `${JSON.stringify(completi, null, "\t")}\n`, { mode: 0o600 });
		fs.chmodSync(temporaneo, 0o600);
		fs.renameSync(temporaneo, file);
	} catch (errore) {
		try {
			fs.rmSync(temporaneo, { force: true });
		} catch {
			// il temporaneo non c'è o non si toglie: pazienza
		}
		return { ok: false, errori: { file: `Non riesco a salvare le impostazioni: ${errore.message}` } };
	}
	return { ok: true, errori: {} };
}

module.exports = { leggi, salva, indirizzoValido };
