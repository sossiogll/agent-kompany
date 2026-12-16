"use strict";

// Il messaggio e il log arrivano nella query (lib/finestra.js, già senza
// segreti). Solo testo: niente HTML dal log.
(() => {
	const query = new URLSearchParams(location.search);
	const messaggio = query.get("messaggio");
	const log = query.get("log");
	if (messaggio) document.getElementById("messaggio").textContent = messaggio;
	if (log) {
		document.getElementById("log").textContent = log;
		document.getElementById("sezione-log").hidden = false;
	}
})();
