import { since, useNow } from "./api";

/** «da 2 min»: solo questo pezzo si ridisegna ogni secondo, non la pagina. */
export default function Elapsed({ from }: { from: string }) {
	return <>{since(from, useNow())}</>;
}
