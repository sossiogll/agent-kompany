// Server MCP dello strumento `pagina`: lo sviluppatore legge con questo le
// pagine del sito di prova sulla 8093, che la sua shell non raggiunge. Un
// agente con dei siti locali legge quelli: ogni porta arriva con un
// `--porta <n>` (scelte da chi configura l'agente).
// Claude Code lo avvia fuori dal sandbox, quindi da qui si arriva a ogni
// servizio di 127.0.0.1: il controllo di `percorso` e `porta` è l'unica
// barriera fra l'agente e il resto del Mac. Host e porte stanno nel codice,
// solo GET, mai un redirect seguito.
//
// Protocollo: JSON-RPC 2.0, un messaggio per riga su stdin e stdout.

const PORT_TEXTS = process.argv.flatMap((arg, i) =>
	arg === "--porta" ? [process.argv[i + 1]] : []
);
if (PORT_TEXTS.length === 0) PORT_TEXTS.push(process.env.SITO_AGENTE_PORT ?? "8093");
const PORTS = [];
for (const portText of PORT_TEXTS) {
	const port = Number(portText);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		console.error(`Porta del sito di prova non valida: ${portText}`);
		process.exit(1);
	}
	if (!PORTS.includes(port)) PORTS.push(port);
}
const origin = port => new URL(`http://127.0.0.1:${port}`);
const SITES = PORTS.map(port => origin(port).origin).join(", ");
const BODY_LIMIT = 200_000;
const TIMEOUT_MS = 10_000;
// Spazi (anche quelli Unicode), caratteri di controllo C0 e C1, `@` e `\`:
// con questi un percorso può diventare un altro host o un'altra richiesta.
// eslint-disable-next-line no-control-regex -- i caratteri di controllo sono proprio quelli da rifiutare
const FORBIDDEN = /[\s\u0000-\u001f\u007f-\u009f@\\]/u;

// Con un sito solo la porta non serve; con più siti va scelta fra quelle.
const MANY = PORTS.length > 1;
const TOOL = {
	name: "pagina",
	description:
		(MANY
			? `Legge una pagina di uno dei siti locali (${SITES}), scelto con porta,`
			: `Legge una pagina del sito di prova (${SITES})`) +
		" con una richiesta GET e restituisce lo stato HTTP e il corpo, al più " +
		BODY_LIMIT +
		" caratteri. I redirect non si seguono: tornano lo stato e la destinazione.",
	inputSchema: {
		type: "object",
		properties: {
			percorso: {
				type: "string",
				description:
					"Percorso della pagina, con la barra iniziale: per esempio /prezzi/ o /?p=12"
			},
			...(MANY
				? {
						porta: {
							type: "integer",
							enum: PORTS,
							description: `La porta del sito da leggere: ${PORTS.join(", ")}`
						}
					}
				: {})
		},
		required: MANY ? ["percorso", "porta"] : ["percorso"],
		additionalProperties: false
	}
};

const text = (value, isError = false) => ({
	content: [{ type: "text", text: value }],
	...(isError ? { isError: true } : {})
});

/**
 * L'URL da leggere, oppure null se il percorso o la porta potrebbero uscire
 * dai siti ammessi. Con un sito solo la porta si può omettere.
 */
const portOf = porta => (porta === undefined && !MANY ? PORTS[0] : porta);

function pageUrl(percorso, porta) {
	const port = portOf(porta);
	if (!PORTS.includes(port)) return null;
	const ORIGIN = origin(port);
	if (typeof percorso !== "string") return null;
	if (!percorso.startsWith("/") || percorso.startsWith("//")) return null;
	if (FORBIDDEN.test(percorso)) return null;
	let url;
	try {
		url = new URL(percorso, ORIGIN);
	} catch {
		return null;
	}
	// Seconda rete: qualunque cosa il parser abbia capito, deve restare qui.
	if (url.origin !== ORIGIN.origin || url.username || url.password) return null;
	return url;
}

// Il corpo si legge a pezzi e ci si ferma al limite: una pagina enorme non
// riempie la memoria del server.
async function readBody(response) {
	if (!response.body) return { body: "", cut: false };
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let body = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return { body: body + decoder.decode(), cut: false };
		body += decoder.decode(value, { stream: true });
		if (body.length > BODY_LIMIT) {
			await reader.cancel().catch(() => {});
			return { body: body.slice(0, BODY_LIMIT), cut: true };
		}
	}
}

async function readPage(percorso, porta) {
	const url = pageUrl(percorso, porta);
	if (!url) {
		return text(
			!PORTS.includes(portOf(porta))
				? `Porta non valida: ${MANY ? `scegli fra ${PORTS.join(", ")}` : `il sito è sulla ${PORTS[0]}`}.`
				: "Percorso non valido: deve iniziare con una sola / e non contenere @, \\, spazi o caratteri di controllo.",
			true
		);
	}
	try {
		const response = await fetch(url, {
			method: "GET",
			redirect: "manual",
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		const head = [`HTTP ${response.status} ${response.statusText}`.trim()];
		const type = response.headers.get("content-type");
		if (type) head.push(`Content-Type: ${type}`);
		const location = response.headers.get("location");
		if (location) head.push(`Location: ${location} (redirect non seguito)`);
		const { body, cut } = await readBody(response);
		const tail = cut ? `\n\n[Corpo tagliato a ${BODY_LIMIT} caratteri]` : "";
		return text(`${head.join("\n")}\n\n${body}${tail}`);
	} catch (error) {
		const reason =
			error?.name === "TimeoutError"
				? `nessuna risposta entro ${TIMEOUT_MS / 1000} secondi`
				: (error?.cause?.code ?? error?.message ?? String(error));
		return text(
			`Richiesta non riuscita (${MANY ? url.host : ""}${url.pathname}${url.search}): ${reason}`,
			true
		);
	}
}

async function handle(message) {
	const { method, params } = message;
	switch (method) {
		case "initialize":
			return {
				protocolVersion: params?.protocolVersion ?? "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "sito", version: "1.0.0" }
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
			return readPage(params.arguments?.percorso, params.arguments?.porta);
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
	// Le notifiche (senza id) non hanno risposta, neanche di errore.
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

// Righe divise solo da "\n", come fa il trasporto stdio di MCP. Niente
// readline: spezza anche su U+2028 e U+2029, che JSON.stringify lascia in
// chiaro, e una richiesta con quei caratteri resterebbe senza risposta.
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
	pending += chunk;
	const lines = pending.split("\n");
	pending = lines.pop();
	for (const line of lines) onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
});
process.stdin.on("end", () => onLine(pending));
