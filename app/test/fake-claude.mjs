#!/usr/bin/env node
// Finto `claude` per i test: si comporta come un'esecuzione riuscita o fallita
// senza consumare nulla. FAKE_CLAUDE sceglie il caso; senza variabile vale "ok".
// FAKE_DELAY_MS: quanto lavora fra il primo passo e il risultato (0 di base).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1] ?? "";
const mode = process.env.FAKE_CLAUDE ?? "ok";

const result = fields =>
	console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, ...fields }));

if (mode === "fail") {
	console.error("errore finto");
	process.exit(1);
}
if (mode === "error-result") {
	result({ subtype: "error_during_execution", is_error: true });
	process.exit(0);
}

fs.writeFileSync(
	"fake-call.json",
	JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env) })
);

// Un passo come quelli veri: il comando ha un segreto, il diario non deve mostrarlo.
console.log(
	JSON.stringify({
		type: "assistant",
		message: {
			content: [
				{
					type: "tool_use",
					id: "toolu_fake",
					name: "Bash",
					input: {
						command: "curl -H 'Authorization: segreto'",
						description: "Legge la sitemap"
					}
				}
			]
		}
	})
);
await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_DELAY_MS ?? 0)));

// Lo sviluppatore: i prompt dei suoi giri nominano ../repo (e il pacchetto, solo
// nella consegna). Gli altri prompt non li toccano.
const STYLE = path.join("..", "repo", "website", "wp-content", "themes", "qrevely", "style.css");

if (prompt.includes("ramo.bundle")) {
	// Consegna: un commit su style.css, il pacchetto dal comando del prompt, il
	// riassunto dove il prompt lo vuole. git prende identità e config dal runner.
	const bundle = prompt.match(/git bundle create "([^"]+)" ([0-9a-f]{40,64})\.\.HEAD/);
	const riassunto = prompt.match(/Scrivi in (.+?), in markdown/);
	const git = (...gitArgs) => execFileSync("git", gitArgs, { cwd: path.join("..", "repo") });
	try {
		git("switch", "-c", "lavoro-finto");
	} catch {
		git("switch", "lavoro-finto");
	}
	fs.appendFileSync(STYLE, `/* ritocco finto ${Date.now()} */\n`);
	git("commit", "-a", "-m", "Ritocca lo stile del tema");
	execFileSync("git", ["bundle", "create", bundle[1], `${bundle[2]}..HEAD`], {
		cwd: path.join("..", "repo")
	});
	fs.writeFileSync(
		riassunto[1],
		"## Cosa ho fatto\n\nHo ritoccato `style.css`.\n\n## Come l'ho verificato\n\nCon la pagina `/prezzi/`.\n"
	);
} else if (prompt.includes("../repo") && prompt.includes("proposal.json")) {
	// Il piano: solo `summary`, in markdown.
	fs.writeFileSync(
		"proposal.json",
		JSON.stringify({ summary: "## Cosa cambio\n\nRitocco `style.css` del tema." })
	);
} else if (prompt.includes("## Cosa fare")) {
	const body =
		"## Cosa fare\n\nx\n\n## Dove\n\nx\n\n## Perché\n\nx\n\n## Come verificarlo\n\nx\n";
	for (const name of new Set(prompt.match(/[a-z0-9-]+\.md/g) ?? [])) {
		fs.writeFileSync(path.join("..", "deliverables", name), body);
	}
} else {
	fs.writeFileSync(
		"proposal.json",
		JSON.stringify({
			summary: process.env.FAKE_SUMMARY ?? "4 motivi bloccano l'indicizzazione.",
			documents: [
				{ file: "01-indicizzazione.md", title: "Indicizzazione" },
				{ file: "02-contenuti.md", title: "Contenuti" }
			]
		})
	);
}
result({ total_cost_usd: 0.25 });
