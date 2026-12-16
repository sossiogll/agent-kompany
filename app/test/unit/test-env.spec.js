"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { useTempData } = require("../helpers/seed");

// La cartella ai-company vera, con il database che è l'unica copia dei dati.
const REAL_ROOT = path.resolve(__dirname, "..", "..", "..");
const TMP = fs.realpathSync(os.tmpdir());

const underTmp = file => fs.realpathSync(path.dirname(file)).startsWith(TMP + path.sep);

// Questo file non chiama useTempData: è il caso del test che se ne dimentica.
test("senza useTempData i test non aprono mai i dati veri", () => {
	const { AI_ROOT, LEGACY_DB, DATA_DIR } = require("../../lib/paths");
	assert.notEqual(AI_ROOT, REAL_ROOT);
	assert.ok(!LEGACY_DB.startsWith(REAL_ROOT + path.sep), LEGACY_DB);
	assert.ok(underTmp(LEGACY_DB), LEGACY_DB);
	assert.ok(fs.realpathSync(AI_ROOT).startsWith(TMP + path.sep), AI_ROOT);
	// La cartella dati vera, in ~/Library/Application Support, resta fuori.
	assert.ok(!DATA_DIR.startsWith(os.homedir() + path.sep), DATA_DIR);
	assert.ok(underTmp(DATA_DIR), DATA_DIR);
});

test("useTempData sposta ancora i dati e restore torna a quelli del file", () => {
	const before = { data: process.env.AI_COMPANY_DATA, db: process.env.AI_COMPANY_DB };
	const temp = useTempData("ai-company-test-env-");
	assert.equal(process.env.AI_COMPANY_DATA, temp.dir);
	assert.notEqual(temp.dir, before.data);
	// Il database di prima punta a un file che non c'è: nessun passaggio da fare.
	assert.notEqual(process.env.AI_COMPANY_DB, before.db);
	assert.ok(!fs.existsSync(process.env.AI_COMPANY_DB));
	temp.restore();
	assert.equal(process.env.AI_COMPANY_DATA, before.data);
	assert.equal(process.env.AI_COMPANY_DB, before.db);
});
