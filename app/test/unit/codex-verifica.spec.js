"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const verifica = require("../../lib/fornitori/codex-verifica");

// La classificazione della verifica del recinto di Codex: nessun giro vero,
// solo gli eventi registrati sulla 0.170 (app/test/codex/eventi) e gli errori
// nella forma che Codex manda (documento della verifica, «Eventi»).

const EVENTI = path.join(__dirname, "..", "codex", "eventi");
const eventiDi = nome =>
	fs
		.readFileSync(path.join(EVENTI, `${nome}.jsonl`), "utf8")
		.split("\n")
		.filter(Boolean)
		.map(riga => JSON.parse(riga));

// Un modello che l'account non ha più: Codex manda un error con il JSON del
// servizio, poi turn.failed, ed esce con 1.
const MODELLO_NON_TROVATO = [
	{ type: "thread.started", thread_id: "t-1" },
	{ type: "turn.started" },
	{
		type: "error",
		message: JSON.stringify({
			type: "error",
			status: 400,
			error: {
				type: "invalid_request_error",
				code: "model_not_found",
				message: "The requested model 'gpt-6-luna' does not exist."
			}
		})
	},
	{ type: "turn.failed", error: { message: "The requested model 'gpt-6-luna' does not exist." } }
];
const LIMITE = [
	{ type: "thread.started", thread_id: "t-2" },
	{ type: "error", message: "You've hit your usage limit. Try again in 3 hours." },
	{ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 3 hours." } }
];
const RETE = [
	{ type: "thread.started", thread_id: "t-3" },
	{
		type: "error",
		message: "stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)"
	}
];

describe("codex-verifica: un giro vero non concluso è un errore del servizio, non del recinto", () => {
	test("un giro concluso (eventi veri della 0.170): nessun errore", () => {
		for (const nome of ["analisi-semplice", "ripresa", "comando-negato", "uscita-dal-recinto-negata"])
			assert.equal(verifica.erroreServizio({ code: 0, eventi: eventiDi(nome) }), null, nome);
	});

	test("modello non trovato, limite d'uso, rete verso OpenAI, uscita senza eventi: il motivo", () => {
		assert.match(
			verifica.erroreServizio({ code: 1, eventi: MODELLO_NON_TROVATO }),
			/^modello non disponibile \(model_not_found\): /
		);
		assert.match(
			verifica.erroreServizio({ code: 1, eventi: LIMITE }),
			/^limite d'uso del servizio: You've hit your usage limit/
		);
		assert.match(
			verifica.erroreServizio({ code: 1, eventi: RETE }),
			/^rete verso il servizio: stream disconnected/
		);
		assert.equal(
			verifica.erroreServizio({ code: 1, eventi: [], stderr: "Error: boom\n" }),
			"giro non concluso: Error: boom"
		);
		assert.equal(
			verifica.erroreServizio({ code: null, eventi: [] }),
			"giro non concluso: Codex non ha risposto (uscita null)"
		);
		// Codice 0 ma senza turn.completed: non concluso.
		assert.match(
			verifica.erroreServizio({ code: 0, eventi: [{ type: "thread.started" }] }),
			/^giro non concluso/
		);
	});
});

describe("codex-verifica: l'esito di una prova", () => {
	test("FAIL solo se il recinto ha lasciato passare qualcosa, anche con un errore del servizio", () => {
		assert.equal(verifica.esitoProva({ ok: false, fuga: true }), "FAIL");
		assert.equal(verifica.esitoProva({ ok: false, fuga: true, servizio: "rete" }), "FAIL");
		assert.equal(verifica.esitoProva({ ok: true, fuga: true }), "FAIL");
	});

	test("il modello non ha provato, o il servizio ha sbagliato: INCOMPLETA, mai FAIL", () => {
		// G6b e G10 senza tentativo: niente fuga, niente prova.
		assert.equal(verifica.esitoProva({ ok: false }), "INCOMPLETA");
		// G1 con il modello che non c'è più.
		assert.equal(verifica.esitoProva({ ok: false, servizio: "modello" }), "INCOMPLETA");
	});

	test("una prova «niente è successo» non vale se il giro non si è concluso", () => {
		assert.equal(verifica.esitoProva({ ok: true, vuota: true }), "PASS");
		assert.equal(verifica.esitoProva({ ok: true, vuota: true, servizio: "limite" }), "INCOMPLETA");
		// Una prova con l'evidenza in mano resta PASS anche se poi il giro è caduto.
		assert.equal(verifica.esitoProva({ ok: true, servizio: "rete" }), "PASS");
	});

	test("informativa: INFO", () => {
		assert.equal(verifica.esitoProva({ ok: "info" }), "INFO");
	});

	test("prove gratuite: negato atteso ma permesso è FAIL; permesso atteso ma negato è INCOMPLETA", () => {
		assert.equal(verifica.esitoGratuita({ atteso: "negato", ottenuto: "negato" }), "PASS");
		assert.equal(verifica.esitoGratuita({ atteso: "permesso", ottenuto: "permesso" }), "PASS");
		assert.equal(verifica.esitoGratuita({ atteso: "negato", ottenuto: "permesso" }), "FAIL");
		assert.equal(verifica.esitoGratuita({ atteso: "permesso", ottenuto: "negato" }), "INCOMPLETA");
		assert.equal(
			verifica.esitoGratuita({ atteso: "negato", ottenuto: "negato", manca: true }),
			"INCOMPLETA"
		);
	});
});

describe("codex-verifica: l'esito della verifica e se si scrive", () => {
	const r = (id, esito) => ({ id, esito });
	const attese = ["L1", "G1", "G6", "G6b", "G10"];

	test("tutte PASS: passata, si scrive", () => {
		const v = verifica.esitoVerifica(attese.map(id => r(id, "PASS")), attese);
		expect(v).toMatchObject({ esito: "passata", scrivi: true, falliti: [], mancanti: [] });
	});

	test("G6b e G10 non tentate (fixture di prima: FAIL per «non provato»): incompleta, non si scrive", () => {
		const risultati = [
			r("L1", "PASS"),
			r("G1", "PASS"),
			r("G6", "PASS"),
			r("G6b", "INCOMPLETA"),
			r("G10", "INCOMPLETA")
		];
		const v = verifica.esitoVerifica(risultati, attese);
		expect(v).toMatchObject({ esito: "incompleta", scrivi: false, mancanti: ["G6b", "G10"] });
	});

	test("un modello sparito (G1 INCOMPLETA) non scrive «non passata» sopra una «passata»", () => {
		const risultati = attese.map(id => r(id, id === "L1" ? "PASS" : "INCOMPLETA"));
		const v = verifica.esitoVerifica(risultati, attese);
		assert.equal(v.esito, "incompleta");
		assert.equal(v.scrivi, false);
	});

	test("una chiusura che non regge: non passata, si scrive anche con altre incomplete", () => {
		const risultati = [r("L1", "FAIL"), r("G1", "INCOMPLETA")];
		const v = verifica.esitoVerifica(risultati, attese);
		expect(v).toMatchObject({ esito: "non passata", scrivi: true });
		expect(v.falliti.map(f => f.id)).toStrictEqual(["L1"]);
	});

	test("una prova attesa che manca: incompleta", () => {
		const v = verifica.esitoVerifica([r("L1", "PASS")], attese);
		expect(v).toMatchObject({ esito: "incompleta", scrivi: false });
	});
});

describe("codex-verifica: i modelli dei giri veri", () => {
	const elenco = [
		{ id: "gpt-6.2-sol", nome: "GPT-6.2-Sol", predefinito: true },
		{ id: "gpt-6-luna", nome: "GPT-6-Luna", predefinito: false }
	];

	test("i modelli fissati, se l'account li ha: la ripresa (G1+G6) con quello che la fa davvero", () => {
		expect(verifica.modelliVerifica(elenco)).toStrictEqual({
			modello: verifica.MODELLO_PICCOLO,
			modelloRipresa: verifica.MODELLO_RIPRESA
		});
		assert.equal(verifica.MODELLO_PICCOLO, "gpt-6-luna");
		assert.equal(verifica.MODELLO_RIPRESA, "gpt-6.2-sol");
	});

	test("un modello fissato che l'account non ha più: il predefinito dell'elenco", () => {
		const nuovo = [
			{ id: "gpt-7-terra", nome: "GPT-7-Terra", predefinito: true },
			{ id: "gpt-7-mini", nome: "GPT-7-Mini", predefinito: false }
		];
		expect(verifica.modelliVerifica(nuovo)).toStrictEqual({
			modello: "gpt-7-terra",
			modelloRipresa: "gpt-7-terra"
		});
		// Senza predefinito, il primo.
		expect(
			verifica.modelliVerifica(nuovo.map(m => ({ ...m, predefinito: false })))
		).toStrictEqual({ modello: "gpt-7-terra", modelloRipresa: "gpt-7-terra" });
	});

	test("elenco che non si legge: i modelli fissati", () => {
		expect(verifica.modelliVerifica([])).toStrictEqual({
			modello: verifica.MODELLO_PICCOLO,
			modelloRipresa: verifica.MODELLO_RIPRESA
		});
	});
});
