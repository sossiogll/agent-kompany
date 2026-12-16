"use strict";

const { describeEvent, rememberTools } = require("../../lib/diary");

const WORK = "/ai/qrevely/tasks/2026-11-11-prova/work";
const CTX = { work: WORK, readDirs: ["/repo/website", "/repo/website/wp-content"] };

const tool = (name, input, extra = {}) => ({
	type: "assistant",
	message: { content: [{ type: "tool_use", id: "toolu_1", name, input }] },
	...extra
});

const failure = content => ({
	type: "user",
	message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: true, content }] }
});

const one = (event, ctx = CTX) => describeEvent(event, ctx);
const step = text => [{ kind: "tool", text }];

test("Bash: la descrizione, mai il comando", () => {
	const voci = one(
		tool("Bash", {
			command: "curl -H 'Authorization: segreto'",
			description: "Legge la sitemap"
		})
	);
	expect(voci).toStrictEqual(step("Legge la sitemap"));
	expect(JSON.stringify(voci)).not.toMatch(/segreto/);
});

test("Bash senza descrizione: «Esegue un comando»", () => {
	const voci = one(tool("Bash", { command: "echo segreto" }));
	expect(voci).toStrictEqual(step("Esegue un comando"));
	expect(JSON.stringify(voci)).not.toMatch(/segreto/);
});

test("WebFetch: l'indirizzo, senza la query", () => {
	expect(
		one(tool("WebFetch", { url: "https://qrevely.com/sitemap.xml", prompt: "x" }))
	).toStrictEqual(step("Visita https://qrevely.com/sitemap.xml"));
	const voci = one(tool("WebFetch", { url: "https://api.x.com/v1?key=segreto#a" }));
	expect(voci).toStrictEqual(step("Visita https://api.x.com/v1"));
});

test("WebSearch: la ricerca fra virgolette", () => {
	expect(one(tool("WebSearch", { query: "qrevely recensioni" }))).toStrictEqual(
		step("Cerca «qrevely recensioni»")
	);
});

test("Read, Write, Edit sotto work: percorso con appunti/", () => {
	expect(one(tool("Read", { file_path: `${WORK}/note/a.md` }))).toStrictEqual(
		step("Legge appunti/note/a.md")
	);
	expect(one(tool("Write", { file_path: `${WORK}/proposal.json` }))).toStrictEqual(
		step("Scrive appunti/proposal.json")
	);
	expect(one(tool("Edit", { file_path: `${WORK}/b.md` }))).toStrictEqual(
		step("Modifica appunti/b.md")
	);
});

test("Read sotto una cartella letta: relativo alla più vicina", () => {
	expect(one(tool("Read", { file_path: "/repo/website/pages/a.html" }))).toStrictEqual(
		step("Legge pages/a.html")
	);
	expect(one(tool("Read", { file_path: "/repo/website/wp-content/themes/x.php" }))).toStrictEqual(
		step("Legge themes/x.php")
	);
});

test("Read fuori dalle cartelle note: solo il nome del file", () => {
	expect(one(tool("Read", { file_path: "/etc/hosts" }))).toStrictEqual(step("Legge hosts"));
	expect(one(tool("Read", { file_path: "/repo/websitex/a.txt" }))).toStrictEqual(
		step("Legge a.txt")
	);
	expect(one(tool("Read", { file_path: `${WORK}/../deliverables/01-a.md` }))).toStrictEqual(
		step("Legge 01-a.md")
	);
});

test("Agent, Skill e gli altri tool", () => {
	expect(one(tool("Agent", { description: "Controlla i link", prompt: "x" }))).toStrictEqual(
		step("Avvia un sottoagente: Controlla i link")
	);
	expect(one(tool("Skill", { skill: "seo-audit" }))).toStrictEqual(
		step("Usa la skill seo-audit")
	);
	expect(one(tool("TodoWrite", { todos: [] }))).toStrictEqual(step("Usa TodoWrite"));
});

test("un messaggio con più tool dà più voci; un sottoagente vale come gli altri", () => {
	const event = {
		type: "assistant",
		parent_tool_use_id: "toolu_0",
		message: {
			content: [
				{ type: "text", text: "Ora leggo" },
				{ type: "tool_use", id: "a", name: "Skill", input: { skill: "seo-geo" } },
				{ type: "tool_use", id: "b", name: "WebSearch", input: { query: "x" } }
			]
		}
	};
	expect(one(event)).toStrictEqual([
		{ kind: "tool", text: "Usa la skill seo-geo" },
		{ kind: "tool", text: "Cerca «x»" }
	]);
});

// L'uscita di un comando può contenere un segreto: del tool fallito resta solo
// il nome.
test("errore di un tool: il nome del tool, mai il contenuto", () => {
	const tools = new Map();
	rememberTools(tool("Bash", { command: "x" }), tools);
	const voci = one(failure("Exit code 1\nAuthorization: segreto"), { ...CTX, tools });
	expect(voci).toStrictEqual([{ kind: "error", text: "Errore in Bash" }]);
	expect(JSON.stringify(voci)).not.toMatch(/segreto/);
	expect(one(failure([{ type: "text", text: "segreto" }]), { ...CTX, tools })).toStrictEqual([
		{ kind: "error", text: "Errore in Bash" }
	]);
});

test("errore di un tool sconosciuto: «Errore di uno strumento»", () => {
	const voci = one(failure("rotto: segreto"));
	expect(voci).toStrictEqual([{ kind: "error", text: "Errore di uno strumento" }]);
});

test("permesso negato: il nome del tool, non il messaggio", () => {
	expect(
		one(failure("Permission to use Bash with command cat segreto has been denied."))
	).toStrictEqual([{ kind: "denied", text: "Permesso negato: Bash" }]);
	const tools = new Map();
	rememberTools(tool("WebFetch", { url: "https://x.it" }), tools);
	expect(one(failure("Access denied"), { ...CTX, tools })).toStrictEqual([
		{ kind: "denied", text: "Permesso negato: WebFetch" }
	]);
});

test("un risultato di tool riuscito non entra nel diario", () => {
	const ok = failure("tutto bene");
	ok.message.content[0].is_error = false;
	expect(one(ok)).toStrictEqual([]);
});

test("result: fine del giro con l'esito e il costo", () => {
	expect(
		one({ type: "result", subtype: "success", is_error: false, total_cost_usd: 1.5372 })
	).toStrictEqual([{ kind: "end", text: "Giro finito · 1,54 $" }]);
	expect(
		one({
			type: "result",
			subtype: "error_during_execution",
			is_error: true,
			total_cost_usd: 0.2
		})
	).toStrictEqual([{ kind: "end", text: "Giro finito con errore · 0,20 $" }]);
	expect(
		one({ type: "result", subtype: "success", is_error: false, total_cost_usd: 1234.5 })
	).toStrictEqual([{ kind: "end", text: "Giro finito · 1234,50 $" }]);
});

test("result senza costo: solo l'esito", () => {
	expect(one({ type: "result", subtype: "success", is_error: false })).toStrictEqual([
		{ kind: "end", text: "Giro finito" }
	]);
	expect(
		one({ type: "result", subtype: "error_during_execution", is_error: true })
	).toStrictEqual([{ kind: "end", text: "Giro finito con errore" }]);
});

// Il sottoagente si riconosce dal tool_use_id del suo risultato: la voce porta
// la descrizione data all'avvio, mai quello che il sottoagente ha restituito.
const agentStart = {
	type: "assistant",
	message: {
		content: [
			{
				type: "tool_use",
				id: "toolu_9",
				name: "Agent",
				input: { description: "Controlla i link", prompt: "segreto nel prompt" }
			}
		]
	}
};

const agentEnd = (isError, content) => ({
	type: "user",
	message: {
		content: [{ type: "tool_result", tool_use_id: "toolu_9", is_error: isError, content }]
	}
});

test("fine di un sottoagente: la sua descrizione, mai il risultato", () => {
	const tools = new Map();
	rememberTools(agentStart, tools);
	const ctx = { ...CTX, tools };
	const voci = one(agentEnd(false, [{ type: "text", text: "Trovato: segreto" }]), ctx);
	expect(voci).toStrictEqual([{ kind: "tool", text: "Sottoagente finito: Controlla i link" }]);
	expect(JSON.stringify(voci)).not.toMatch(/segreto/);
	expect(one(agentEnd(undefined, "segreto"), ctx)).toStrictEqual([
		{ kind: "tool", text: "Sottoagente finito: Controlla i link" }
	]);
});

test("sottoagente finito con errore: la descrizione, mai il messaggio", () => {
	const tools = new Map();
	rememberTools(agentStart, tools);
	const voci = one(agentEnd(true, "Exit: segreto"), { ...CTX, tools });
	expect(voci).toStrictEqual([
		{ kind: "error", text: "Sottoagente finito con errore: Controlla i link" }
	]);
	expect(JSON.stringify(voci)).not.toMatch(/segreto/);
});

test("risultato riuscito di un altro tool o di un id sconosciuto: nessuna voce", () => {
	const tools = new Map();
	rememberTools(tool("Bash", { description: "x" }), tools);
	const ok = failure("tutto bene");
	ok.message.content[0].is_error = false;
	expect(one(ok, { ...CTX, tools })).toStrictEqual([]);
	expect(one(agentEnd(false, "x"), { ...CTX, tools })).toStrictEqual([]);
});

test("eventi sconosciuti: nessuna voce", () => {
	expect(one({ type: "system", subtype: "init" })).toStrictEqual([]);
	expect(
		one({ type: "assistant", message: { content: [{ type: "text", text: "x" }] } })
	).toStrictEqual([]);
	expect(one(null)).toStrictEqual([]);
	expect(one("x")).toStrictEqual([]);
	expect(one({ type: "assistant" })).toStrictEqual([]);
});

test("testi lunghi tagliati a 200 battute", () => {
	const [voce] = one(tool("Bash", { description: "è".repeat(300) }));
	expect(Array.from(voce.text).length).toBeLessThanOrEqual(200);
	expect(voce.text.startsWith("èèè")).toBe(true);
});
