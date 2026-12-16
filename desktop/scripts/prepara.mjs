// Prepara quello che va dentro l'app per il Mac, prima di `npm run dist`:
//   1. il build di web (web/dist);
//   0. prima di tutto, se in app/ c'è un file nuovo che git non traccia (fuori
//      da test/), si ferma e li elenca: nel pacchetto mancherebbe;
//   2. la copia del server in build/server: solo i file di app tracciati da
//      git (scripts/file-del-server.js), senza test/, coverage/ e
//      node_modules/, così un .env, un log o data/ locali non finiscono nel
//      .dmg; poi web/dist in build/web/dist. Lo stesso percorso
//      relativo di sviluppo: api.service.js serve ../../web/dist rispetto a
//      services/, e nell'app impacchettata server/services → web/dist;
//   3. `npm ci --omit=dev` in build/server, con le versioni del lockfile.
// Niente @electron/rebuild: sqlite3 è N-API e si carica così com'è nel
// utilityProcess di Electron (provato nello sviluppo dell'app).
//
// electron-builder.yml porta build/server e build/web fra le risorse dell'app
// (Contents/Resources/server e Contents/Resources/web).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { avvisoNonAggiunti, fileDelServer, fileNonAggiunti } from "./file-del-server.js";

const DESKTOP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const RADICE = path.join(DESKTOP, "..");
const APP = path.join(RADICE, "app");
const WEB = path.join(RADICE, "web");
const BUILD = path.join(DESKTOP, "build");
const SERVER = path.join(BUILD, "server");
const WEB_DIST = path.join(BUILD, "web", "dist");

function esegui(comando, argomenti, cwd) {
	console.log(`> ${comando} ${argomenti.join(" ")}   (${path.relative(RADICE, cwd) || "."})`);
	execFileSync(comando, argomenti, { cwd, stdio: "inherit" });
}

// 0. nessun file di app fuori da git
const avviso = avvisoNonAggiunti(fileNonAggiunti({ radice: RADICE }));
if (avviso) {
	console.error(avviso);
	process.exit(1);
}

// 1. build di web
esegui("npm", ["run", "build"], WEB);

// 2. le copie, da capo
fs.rmSync(BUILD, { recursive: true, force: true });
const daCopiare = fileDelServer({ radice: RADICE });
for (const relativo of daCopiare) {
	const destinazione = path.join(SERVER, relativo);
	fs.mkdirSync(path.dirname(destinazione), { recursive: true });
	fs.copyFileSync(path.join(APP, relativo), destinazione);
}
console.log(`Copiati ${daCopiare.length} file tracciati di app`);
fs.cpSync(path.join(WEB, "dist"), WEB_DIST, { recursive: true });

// Il postinstall di app installa le dipendenze di ../web: nel pacchetto web
// c'è solo dist, già pronto. Si toglie dalla copia; il lockfile resta valido.
const fileApp = path.join(SERVER, "package.json");
const pacchetto = JSON.parse(fs.readFileSync(fileApp, "utf8"));
delete pacchetto.scripts.postinstall;
fs.writeFileSync(fileApp, `${JSON.stringify(pacchetto, null, 2)}\n`);

// 3. le sole dipendenze di produzione
esegui("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], SERVER);

console.log(`Pronto: ${path.relative(DESKTOP, SERVER)} e ${path.relative(DESKTOP, WEB_DIST)}`);
