import { Folder, Globe, Lock, Monitor, X } from "lucide-react";

import type { AgentFolder, AgentPermissions, FolderPermission } from "../api";
import Button from "../ui/Button";
import { cx } from "../ui/cx";
import PathList from "../ui/PathList";

interface Props {
	value: AgentPermissions;
	onChange: (value: AgentPermissions) => void;
	// «Sviluppo sul sito»: un campo dell'agente, non dei permessi, ma si
	// sceglie qui con gli altri.
	sviluppo: boolean;
	onSviluppo: (on: boolean) => void;
	// I permessi che l'AI del dipendente non applica (per GPT quelli che il
	// recinto di Codex non applica): spenti, non si accendono, con `nota`.
	nonDisponibili?: string[];
	nota?: string;
	// Lo sviluppo che l'AI non ha: spento, con questa spiegazione.
	sviluppoNonDisponibile?: string;
}

interface SwitchProps {
	label: string;
	on: boolean;
	onChange: (on: boolean) => void;
	testId: string;
	disabled?: boolean;
}

// Come «Attivo»: l'etichetta si spunta, il colore e il pallino pieno o vuoto
// dicono se è acceso.
function Switch({ label, on, onChange, testId, disabled }: SwitchProps) {
	return (
		<label className={cx("switch-chip", on ? "switch-on" : "switch-off")}>
			<input
				type="checkbox"
				data-testid={testId}
				aria-label={label}
				checked={on}
				disabled={disabled}
				onChange={event => onChange(event.target.checked)}
			/>
			<span className="switch-dot" aria-hidden="true" />
			{label}
		</label>
	);
}

// Un sito locale com'è salvato (la porta) o come lo si sta scrivendo.
const siteText = (site: number | string) => (typeof site === "number" ? `localhost:${site}` : site);

/**
 * I campi della sezione «Permessi» del modulo di un agente: ricerca e lettura
 * del web, le pubblicazioni (le uscite social in consegna), sviluppo sul sito, browser con i suoi siti, le cartelle (ognuna in
 * lettura o in scrittura), i siti locali, i siti web in più per la shell, le
 * credenziali. Siti e cartelle sono righe, una sotto l'altra. Quelli che l'AI
 * del dipendente non applica (`nonDisponibili`) restano spenti, con la nota.
 * Mostra e cambia, non salva: il modulo manda il tutto.
 */
export default function AgentPermissionsFields({
	value,
	onChange,
	sviluppo,
	onSviluppo,
	nonDisponibili = [],
	nota = "",
	sviluppoNonDisponibile = ""
}: Props) {
	const set = (patch: Partial<AgentPermissions>) => onChange({ ...value, ...patch });
	const cartelle = value.cartelle ?? [];
	const setFolder = (index: number, patch: Partial<AgentFolder>) =>
		set({ cartelle: cartelle.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
	// Un permesso che l'AI non applica: spento e fermo, con la spiegazione.
	const off = (chiave: string) => nonDisponibili.includes(chiave);
	const offNote = (chiave: string) =>
		off(chiave) ? (
			<p className="perm-off-note" data-testid="perm-non-disponibile" data-chiave={chiave}>
				{nota}
			</p>
		) : null;
	const browserOn = value.browser.attivo && !off("browser");
	const applica = !off("applica");

	return (
		<div className="perm-list" data-testid="agent-permessi">
			<div className="perm-item">
				<Switch
					label="Ricerca sul web"
					on={value.ricerca && !off("ricerca")}
					onChange={ricerca => set({ ricerca })}
					testId="perm-ricerca"
					disabled={off("ricerca")}
				/>
				{offNote("ricerca")}
			</div>
			<div className="perm-item">
				<Switch
					label="Lettura di pagine web"
					on={value.letturaWeb && !off("letturaWeb")}
					onChange={letturaWeb => set({ letturaWeb })}
					testId="perm-lettura"
					disabled={off("letturaWeb")}
				/>
				{offNote("letturaWeb")}
			</div>
			<div className="perm-item">
				<Switch
					label="Pubblicazioni"
					on={value.pubblicazioni === true && !off("pubblicazioni")}
					onChange={pubblicazioni => set({ pubblicazioni })}
					testId="perm-pubblicazioni"
					disabled={off("pubblicazioni")}
				/>
				{offNote("pubblicazioni")}
				<p className="hint">Crea le uscite social in consegna (pubblicazioni.json)</p>
			</div>
			<div className="perm-item">
				<Switch
					label="Sviluppo sul sito"
					on={sviluppo && !sviluppoNonDisponibile}
					onChange={onSviluppo}
					testId="agent-sviluppo"
					disabled={Boolean(sviluppoNonDisponibile)}
				/>
				{sviluppoNonDisponibile ? (
					<p className="perm-off-note" data-testid="agent-sviluppo-non-disponibile">
						{sviluppoNonDisponibile}
					</p>
				) : (
					<p className="hint">
						Lavora sul tema del sito: nelle sue cartelle in scrittura se ne ha, altrimenti
						in una copia sua da cui consegna un ramo. Solo per agenti sviluppatori.
					</p>
				)}
			</div>
			<div className="perm-item">
				<Switch
					label="Browser"
					on={browserOn}
					onChange={attivo => set({ browser: { ...value.browser, attivo } })}
					testId="perm-browser"
					disabled={off("browser")}
				/>
				{offNote("browser")}
				<p className="hint">
					Chrome del Mac, solo lettura e foto, solo questi siti e i loro sottodomini.
				</p>
				{browserOn ? (
					<PathList
						rows={value.browser.siti}
						onChange={siti => set({ browser: { ...value.browser, siti } })}
						icon={Globe}
						label="Sito per il browser"
						addLabel="+ Aggiungi sito"
						placeholder="esempio.it"
						testId="perm-browser-siti"
						addTestId="perm-browser-siti-add"
					/>
				) : null}
			</div>
			<div className="perm-item" data-testid="perm-accessi">
				<span className="perm-name">Cartelle</span>
				{offNote("cartelle")}
				<p className="hint">
					Cartelle del repository, per esempio .worktrees/website. In lettura l'agente le
					legge; in scrittura, dopo la tua conferma, ne modifica i file e a fine consegna il
					programma fa un commit sul ramo indicato. Il giro non parte se una cartella in
					scrittura è su un altro ramo o, in consegna, ha modifiche non salvate.
				</p>
				{off("cartelle") ? null : applica ? (
					<p className="hint">
						I comandi per applicare portano sul sito quello che l'agente cambia nei file
						(per esempio i contenuti nel database): girano nella cartella, li lancia
						l'agente con lo strumento applica e li rilancia il programma dopo il commit. Lo
						script e il compose che usano per l'agente diventano in sola lettura.
					</p>
				) : (
					<p
						className="perm-off-note"
						data-testid="perm-non-disponibile"
						data-chiave="applica"
					>
						{`Comandi per applicare: ${nota.charAt(0).toLowerCase()}${nota.slice(1)}`}
					</p>
				)}
				{off("cartelle") ? null : (
					<>
						<div className="path-rows" data-testid="perm-cartelle">
							{cartelle.map((c, index) => (
								<div key={index} className="path access-row" data-testid="perm-cartella">
									<Folder size={15} className="path-icon" aria-hidden="true" />
									<input
										className="path-input"
										data-testid="perm-cartella-percorso"
										aria-label={`Cartella, riga ${index + 1}`}
										value={c.percorso}
										placeholder=".worktrees/website"
										autoCapitalize="off"
										autoComplete="off"
										spellCheck={false}
										autoFocus={index === cartelle.length - 1 && !c.percorso}
										onChange={event => setFolder(index, { percorso: event.target.value })}
									/>
									<select
										className="access-perm"
										data-testid="perm-cartella-permesso"
										aria-label={`Permesso sulla cartella, riga ${index + 1}`}
										value={c.permesso}
										onChange={event =>
											setFolder(index, { permesso: event.target.value as FolderPermission })
										}
									>
										<option value="lettura">Lettura</option>
										<option value="scrittura">Scrittura</option>
									</select>
									{c.permesso === "scrittura" ? (
										<input
											className="access-branch"
											data-testid="perm-cartella-ramo"
											aria-label={`Ramo della cartella, riga ${index + 1}`}
											value={c.ramo}
											placeholder="ramo"
											autoCapitalize="off"
											autoComplete="off"
											spellCheck={false}
											onChange={event => setFolder(index, { ramo: event.target.value })}
										/>
									) : null}
									<button
										type="button"
										className="path-x"
										aria-label={`Togli ${c.percorso || "la riga"}`}
										onClick={() => set({ cartelle: cartelle.filter((_, i) => i !== index) })}
									>
										<X size={14} aria-hidden="true" />
									</button>
									{c.permesso === "scrittura" && applica ? (
										<textarea
											className="access-apply"
											data-testid="perm-cartella-applica"
											aria-label={`Comandi per applicare della cartella, riga ${index + 1}`}
											rows={2}
											value={(c.applica ?? []).join("\n")}
											placeholder="Comandi per applicare, uno per riga (facoltativi)"
											autoCapitalize="off"
											autoComplete="off"
											spellCheck={false}
											onChange={event =>
												setFolder(index, { applica: event.target.value.split("\n") })
											}
										/>
									) : null}
								</div>
							))}
						</div>
						<Button
							variant="secondary"
							className="path-add"
							data-testid="perm-cartelle-add"
							onClick={() =>
								set({ cartelle: [...cartelle, { percorso: "", permesso: "lettura", ramo: "" }] })
							}
						>
							+ Aggiungi cartella
						</Button>
					</>
				)}
			</div>
			<div className="perm-item">
				<span className="perm-name">Siti locali</span>
				{offNote("sitiLocali")}
				<p className="hint">
					Siti accesi su questo Mac, con la porta: per esempio localhost:8090. L'agente ne
					legge le pagine con lo strumento pagina; la sua shell non li raggiunge.
				</p>
				{off("sitiLocali") ? null : (
					<PathList
						rows={(value.sitiLocali ?? []).map(siteText)}
						onChange={sitiLocali => set({ sitiLocali })}
						icon={Monitor}
						label="Sito locale"
						addLabel="+ Aggiungi sito locale"
						placeholder="localhost:8090"
						testId="perm-siti-locali"
						addTestId="perm-siti-locali-add"
					/>
				)}
			</div>
			<div className="perm-item">
				<span className="perm-name">Siti web</span>
				{offNote("domini")}
				<p className="hint">
					Domini in più che questo agente raggiunge dalla shell, oltre ai siti ammessi
					dell'organizzazione, che valgono per tutti.
				</p>
				{off("domini") ? null : (
					<PathList
						rows={value.domini}
						onChange={domini => set({ domini })}
						icon={Globe}
						label="Sito web"
						addLabel="+ Aggiungi sito web"
						placeholder="api.esempio.it"
						testId="perm-domini"
						addTestId="perm-domini-add"
					/>
				)}
			</div>
			<div className="perm-item">
				<span className="perm-name">Credenziali</span>
				{offNote("credenziali")}
				<p className="hint">
					File sotto ~/.config, in sola lettura. L'app mostra solo il percorso, mai il
					contenuto.
				</p>
				{off("credenziali") ? null : (
					<PathList
						rows={value.credenziali ?? []}
						onChange={credenziali => set({ credenziali })}
						icon={Lock}
						label="Credenziale"
						addLabel="+ Aggiungi credenziale"
						placeholder="~/.config/servizio/chiave.json"
						testId="perm-credenziali"
						addTestId="perm-credenziali-add"
					/>
				)}
			</div>
		</div>
	);
}
