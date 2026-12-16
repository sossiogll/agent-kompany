"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { unoAllaVolta } = require("../lib/collegamento");

// Un lavoro finto che finisce quando lo si sblocca.
function lavoroFinto() {
	const chiamate = [];
	const lavoro = () =>
		new Promise(resolve => {
			chiamate.push(resolve);
		});
	return { lavoro, chiamate };
}

const pausa = () => new Promise(resolve => setImmediate(resolve));

test("unoAllaVolta: due richieste insieme fanno un solo collegamento", async () => {
	const { lavoro, chiamate } = lavoroFinto();
	const collega = unoAllaVolta(lavoro);
	const a = collega();
	const b = collega();
	assert.equal(a, b);
	assert.equal(chiamate.length, 1);
	chiamate[0]("fatto");
	assert.equal(await a, "fatto");
	// Finito, la volta dopo ne parte uno nuovo.
	collega();
	assert.equal(chiamate.length, 2);
});

test("unoAllaVolta: impostazioni nuove durante un collegamento, a fine collegamento si ricollega", async () => {
	const { lavoro, chiamate } = lavoroFinto();
	const collega = unoAllaVolta(lavoro);
	const primo = collega();
	let finito = false;
	const conNuove = collega({ diNuovo: true }).then(valore => {
		finito = true;
		return valore;
	});
	// Due salvataggi di fila: un solo collegamento in più.
	const ancora = collega({ diNuovo: true });
	assert.equal(chiamate.length, 1);
	chiamate[0]("primo");
	assert.equal(await primo, "primo");
	await pausa();
	assert.equal(chiamate.length, 2, "il secondo collegamento parte dopo il primo");
	assert.equal(finito, false, "chi ha chiesto di nuovo aspetta il secondo");
	chiamate[1]("secondo");
	assert.equal(await conNuove, "secondo");
	assert.equal(await ancora, "secondo");
	assert.equal(chiamate.length, 2);
});

test("unoAllaVolta: senza collegamenti in corso diNuovo collega subito, una volta", async () => {
	const { lavoro, chiamate } = lavoroFinto();
	const collega = unoAllaVolta(lavoro);
	const p = collega({ diNuovo: true });
	assert.equal(chiamate.length, 1);
	chiamate[0]("uno");
	assert.equal(await p, "uno");
	await pausa();
	assert.equal(chiamate.length, 1);
});

test("unoAllaVolta: anche se il primo fallisce, si ricollega con le impostazioni nuove", async () => {
	let volte = 0;
	const collega = unoAllaVolta(async () => {
		volte += 1;
		if (volte === 1) throw new Error("rotto");
		return "ok";
	});
	const primo = collega();
	const dopo = collega({ diNuovo: true });
	await assert.rejects(primo, /rotto/);
	assert.equal(await dopo, "ok");
	assert.equal(volte, 2);
});
