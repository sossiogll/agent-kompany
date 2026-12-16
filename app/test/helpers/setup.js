"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Ogni file di test ha la sua cartella temporanea. Rete di sicurezza: anche un
// test che si dimentica di useTempData lavora in una cartella usa e getta e non
// apre mai ai-company/data/ai-company.sqlite, né la cartella dati vera in
// ~/Library/Application Support. useTempData e i test che spostano i dati li
// cambiano ancora.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-prove-"));
const root = path.join(dir, "ai-company");
fs.mkdirSync(path.join(root, "data"), { recursive: true });
process.env.AI_COMPANY_ROOT = root;
process.env.AI_COMPANY_DB = path.join(root, "data", "ai-company.sqlite");
process.env.AI_COMPANY_DATA = path.join(dir, "dati");

// Il sito di prova dello sviluppatore: nei test mai Docker. All'avvio il servizio
// dei task spegne la 8093 (una consegna interrotta può averla lasciata accesa):
// con il sito vero un test fermerebbe i container di un programma acceso.
process.env.AI_COMPANY_SITO_AGENTE = "finto";

// Le copie dei plugin di ogni giro: anche queste usa e getta, così l'avvio del
// runner nei test non toglie mai le copie di un programma vero acceso.
// Fuori da `dir`: le copie non possono stare dentro il repo che contiene ai-company.
const copies = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-copie-"));
process.env.AI_COMPANY_PLUGIN_COPIES = path.join(copies, "copie-plugin");

afterAll(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(copies, { recursive: true, force: true });
});
