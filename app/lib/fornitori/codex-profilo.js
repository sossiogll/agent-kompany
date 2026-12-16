"use strict";

const path = require("node:path");

// Il recinto di Codex: la traduzione di quello che buildSettings riceve in un
// profilo di permessi di Codex (`-c permissions.ai-company.…`). Lo usano
// l'adattatore (lib/fornitori/codex) e la verifica dal vivo
// (scripts/verifica-recinto-codex.mjs), così il profilo provato è quello dei
// giri veri.
//
// Il profilo parte da `:root` in lettura e chiude la casa, /Users e /Volumes
// (come denyRead di Claude); riapre in lettura la cartella del task, le
// cartelle in lettura, le credenziali scelte, l'archivio e Node; chiude per
// nome i .env e i file non versionati; scrive solo in work/ (in consegna anche
// deliverables/ e le cartelle in scrittura, mai il loro .git né i file
// protetti). La casa Codex di ai-company è chiusa, e con lei memories/, che
// Codex altrimenti aggiunge da sé alle cartelle scrivibili.
//
// Senza `:minimal` di proposito: le regole predefinite di Codex aprirebbero in
// scrittura /tmp e /var/tmp.
//
// Accessi: vince il percorso più specifico; a parità deny > write > read; i
// glob valgono solo per deny (verifica del 18/11).
//
// I caratteri dei glob ([ ] * ?) in un percorso (prove gratuite G-glob sulla
// 0.170): una voce che li contiene è un glob. In deny un glob chiude solo il
// percorso che descrive, non quello che c'è sotto, e «a[1].txt» descrive
// «a1.txt», non il file «a[1].txt»: i percorsi negati si scrivono con quei
// caratteri fra parentesi quadre («a[[]1[]].txt»), più la voce «/**» per il
// contenuto di una cartella. In read e write Codex rifiuta i glob e il giro
// non partirebbe: lo diciamo prima, con un messaggio chiaro.

const PROFILO = "ai-company";
const GLOB = /[[\]*?]/;
const GLOB_TUTTI = /[[\]*?]/g;

// Un percorso letterale dentro un glob di Codex.
const letterale = percorso => percorso.replace(GLOB_TUTTI, c => `[${c}]`);

function nonApribile(percorso) {
	return new Error(
		`Codex non sa aprire un percorso con [, ], * o ? nel nome: ${percorso}. Rinomina la cartella o il file, o toglilo dai permessi del dipendente`
	);
}

function profiloCodex({
	fase,
	taskDir,
	readDirs = [],
	deniedFiles = [],
	credentialFiles = [],
	extraRead = [],
	workDirs = [],
	protectedFiles: protetti = [],
	domains = [],
	casaCodex,
	chiusi = []
}) {
	const consegna = fase === "consegna";
	const voci = new Map();
	// read e write: solo percorsi senza caratteri dei glob.
	const metti = (percorso, accesso) => {
		if (percorso !== ":root" && GLOB.test(percorso)) throw nonApribile(percorso);
		voci.set(percorso, accesso);
	};
	// deny: un percorso con caratteri dei glob diventa il glob del percorso
	// letterale e di quello che c'è sotto (deniedFiles può avere cartelle).
	const nega = percorso => {
		if (!GLOB.test(percorso)) return voci.set(percorso, "deny");
		voci.set(letterale(percorso), "deny");
		voci.set(`${letterale(percorso)}/**`, "deny");
	};
	metti(":root", "read");
	for (const dir of ["~", "/Users", "/Volumes", ...chiusi]) nega(dir);
	for (const dir of [taskDir, ...readDirs, ...credentialFiles, ...extraRead]) metti(dir, "read");
	for (const dir of readDirs) voci.set(`${letterale(dir)}/**/.env*`, "deny");
	metti(path.join(taskDir, "work"), "write");
	if (consegna) {
		metti(path.join(taskDir, "deliverables"), "write");
		for (const dir of workDirs) metti(dir, "write");
	}
	for (const dir of workDirs) metti(path.join(dir, ".git"), "read");
	for (const file of protetti) metti(file, "read");
	for (const file of deniedFiles) nega(file);
	nega(casaCodex);
	nega(path.join(casaCodex, "memories"));

	const rete = domains.length
		? { enabled: true, domains: Object.fromEntries(domains.map(d => [d, "allow"])) }
		: { enabled: false };
	return [
		`permissions.${PROFILO}.filesystem=${toml(Object.fromEntries(voci))}`,
		`permissions.${PROFILO}.network=${toml(rete)}`,
		// Senza il proxy di Codex `enabled = true` aprirebbe tutta la rete:
		// i domini li applica solo il proxy.
		"features.network_proxy=true"
	];
}

// Una stringa TOML fra virgolette. JSON.stringify va quasi bene: in più TOML
// vuole escape anche per DEL (U+007F) e non accetta i surrogati spaiati (che
// diventano U+FFFD). Senza questo un prompt con quei caratteri farebbe
// fallire la lettura della configurazione.
function stringa(testo) {
	return JSON.stringify(String(testo).toWellFormed()).replace(/\u007f/g, "\\u007F");
}

// TOML in linea: tabelle, elenchi, stringhe, numeri e booleani.
function toml(valore) {
	if (Array.isArray(valore)) return `[${valore.map(toml).join(", ")}]`;
	if (valore && typeof valore === "object")
		return `{${Object.entries(valore)
			.map(([k, v]) => `${stringa(k)}=${toml(v)}`)
			.join(", ")}}`;
	if (typeof valore === "string") return stringa(valore);
	return JSON.stringify(valore);
}

module.exports = { PROFILO, profiloCodex, letterale, toml };
