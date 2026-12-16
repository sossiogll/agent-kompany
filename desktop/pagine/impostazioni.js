"use strict";

// La finestra «Impostazioni dell'app». Parla con il processo principale solo
// attraverso window.impostazioni (preload-impostazioni.js). Solo testo: niente HTML.
(() => {
	const api = window.impostazioni;
	const $ = id => document.getElementById(id);
	const modulo = $("modulo");
	let repository = "";

	function scriviErrori(errori = {}) {
		for (const campo of ["indirizzo", "claude", "codex"]) {
			$(`errore-${campo}`).textContent = errori[campo] || "";
			$(campo).setAttribute("aria-invalid", errori[campo] ? "true" : "false");
		}
		const altri = Object.entries(errori)
			.filter(([campo]) => !["indirizzo", "claude", "codex"].includes(campo))
			.map(([, messaggio]) => messaggio);
		$("stato").textContent = altri.join(" ");
	}

	function mostraRepository(valore) {
		repository = valore || "";
		$("repository").textContent = repository;
		$("togli").hidden = repository === "";
	}

	function mostra({ valori, claudeTrovato, codexTrovato, testoNode, suggerimento }) {
		for (const scelta of modulo.elements.modo) scelta.checked = scelta.value === valori.modo;
		$("indirizzo").value = valori.indirizzo;
		$("claude").value = valori.claude;
		$("codex").value = valori.codex;
		$("avvioAlLogin").checked = valori.avvioAlLogin;
		mostraRepository(valori.repository);
		$("claude-trovato").textContent = claudeTrovato
			? `Trovato: ${claudeTrovato}`
			: "Non lo trovo: indica dove si trova";
		$("codex-trovato").textContent = codexTrovato
			? `Trovato: ${codexTrovato}`
			: "Non lo trovo: indica dove si trova, se usi i dipendenti GPT";
		$("node-trovato").textContent = testoNode || "";
		$("suggerimento").textContent = suggerimento || "";
		$("suggerimento").hidden = !suggerimento;
	}

	function letti() {
		return {
			modo: modulo.elements.modo.value || "locale",
			indirizzo: $("indirizzo").value,
			repository,
			claude: $("claude").value,
			codex: $("codex").value,
			avvioAlLogin: $("avvioAlLogin").checked
		};
	}

	$("scegli").addEventListener("click", async () => {
		const cartella = await api.scegliCartella();
		if (cartella) mostraRepository(cartella);
	});
	$("togli").addEventListener("click", () => mostraRepository(""));

	modulo.addEventListener("submit", async evento => {
		evento.preventDefault();
		$("salva").disabled = true;
		scriviErrori();
		$("stato").textContent = "Salvo…";
		try {
			const esito = await api.salva(letti());
			if (!esito.ok) {
				scriviErrori(esito.errori);
				if ($("stato").textContent === "Salvo…") $("stato").textContent = "";
				return;
			}
			mostra(esito);
			if (!esito.riavvio) {
				$("stato").textContent = "Salvate.";
				return;
			}
			$("stato").textContent = "Salvate. Mi ricollego…";
			const { riavviato } = await api.riavvia();
			$("stato").textContent = riavviato ? "Salvate. Collegamento riavviato." : "Salvate. Valgono dal prossimo riavvio.";
		} catch (errore) {
			$("stato").textContent = `Non riesco a salvare: ${errore.message}`;
		} finally {
			$("salva").disabled = false;
		}
	});

	api.leggi().then(mostra, errore => {
		$("stato").textContent = `Non riesco a leggere le impostazioni: ${errore.message}`;
	});
})();
