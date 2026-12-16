"use strict";

// I limiti di una nota del cervello: li usano il cervello (lib/cervello), che li
// fa rispettare, e il prompt dei dipendenti (lib/prompts), che li dice. Stanno
// qui perché lib/cervello carica già lib/prompts.
const TITOLO_MAX = 120;
const ARGOMENTO_MAX = 60;
const TESTO_MAX = 4000;

module.exports = { TITOLO_MAX, ARGOMENTO_MAX, TESTO_MAX };
