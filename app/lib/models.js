"use strict";

/**
 * I modelli fra cui scegliere per un agente, passati a `claude --model`. Un
 * agente senza modello usa il predefinito di Claude Code.
 */
const MODELS = [
	{ id: "claude-opus-5-5", label: "Opus 5.5" },
	{ id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
	{ id: "claude-haiku-5-5", label: "Haiku 5.5" },
	{ id: "claude-fable-5-1", label: "Fable 5.1" }
];

/** L'id del modello, "" per il predefinito; null se non è fra quelli ammessi. */
function checkModel(value) {
	if (value === undefined || value === null || value === "") return "";
	if (typeof value !== "string") return null;
	return MODELS.some(model => model.id === value) ? value : null;
}

module.exports = { MODELS, checkModel };
