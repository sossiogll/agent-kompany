import type { Action, Cap, Draft, Goal } from "./document";

export const CLASSES: [Action["class"], string][] = [
	["free", "Libero"],
	["approval", "Con approvazione"],
	["forbidden", "Vietato"]
];

export const PERIODS: [Cap["per"], string][] = [
	["hour", "all'ora"],
	["day", "al giorno"],
	["week", "alla settimana"],
	["month", "al mese"]
];

export const UNKNOWN_COSTS: [NonNullable<Draft["budget"]["unknown_cost"]>, string][] = [
	["stop", "Il giro si ferma"],
	["approval", "Chiede l'approvazione"]
];

export const GOAL_STATES: [Goal["state"], string][] = [
	["active", "Attivo"],
	["paused", "In pausa"],
	["reached", "Raggiunto"]
];

export const DAYS: [Extract<Goal["cadence"], { every: "week" }>["day"], string][] = [
	["mon", "lunedì"],
	["tue", "martedì"],
	["wed", "mercoledì"],
	["thu", "giovedì"],
	["fri", "venerdì"],
	["sat", "sabato"],
	["sun", "domenica"]
];

/** The text of a value in one of the lists above, or the value itself when the list does not have it yet. */
export const labelOf = (labels: readonly (readonly [string, string])[], value: string) =>
	labels.find(([known]) => known === value)?.[1] ?? value;
