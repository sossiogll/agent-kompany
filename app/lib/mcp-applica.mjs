// Server MCP dello strumento `applica`: nella consegna l'agente con una
// cartella in scrittura che ha dei comandi per applicare (permessi.cartelle[].applica)
// li lancia con questo, per vedere le sue modifiche sul sito prima che il
// programma faccia il commit. Claude Code lo avvia fuori dal sandbox: i comandi
// li sceglie chi configura l'agente e arrivano qui con `--cartelle <json>`,
// insieme all'impronta dei file protetti presa dal programma prima del giro.
// L'agente sceglie solo quale cartella; se un file protetto è cambiato non
// parte niente (lib/applica).
//
// Protocollo: JSON-RPC 2.0, un messaggio per riga su stdin e stdout.

import applica from "./applica.js";

const { applyFolder, describeApply } = applica;

const arg = process.argv.indexOf("--cartelle");
let cartelle;
try {
	cartelle = JSON.parse(arg >= 0 ? process.argv[arg + 1] : "");
	if (!Array.isArray(cartelle) || cartelle.length === 0) throw new Error("vuoto");
} catch {
	console.error("Cartelle da applicare non valide");
	process.exit(1);
}

const nomi = cartelle.map(c => c.percorso);

const TOOL = {
	name: "applica",
	description:
		"Lancia i comandi che portano sul sito le modifiche fatte in una cartella che puoi modificare " +
		"(per esempio i contenuti nel database). Restituisce l'esito e l'uscita di ogni comando. " +
		"Cartelle: " +
		cartelle.map(c => `${c.percorso} (${c.comandi.join(" ; ")})`).join(", "),
	inputSchema: {
		type: "object",
		properties: {
			cartella: {
				type: "string",
				enum: nomi,
				description:
					"La cartella di cui lanciare i comandi" +
					(nomi.length === 1 ? " (facoltativa: ce n'è una)" : "")
			}
		},
		...(nomi.length > 1 ? { required: ["cartella"] } : {}),
		additionalProperties: false
	}
};

const text = (value, isError = false) => ({
	content: [{ type: "text", text: value }],
	...(isError ? { isError: true } : {})
});

// Un lancio alla volta: due giri di comandi sullo stesso sito si pesterebbero.
let coda = Promise.resolve();

function run(nome) {
	const scelta =
		nome === undefined && cartelle.length === 1
			? cartelle[0]
			: cartelle.find(c => c.percorso === nome);
	if (!scelta)
		return Promise.resolve(text(`Cartella sconosciuta: scegli fra ${nomi.join(", ")}`, true));
	const result = coda.then(async () => {
		const esito = await applyFolder({
			dir: scelta.dir,
			comandi: scelta.comandi,
			prima: scelta.impronta
		});
		return text(describeApply(esito), !esito.ok);
	});
	coda = result.catch(() => {});
	return result;
}

async function handle(message) {
	const { method, params } = message;
	switch (method) {
		case "initialize":
			return {
				protocolVersion: params?.protocolVersion ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "applica", version: "1.0.0" }
			};
		case "ping":
			return {};
		case "tools/list":
			return { tools: [TOOL] };
		case "tools/call":
			if (params?.name !== TOOL.name) {
				throw Object.assign(new Error(`Strumento sconosciuto: ${params?.name}`), {
					code: -32602
				});
			}
			return run(params.arguments?.cartella);
		default:
			throw Object.assign(new Error(`Metodo sconosciuto: ${method}`), { code: -32601 });
	}
}

const write = message => process.stdout.write(`${JSON.stringify(message)}\n`);

async function onLine(line) {
	if (!line.trim()) return;
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return write({
			jsonrpc: "2.0",
			id: null,
			error: { code: -32700, message: "JSON non valido" }
		});
	}
	const isRequest = message && typeof message === "object" && "id" in message;
	try {
		const result = await handle(message ?? {});
		if (isRequest) write({ jsonrpc: "2.0", id: message.id, result });
	} catch (error) {
		if (isRequest) {
			write({
				jsonrpc: "2.0",
				id: message.id,
				error: { code: error.code ?? -32603, message: error.message }
			});
		}
	}
}

// Righe divise solo da "\n", come in mcp-pagina.mjs.
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
	pending += chunk;
	const lines = pending.split("\n");
	pending = lines.pop();
	for (const line of lines) onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
});
process.stdin.on("end", () => onLine(pending));
