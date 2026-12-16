"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseDocument, serializeDocument } = require("../../lib/document");
const {
	listOrgs,
	loadOrg,
	listAgents,
	getTask,
	listDelivered,
	taskDir
} = require("../../lib/store");

let root;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-company-store-"));
	fs.mkdirSync(path.join(root, "qrevely", "agents"), { recursive: true });
	fs.mkdirSync(path.join(root, "qrevely", "tasks"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "qrevely", "org.json"),
		JSON.stringify({
			name: "QRevely",
			read: ["website"],
			domains: ["qrevely.com"],
			credentials: [],
			plugin: "claude-seo"
		})
	);
	fs.writeFileSync(
		path.join(root, "qrevely", "agents", "sofia.md"),
		"---\nnome: Sofia\nruolo: SEO e GEO\nskill: [seo-audit, seo-geo]\n---\n\nSei Sofia.\n"
	);
	fs.mkdirSync(path.join(root, "app"));
});

test("document: andata e ritorno", () => {
	const doc = {
		meta: { titolo: "A: b", skill: ["x", "y"] },
		sections: { Richiesta: "riga 1\nriga 2" }
	};
	expect(parseDocument(serializeDocument(doc))).toStrictEqual(doc);
});

test("listOrgs vede solo le cartelle con org.json", () => {
	expect(listOrgs(root)).toStrictEqual([{ id: "qrevely", name: "QRevely" }]);
});

test("loadOrg legge la configurazione", () => {
	const org = loadOrg(root, "qrevely");
	assert.equal(org.id, "qrevely");
	expect(org.read).toStrictEqual(["website"]);
	assert.equal(org.plugin, "claude-seo");
});

test("listAgents legge nome, skill e istruzioni dal file md", () => {
	const [agente] = listAgents(root, "qrevely");
	assert.equal(agente.nome, "Sofia");
	expect(agente.skill).toStrictEqual(["seo-audit", "seo-geo"]);
	assert.equal(agente.body.trim(), "Sei Sofia.");
});

test("getTask rifiuta id con ../", () => {
	assert.throws(() => getTask(root, "qrevely", "../../etc"));
});

test("getTask legge un task.md vecchio, documenti compresi", () => {
	const dir = taskDir(root, "qrevely", "2026-11-09-controllo");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "task.md"),
		serializeDocument({
			meta: { titolo: "Controllo", agente: "Sofia", fase: "da-confermare" },
			sections: {
				Richiesta: "@Sofia Controllo",
				"Documenti proposti":
					"- [x] 01-a.md — Primo\n- [ ] 02-b.md — Secondo — con trattino"
			}
		})
	);
	const t = getTask(root, "qrevely", "2026-11-09-controllo");
	assert.equal(t.fase, "da-confermare");
	expect(t.documenti).toStrictEqual([
		{ file: "01-a.md", titolo: "Primo", scelto: true },
		{ file: "02-b.md", titolo: "Secondo — con trattino", scelto: false }
	]);
});

test("listDelivered elenca i md presenti in deliverables", () => {
	const dir = path.join(root, "task");
	fs.mkdirSync(path.join(dir, "deliverables"), { recursive: true });
	fs.writeFileSync(path.join(dir, "deliverables", "02-b.md"), "x");
	fs.writeFileSync(path.join(dir, "deliverables", "01-a.md"), "x");
	fs.writeFileSync(path.join(dir, "deliverables", "note.txt"), "x");
	expect(listDelivered(dir)).toStrictEqual(["01-a.md", "02-b.md"]);
});

test("listDelivered non segue un link al posto di deliverables", () => {
	const dir = path.join(root, "task");
	fs.mkdirSync(dir);
	const outside = path.join(root, "fuori");
	fs.mkdirSync(outside);
	fs.writeFileSync(path.join(outside, "x.md"), "x");
	fs.symlinkSync(outside, path.join(dir, "deliverables"));
	expect(listDelivered(dir)).toStrictEqual([]);
});
