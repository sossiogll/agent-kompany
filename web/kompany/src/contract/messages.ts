import { ApiFailure, UNEXPECTED, UNREACHABLE } from "./client";

// What the person reads for the codes of the core. A code that is not here is shown with the core's own words.
const MESSAGES: Record<string, string> = {
	[UNREACHABLE]: "Il server non risponde. Riprova tra poco.",
	[UNEXPECTED]: "Il server ha dato una risposta che non si riesce a leggere.",
	internal_error: "Il server ha avuto un errore interno.",
	request_too_large: "Ciò che hai inviato è troppo grande.",
	host_not_allowed: "Il server non accetta richieste da questo indirizzo.",
	not_authenticated: "La sessione non vale più: accedi di nuovo.",
	not_allowed: "Non hai i permessi per questa azione.",
	invalid_credentials: "Email o password non corretti.",
	login_locked: "Troppi tentativi di accesso falliti.",
	invalid_setup_code: "Questo codice non vale: usa quello stampato all'ultimo avvio del server.",
	owner_exists: "Il proprietario c'è già: accedi con la tua email e la tua password.",
	weak_password: "La password è troppo corta.",
	invalid_password: "La password è troppo lunga.",
	invalid_email: "L'email non è valida.",
	invalid_name: "Il nome non può essere vuoto.",
	version_conflict: "Questa versione è già registrata con un contenuto diverso: cambia il numero di versione.",
	stale_proposal: "Intanto è stata approvata un'altra versione dello statuto: riparti da quella.",
	not_rejected: "Questa versione non è rifiutata: non c'è niente da riprovare.",
	no_statute: "L'organizzazione non ha ancora uno statuto.",
	unknown_organization: "Questa organizzazione non esiste."
};

/** What to tell the person about a failure: never less than its code and the core's own words. */
export function messageOf(failure: unknown): string {
	if (!(failure instanceof ApiFailure)) return `Errore imprevisto: ${String(failure)}`;
	const known = MESSAGES[failure.code] ?? `${failure.message} (${failure.code})`;
	return failure.retryAfter === null ? known : `${known} Riprova tra ${waitOf(failure.retryAfter)}.`;
}

function waitOf(seconds: number): string {
	if (seconds < 60) return seconds === 1 ? "1 secondo" : `${seconds} secondi`;
	const minutes = Math.ceil(seconds / 60);
	return minutes === 1 ? "1 minuto" : `${minutes} minuti`;
}
