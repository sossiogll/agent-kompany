"use strict";

// Il menu dell'icona nella barra: titolo e voci, calcolati dal riepilogo.
// Funzione pura: chi la usa (main.js) la traduce in un Menu di Electron.

const VOCI_FISSE = {
	apri: { etichetta: "Apri ai-company", azione: { tipo: "apri" } },
	impostazioni: { etichetta: "Impostazioni dell'app…", azione: { tipo: "impostazioni" } },
	esci: { etichetta: "Esci", azione: { tipo: "esci" } }
};

const copia = (voce) => ({ etichetta: voce.etichetta, azione: { ...voce.azione } });

function menuDa(riepilogo, { accesso } = {}) {
	if (!riepilogo || !accesso) {
		return {
			titolo: "",
			voci: [{ etichetta: "Accedi", azione: { tipo: "apri" } }, copia(VOCI_FISSE.apri), copia(VOCI_FISSE.esci)]
		};
	}
	let alLavoro = 0;
	let perTe = 0;
	const voci = [];
	for (const org of riepilogo.orgs || []) {
		const n = org.alLavoro || 0;
		// Per te: i task da decidere e le uscite da pubblicare.
		const m = (org.daDecidere || []).length + (org.daPubblicare || []).length;
		alLavoro += n;
		perTe += m;
		voci.push({ etichetta: `${org.nome}: ${n} al lavoro, ${m} per te`, azione: { tipo: "apri", orgId: org.id } });
		if (org.ruolo === "amministratore") {
			voci.push({
				etichetta: `${org.pausa ? "Riprendi" : "Ferma"} ${org.nome}`,
				azione: { tipo: "pausa", orgId: org.id, pausa: !org.pausa }
			});
		}
	}
	voci.push(copia(VOCI_FISSE.apri), copia(VOCI_FISSE.impostazioni), copia(VOCI_FISSE.esci));
	return { titolo: alLavoro === 0 && perTe === 0 ? "" : `${alLavoro} al lavoro · ${perTe} per te`, voci };
}

// Senza un server da interrogare (avvio, pagina d'errore, server che non
// risponde): le voci fisse, con il motivo in testa (solo testo) se c'è.
function menuSenzaServer(messaggio) {
	const voci = [copia(VOCI_FISSE.apri), copia(VOCI_FISSE.impostazioni), copia(VOCI_FISSE.esci)];
	if (messaggio) voci.unshift({ etichetta: messaggio, azione: null });
	return { titolo: "", voci };
}

module.exports = { menuDa, menuSenzaServer };
