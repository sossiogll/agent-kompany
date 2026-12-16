"use strict";

// Un file md con frontmatter su una riga per chiave e sezioni "## Titolo".
// Una riga di testo che inizia con "## " viene protetta con una barra, così
// quello che scrive l'agente non può creare sezioni finte.

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

function parseValue(raw) {
	const value = raw.trim();
	if (value.startsWith("\\")) return value.slice(1);
	if (value.startsWith("[") && value.endsWith("]")) {
		return value
			.slice(1, -1)
			.split(",")
			.map(s => s.trim())
			.filter(Boolean);
	}
	return value;
}

function serializeValue(value) {
	if (Array.isArray(value)) return `[${value.join(", ")}]`;
	const text = String(value ?? "")
		.replace(/\s*\n\s*/g, " ")
		.trim();
	return /^[[\\]/.test(text) ? `\\${text}` : text;
}

function splitFrontmatter(text) {
	const normalized = text.replace(/\r\n/g, "\n");
	const match = normalized.match(FRONTMATTER);
	if (!match) return { meta: {}, body: normalized };
	const meta = {};
	for (const line of match[1].split("\n")) {
		const colon = line.indexOf(":");
		if (colon > 0) meta[line.slice(0, colon).trim()] = parseValue(line.slice(colon + 1));
	}
	return { meta, body: normalized.slice(match[0].length) };
}

function parseDocument(text) {
	const { meta, body } = splitFrontmatter(text);
	const sections = {};
	let current = null;
	let lines = [];
	const flush = () => {
		if (current !== null) sections[current] = lines.join("\n").trim();
	};
	for (const line of body.split("\n")) {
		if (line.startsWith("## ")) {
			flush();
			current = line.slice(3).trim();
			lines = [];
		} else if (current !== null) {
			lines.push(line.replace(/^\\(\\*## )/, "$1"));
		}
	}
	flush();
	return { meta, sections };
}

function serializeDocument({ meta, sections }) {
	const head = Object.entries(meta).map(([key, value]) =>
		`${key}: ${serializeValue(value)}`.trimEnd()
	);
	const body = Object.entries(sections).map(([title, text]) => {
		const safe = String(text ?? "")
			.split("\n")
			.map(line => line.replace(/^(\\*## )/, "\\$1"))
			.join("\n");
		return `## ${title}\n\n${safe}`.trimEnd();
	});
	return `---\n${head.join("\n")}\n---\n\n${body.join("\n\n")}\n`;
}

module.exports = { parseDocument, serializeDocument, splitFrontmatter };
