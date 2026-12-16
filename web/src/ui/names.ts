/** L'iniziale maiuscola di un nome, per l'avatar e il logo: «?» se è vuoto. */
export const initialOf = (name: string) => Array.from(name.trim())[0]?.toUpperCase() ?? "?";

// I colori sono in ui.css (.avatar-c0 … .avatar-c6), tutti scuri abbastanza
// da tenere il testo bianco sopra 4,5:1. Con questo calcolo Sofia ha il
// verde acqua e Marco l'indaco, come nella bozza.
const AVATAR_COLORS = 7;

/** Lo stesso nome dà sempre lo stesso colore, maiuscole o no. */
export function avatarColor(name: string): number {
	let hash = 0;
	for (const char of name.trim().toLowerCase())
		hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
	return hash % AVATAR_COLORS;
}
