import { useEffect, useState, type FormEvent } from "react";

import {
	agentsUrl,
	api,
	avvisiAi,
	errorLines,
	FORNITORI,
	fornitoreLabel,
	NON_APPLICATI_DI_BASE,
	useFornitori,
	useModels,
	type Agent,
	type AgentDetail,
	type AgentFolder,
	type AgentPermissions,
	type Fornitore,
	type FornitoreId,
	type Plugin
} from "../api";
import Button from "../ui/Button";
import Card from "../ui/Card";
import Chip from "../ui/Chip";
import { cx } from "../ui/cx";
import SaveBar from "../ui/SaveBar";
import Section from "../ui/Section";
import AgentPermissionsFields from "./AgentPermissionsFields";
import DeleteAgentDialog from "./DeleteAgentDialog";
import PluginPicker from "./PluginPicker";
import SkillTags, { type SkillChoice } from "./SkillTags";

interface Props {
	orgId: string;
	// In modifica: l'agente com'è adesso. Il nome qui non si cambia: c'è «Rinomina» nella sua pagina.
	agent?: AgentDetail;
	onSaved: (nome: string) => void;
	onCancel: () => void;
	// In modifica: la sezione «Elimina agente» in fondo, con la conferma.
	onDeleted?: () => void;
}

// Le skill si salvano come `plugin:skill`: due plugin possono averne di omonime.
const skillId = (plugin: string, name: string) => `${plugin}:${name}`;
const pluginOf = (skill: string) => {
	const at = skill.indexOf(":");
	return at < 0 ? "" : skill.slice(0, at);
};
const sameSet = <T,>(a: T[], b: T[]) =>
	a.length === b.length && a.every(item => b.includes(item));
const cleanRows = (rows: string[] = []) => rows.map(row => row.trim()).filter(Boolean);
// Domini e siti come li salva il server: in minuscolo, senza http:// né la
// barra in fondo, senza doppioni.
const cleanSites = (rows: string[] = []) => [
	...new Set(cleanRows(rows).map(row => row.toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "")))
];
// Un sito locale scritto («localhost:8090», «8090») come la porta che il
// server ne ricava, per contare le modifiche; il resto così com'è.
const portKey = (site: number | string) => {
	const text = String(site).trim();
	const match = /^(?:https?:\/\/)?(?:(?:localhost|127\.0\.0\.1):)?(\d{1,5})\/?$/i.exec(text);
	return match ? String(Number(match[1])) : text;
};
const sitesOf = (p: AgentPermissions) =>
	(p.sitiLocali ?? []).map(portKey).filter(Boolean);

// Il ramo di un agente: chi risponde a lui, direttamente o no. Come
// `ramoDi` del server: senza maiuscole, e un giro nei dati vecchi non blocca.
function branchOf(nome: string, agents: Agent[]): string[] {
	const key = (value: string) => value.trim().toLowerCase();
	const seen = new Set([key(nome)]);
	const branch: string[] = [];
	let heads = [nome];
	while (heads.length > 0) {
		const next: string[] = [];
		for (const head of heads) {
			for (const agent of agents) {
				if (!agent.rispondeA || key(agent.rispondeA) !== key(head)) continue;
				if (seen.has(key(agent.nome))) continue;
				seen.add(key(agent.nome));
				branch.push(agent.nome);
				next.push(agent.nome);
			}
		}
		heads = next;
	}
	return branch;
}

// Un agente nuovo parte da tutto spento: la ricerca e la lettura web si accendono a mano.
const NO_PERMISSIONS: AgentPermissions = {
	ricerca: false,
	letturaWeb: false,
	domini: [],
	browser: { attivo: false, siti: [] },
	cartelle: [],
	sitiLocali: [],
	credenziali: [],
	pubblicazioni: false
};
// Le righe lasciate vuote non partono: come negli elenchi dell'organizzazione.
const cleanPermissions = (p: AgentPermissions): AgentPermissions => ({
	...p,
	domini: cleanSites(p.domini),
	browser: { ...p.browser, siti: cleanSites(p.browser.siti) },
	sitiLocali: (p.sitiLocali ?? []).map(site => String(site).trim()).filter(Boolean),
	cartelle: (p.cartelle ?? [])
		.filter(c => c.percorso.trim())
		// I comandi per applicare solo in scrittura, senza le righe vuote.
		.map(c =>
			c.permesso === "scrittura"
				? { ...c, applica: (c.applica ?? []).map(cmd => cmd.trim()).filter(Boolean) }
				: { percorso: c.percorso, permesso: c.permesso, ramo: c.ramo }
		),
	credenziali: cleanRows(p.credenziali)
});
const folderKey = (c: AgentFolder) =>
	JSON.stringify([
		c.percorso.trim(),
		c.permesso,
		c.permesso === "scrittura" ? c.ramo.trim() : "",
		c.permesso === "scrittura" ? (c.applica ?? []).map(cmd => cmd.trim()).filter(Boolean) : []
	]);
const sameFolders = (a: AgentFolder[] = [], b: AgentFolder[] = []) =>
	a.length === b.length && a.every((c, i) => folderKey(c) === folderKey(b[i]));
// I permessi che l'AI non applica, spenti: così si mandano per un dipendente
// GPT. Lo stato del modulo resta com'era, e tornando a Claude ricompare.
const withOff = (p: AgentPermissions, keys: string[]): AgentPermissions =>
	keys.length === 0
		? p
		: {
				...p,
				ricerca: keys.includes("ricerca") ? false : p.ricerca,
				letturaWeb: keys.includes("letturaWeb") ? false : p.letturaWeb,
				domini: keys.includes("domini") ? [] : p.domini,
				browser: keys.includes("browser") ? { ...p.browser, attivo: false } : p.browser,
				cartelle: keys.includes("cartelle")
					? []
					: keys.includes("applica")
						? (p.cartelle ?? []).map(c => ({ ...c, applica: [] }))
						: p.cartelle,
				sitiLocali: keys.includes("sitiLocali") ? [] : p.sitiLocali,
				credenziali: keys.includes("credenziali") ? [] : p.credenziali,
				pubblicazioni: keys.includes("pubblicazioni") ? false : p.pubblicazioni
			};

// «Altro…» nell'elenco dei modelli di GPT: il modello si scrive a mano.
const ALTRO = "__altro__";
const SOLO_CLAUDE = "Lo sviluppo per ora è solo con Claude";
const NON_CON_GPT = "Non disponibile con GPT";

// Un'AI si offre se l'organizzazione la usa e il suo programma è su questo
// Mac: come controlla il server quando la si sceglie.
const offerable = (f: Fornitore) => f.usabile && Boolean(f.programma);

const samePermissions = (a: AgentPermissions, b: AgentPermissions) =>
	a.ricerca === b.ricerca &&
	a.letturaWeb === b.letturaWeb &&
	(a.pubblicazioni === true) === (b.pubblicazioni === true) &&
	sameSet(cleanSites(a.domini), cleanSites(b.domini)) &&
	a.browser.attivo === b.browser.attivo &&
	sameSet(cleanSites(a.browser.siti), cleanSites(b.browser.siti)) &&
	sameFolders(a.cartelle, b.cartelle) &&
	sameSet(sitesOf(a), sitesOf(b)) &&
	sameSet(cleanRows(a.credenziali), cleanRows(b.credenziali));

/**
 * Il modulo di un agente, in sezioni (bozza dettagli-A.html, §4): in alto a
 * destra «Attivo», poi nome (in modifica fermo: si cambia con «Rinomina»), ruolo, AI e modello,
 * plugin fra quelli installati, skill dei plugin scelti, permessi (con lo
 * sviluppo sul sito), istruzioni. In modifica, sotto, «Elimina agente». Per
 * GPT niente plugin né skill, lo sviluppo e i permessi che il recinto di Codex
 * non applica spenti, con la spiegazione.
 *
 * In modifica plugin, skill e permessi si mandano solo se cambiano: un agente
 * il cui plugin è stato disinstallato si può ancora disattivare o correggere,
 * e uno che rispondeva a un agente poi tolto non blocca il salvataggio.
 */
export default function AgentForm({ orgId, agent, onSaved, onCancel, onDeleted }: Props) {
	const [nome, setNome] = useState(agent?.nome ?? "");
	const [ruolo, setRuolo] = useState(agent?.ruolo ?? "");
	const [istruzioni, setIstruzioni] = useState(agent?.istruzioni ?? "");
	const [plugins, setPlugins] = useState<string[]>(agent?.plugins ?? []);
	const [skill, setSkill] = useState<string[]>(agent?.skill ?? []);
	const [fornitore, setFornitore] = useState<FornitoreId>(agent?.fornitore ?? "claude");
	// Un dipendente nuovo: l'AI scelta a mano non la cambia più nessuno.
	const [chosenAi, setChosenAi] = useState(false);
	const [modello, setModello] = useState(agent?.modello ?? "");
	// Il modello di GPT scritto a mano («Altro…»).
	const [altro, setAltro] = useState(false);
	const [sviluppo, setSviluppo] = useState(agent?.sviluppo ?? false);
	const [attivo, setAttivo] = useState(agent?.attivo ?? true);
	const [permessi, setPermessi] = useState<AgentPermissions>(
		agent?.permessi ?? NO_PERMISSIONS
	);
	const [rispondeA, setRispondeA] = useState(agent?.rispondeA ?? "");
	const [avviaDaSe, setAvviaDaSe] = useState(agent?.avviaDaSe ?? false);
	// Gli agenti dell'organizzazione, per «Risponde a».
	const [team, setTeam] = useState<Agent[] | null>(null);
	const models = useModels();
	// Le AI collegate: quali offrire, i modelli di GPT, i permessi che il
	// recinto di Codex non applica.
	const { fornitori } = useFornitori(orgId);
	const [installed, setInstalled] = useState<Plugin[] | null>(null);
	const [errors, setErrors] = useState<string[]>([]);
	const [pending, setPending] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [deleteError, setDeleteError] = useState("");
	const initialSkill = agent?.skill ?? [];
	const gpt = fornitore === "codex";
	const ai = fornitori?.find(f => f.id === fornitore);
	const codex = fornitori?.find(f => f.id === "codex");
	// Le AI fra cui scegliere: quelle offerte e, sempre, quella di adesso.
	const offered = FORNITORI.map(([id]) => id).filter(
		id =>
			id === fornitore ||
			id === agent?.fornitore ||
			(fornitori ? fornitori.some(f => f.id === id && offerable(f)) : id === "claude")
	);
	const nonApplicati = gpt
		? (codex?.recinto?.permessiNonApplicati ?? NON_APPLICATI_DI_BASE)
		: [];
	// Quello che si manda: per GPT niente sviluppo né i permessi non applicati.
	const sentPermissions = withOff(permessi, nonApplicati);
	const sentSviluppo = gpt ? false : sviluppo;
	const gptModels = codex?.modelli ?? [];
	// Senza elenco (non si legge) il modello di GPT si scrive a mano.
	const altroOn = gpt && (altro || gptModels.length === 0);
	const warnings = avvisiAi(ai);

	function chooseAi(next: FornitoreId) {
		setFornitore(next);
		setAltro(false);
		// Il modello è di un'AI: tornando a quella di prima torna il suo.
		setModello(agent && next === agent.fornitore ? agent.modello : "");
	}

	// Un dipendente nuovo parte con Claude; se l'organizzazione non lo offre,
	// con la prima AI che offre.
	useEffect(() => {
		if (agent || chosenAi || !fornitori) return;
		const first = FORNITORI.map(([id]) => id).find(id =>
			fornitori.some(f => f.id === id && offerable(f))
		);
		if (first && !fornitori.some(f => f.id === fornitore && offerable(f))) {
			setFornitore(first);
			setAltro(false);
			setModello("");
		}
	}, [agent, chosenAi, fornitori, fornitore]);

	// I plugin installati, con le loro skill.
	useEffect(() => {
		let gone = false;
		api<Plugin[]>("GET", "/api/plugins")
			.then(list => {
				if (!gone) setInstalled(list);
			})
			.catch(() => {
				if (!gone) setInstalled([]);
			});
		return () => {
			gone = true;
		};
	}, []);

	// Gli agenti dell'organizzazione, per «Risponde a».
	useEffect(() => {
		let gone = false;
		api<Agent[]>("GET", agentsUrl(orgId))
			.then(list => {
				if (!gone) setTeam(list);
			})
			.catch(() => {
				if (!gone) setTeam([]);
			});
		return () => {
			gone = true;
		};
	}, [orgId]);

	// Chi può essere il capo: gli altri, senza di lui e senza il suo ramo
	// (altrimenti l'albero farebbe un giro). Un capo scelto che non c'è più
	// resta in elenco, da cambiare.
	const excluded = agent && team ? branchOf(agent.nome, team) : [];
	const bosses = (team ?? [])
		.map(other => other.nome)
		.filter(
			name =>
				name.toLowerCase() !== agent?.nome.toLowerCase() &&
				!excluded.some(gone => gone.toLowerCase() === name.toLowerCase())
		);
	const bossGone =
		rispondeA !== "" && !bosses.some(name => name.toLowerCase() === rispondeA.toLowerCase());
	// L'interruttore c'è solo per chi ha sottoposti.
	const decides = (agent?.sottoposti ?? []).length > 0;

	const permissionsChanged = agent ? !samePermissions(sentPermissions, agent.permessi) : false;
	// Plugin e skill li ha solo un dipendente Claude: per GPT non si mandano.
	const pluginsChanged =
		!gpt && (!sameSet(plugins, agent?.plugins ?? []) || !sameSet(skill, agent?.skill ?? []));
	const dirty = agent
		? pluginsChanged ||
			permissionsChanged ||
			fornitore !== agent.fornitore ||
			ruolo !== agent.ruolo ||
			istruzioni !== agent.istruzioni ||
			modello !== agent.modello ||
			sentSviluppo !== agent.sviluppo ||
			rispondeA !== agent.rispondeA ||
			avviaDaSe !== agent.avviaDaSe ||
			attivo !== agent.attivo
		: false;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setErrors([]);
		try {
			const saved = agent
				? await api<{ nome: string }>("PUT", agentsUrl(orgId, agent.nome), {
						ruolo,
						istruzioni,
						fornitore,
						modello: modello.trim(),
						sviluppo: sentSviluppo,
						rispondeA,
						avviaDaSe,
						attivo,
						...(pluginsChanged ? { plugins, skill } : {}),
						...(permissionsChanged ? { permessi: cleanPermissions(sentPermissions) } : {})
					})
				: await api<{ nome: string }>("POST", agentsUrl(orgId), {
						nome,
						ruolo,
						istruzioni,
						fornitore,
						plugins: gpt ? [] : plugins,
						skill: gpt ? [] : skill,
						modello: modello.trim(),
						sviluppo: sentSviluppo,
						rispondeA,
						avviaDaSe,
						permessi: cleanPermissions(sentPermissions),
						attivo
					});
			onSaved(saved.nome);
		} catch (failure) {
			setErrors(errorLines(failure));
			setPending(false);
		}
	}

	async function remove() {
		if (!agent || removing) return;
		setRemoving(true);
		try {
			await api("DELETE", agentsUrl(orgId, agent.nome));
			onDeleted?.();
		} catch (failure) {
			setDeleting(false);
			setDeleteError((failure as Error).message);
			setRemoving(false);
		}
	}

	function togglePlugin(id: string, on: boolean) {
		setPlugins(list => (on ? [...list, id] : list.filter(p => p !== id)));
		// Togliendo un plugin se ne vanno anche le sue skill.
		if (!on) setSkill(list => list.filter(s => pluginOf(s) !== id));
	}

	const toggleSkill = (id: string, on: boolean) =>
		setSkill(list => (on ? [...list, id] : list.filter(s => s !== id)));

	// Le skill di ogni plugin scelto. Di un plugin non installato restano
	// quelle scelte, con l'avviso; una skill che il plugin non ha più resta
	// visibile, da togliere.
	const groups = plugins.map(id => {
		const plugin = installed?.find(p => p.id === id);
		const missingPlugin = installed !== null && !plugin;
		const available: SkillChoice[] = (plugin?.skills ?? []).map(name => ({
			id: skillId(id, name),
			label: name
		}));
		const gone: SkillChoice[] = skill
			.filter(s => pluginOf(s) === id && !available.some(c => c.id === s))
			.map(s => ({
				id: s,
				label: s.slice(id.length + 1),
				note: missingPlugin ? "plugin non installato" : "non più nel plugin"
			}));
		return { id, missingPlugin, choices: [...available, ...gone] };
	});
	// Skill rimaste senza un plugin scelto (dati di prima): visibili, da togliere.
	const orphans: SkillChoice[] = skill
		.filter(s => !plugins.includes(pluginOf(s)))
		.map(s => ({ id: s, label: s }));

	const tag = agent?.nome ?? (nome.trim() || "Nome");

	return (
		<>
			{errors.length > 0 ? (
				<div className="alert form-alert" data-testid="form-errors" role="alert">
					{errors.map((line, index) => (
						<p key={index} className="error-line">
							{line}
						</p>
					))}
				</div>
			) : null}
			<form className="sections-form" data-testid="agent-form" onSubmit={submit}>
				<Card className="sections">
					<div className="form-top" data-testid="agent-form-top">
						<p className="form-top-hint">
							{attivo
								? "Riceve i task e lavora."
								: "Disattivato: finisce il giro in corso e non ne riceve altri."}
						</p>
						<label
							className={cx("switch-chip", attivo ? "switch-on" : "switch-off")}
							data-testid="agent-attivo-box"
						>
							<input
								type="checkbox"
								data-testid="agent-attivo"
								aria-label="Attivo"
								checked={attivo}
								onChange={event => setAttivo(event.target.checked)}
							/>
							<span className="switch-dot" aria-hidden="true" />
							{attivo ? "Attivo" : "Disattivato"}
						</label>
					</div>
					<Section
						title="Nome"
						hint={
							agent
								? `Diventa il tag @${tag}. Per cambiarlo usa Rinomina nella pagina del dipendente.`
								: `Diventa il tag @${tag}. Dopo la creazione si cambia con Rinomina, dalla pagina del dipendente.`
						}
					>
						<input
							className="field"
							data-testid="agent-nome"
							aria-label="Nome"
							value={nome}
							disabled={Boolean(agent)}
							placeholder="Marco"
							autoCapitalize="off"
							spellCheck={false}
							onChange={event => setNome(event.target.value)}
						/>
					</Section>
					<Section title="Ruolo">
						<input
							className="field"
							data-testid="agent-ruolo"
							aria-label="Ruolo"
							value={ruolo}
							placeholder="SEO e GEO"
							onChange={event => setRuolo(event.target.value)}
						/>
					</Section>
					<Section
						title="AI"
						hint="Con quale AI lavora: fra quelle collegate e usabili dall'organizzazione (Impostazioni → AI collegate)."
						data-testid="agent-fornitore-section"
					>
						<select
							className="field"
							data-testid="agent-fornitore"
							aria-label="AI"
							value={fornitore}
							onChange={event => {
								setChosenAi(true);
								chooseAi(event.target.value as FornitoreId);
							}}
						>
							{offered.map(id => (
								<option key={id} value={id}>
									{fornitoreLabel(id)}
								</option>
							))}
						</select>
						{warnings.length > 0 ? (
							<div
								className="alert warn ai-warning"
								data-testid="agent-fornitore-avviso"
								role="status"
							>
								{warnings.map(line => (
									<p key={line} className="error-line">
										{line}
									</p>
								))}
							</div>
						) : null}
					</Section>
					{gpt ? (
						<Section
							title="Modello"
							hint="Quello che usa a ogni giro: dall'elenco del tuo account ChatGPT, o «Altro…» per scriverlo."
						>
							<select
								className="field"
								data-testid="agent-modello"
								aria-label="Modello"
								value={altroOn ? ALTRO : modello}
								onChange={event => {
									if (event.target.value === ALTRO) {
										setAltro(true);
										if (gptModels.some(m => m.id === modello)) setModello("");
									} else {
										setAltro(false);
										setModello(event.target.value);
									}
								}}
							>
								<option value="" disabled>
									Scegli un modello
								</option>
								{gptModels.map(model => (
									<option key={model.id} value={model.id}>
										{model.nome}
									</option>
								))}
								{/* Un modello non più in elenco resta visibile finché non lo cambi. */}
								{modello && !altroOn && !gptModels.some(m => m.id === modello) ? (
									<option value={modello}>{modello}</option>
								) : null}
								<option value={ALTRO}>Altro…</option>
							</select>
							{altroOn ? (
								<input
									className="field"
									data-testid="agent-modello-altro"
									aria-label="Modello, scritto a mano"
									value={modello}
									placeholder="gpt-5.5"
									autoCapitalize="off"
									autoComplete="off"
									spellCheck={false}
									onChange={event => setModello(event.target.value)}
								/>
							) : null}
						</Section>
					) : (
						<Section
							title="Modello"
							hint="Quello che usa a ogni giro. Senza scelta, il predefinito di Claude Code."
						>
							<select
								className="field"
								data-testid="agent-modello"
								aria-label="Modello"
								value={modello}
								onChange={event => setModello(event.target.value)}
							>
								<option value="">Predefinito di Claude Code</option>
								{models.map(model => (
									<option key={model.id} value={model.id}>
										{model.label}
									</option>
								))}
								{/* Un modello non più in elenco resta visibile finché non lo cambi. */}
								{modello && models.length > 0 && !models.some(m => m.id === modello) ? (
									<option value={modello}>{modello}</option>
								) : null}
							</select>
						</Section>
					)}
					{gpt ? (
						<Section title="Plugin e skill" data-testid="agent-plugins-gpt">
							<p className="hint sec-empty">
								Con GPT plugin e skill di Claude non si usano: contano le istruzioni, l'azienda
								e i permessi.
							</p>
						</Section>
					) : null}
					{gpt ? null : (
						<>
							<Section
								title="Plugin"
								hint="I pacchetti di skill che questo agente usa: uno o più."
								data-testid="agent-plugins"
							>
								<PluginPicker
									installed={installed}
									chosen={plugins}
									onToggle={togglePlugin}
								/>
							</Section>
							<Section title="Skill" hint="Dai plugin scelti." data-testid="agent-skills">
								{plugins.length === 0 ? (
									<p className="hint sec-empty">
										Scegli almeno un plugin per vederne le skill.
									</p>
								) : null}
								{groups.map(group => (
									<SkillTags
										key={group.id}
										label={`Skill di ${group.id}`}
										head={
											groups.length > 1 || group.missingPlugin ? (
												<>
													<span
														className="mono skill-group-name"
														data-testid="skill-group-name"
													>
														{group.id}
													</span>
													{group.missingPlugin ? (
														<Chip tone="warn" data-testid="plugin-missing">
															Plugin non installato
														</Chip>
													) : null}
												</>
											) : undefined
										}
										choices={group.choices}
										chosen={skill}
										initial={initialSkill}
										onToggle={toggleSkill}
									/>
								))}
								{orphans.length > 0 ? (
									<SkillTags
										label="Skill senza plugin"
										head={
											<span className="hint">
												Senza un plugin scelto: togli la spunta
											</span>
										}
										choices={orphans}
										chosen={skill}
										initial={initialSkill}
										onToggle={toggleSkill}
									/>
								) : null}
							</Section>
						</>
					)}
					<Section
						title="Risponde a"
						hint="Chi decide sul suo lavoro: la direzione o un altro agente. Non può essere lui stesso né uno che risponde a lui."
						data-testid="agent-risponde-a-section"
					>
						<select
							className="field"
							data-testid="agente-risponde-a"
							aria-label="Risponde a"
							value={rispondeA}
							onChange={event => setRispondeA(event.target.value)}
						>
							<option value="">La direzione</option>
							{bosses.map(name => (
								<option key={name} value={name}>
									{name}
								</option>
							))}
							{bossGone ? <option value={rispondeA}>{rispondeA}</option> : null}
						</select>
					</Section>
					{decides ? (
						<Section
							title="Può avviare senza approvazione"
							hint="I task che propone partono subito, senza passare dal Backlog."
							data-testid="agente-avvia-da-se-section"
						>
							<label
								className={cx("switch-chip", avviaDaSe ? "switch-on" : "switch-off")}
								data-testid="agente-avvia-da-se-box"
							>
								<input
									type="checkbox"
									data-testid="agente-avvia-da-se"
									aria-label="Può avviare senza approvazione"
									checked={avviaDaSe}
									onChange={event => setAvviaDaSe(event.target.checked)}
								/>
								<span className="switch-dot" aria-hidden="true" />
								{avviaDaSe ? "Sì" : "No"}
							</label>
						</Section>
					) : null}
					<Section
						title="Permessi"
						hint="Che cosa può fare e a quali cartelle e siti accede, in lettura o in scrittura. I siti ammessi dell'organizzazione valgono già per tutti: qui quelli in più di questo agente. Un agente nuovo parte con tutto spento."
						data-testid="agent-permessi-section"
					>
						<AgentPermissionsFields
							value={permessi}
							onChange={setPermessi}
							sviluppo={sviluppo}
							onSviluppo={setSviluppo}
							nonDisponibili={nonApplicati}
							nota={NON_CON_GPT}
							sviluppoNonDisponibile={gpt ? SOLO_CLAUDE : ""}
						/>
					</Section>
					<Section title="Istruzioni" hint="Chi è e come lavora.">
						<textarea
							className="field"
							data-testid="agent-istruzioni"
							aria-label="Istruzioni"
							rows={8}
							value={istruzioni}
							onChange={event => setIstruzioni(event.target.value)}
						/>
					</Section>
				</Card>
				<SaveBar
					onReset={onCancel}
					resetDisabled={pending}
					submitLabel="Salva dipendente"
					submitDisabled={pending}
					submitTestId="agent-save"
				/>
			</form>
			{agent && onDeleted ? (
				<Card as="section" className="sections delete-box" data-testid="delete-section">
					<Section
						title="Elimina dipendente"
						hint="I task passati tengono il suo nome. Non si può eliminare un agente con task in corso o in coda."
					>
						{deleteError ? (
							<p className="alert" data-testid="agent-error" role="alert">
								{deleteError}
							</p>
						) : null}
						<Button
							variant="ghost"
							className="form-delete"
							data-testid="delete-agent"
							disabled={pending || removing}
							onClick={() => {
								setDeleteError("");
								setDeleting(true);
							}}
						>
							Elimina dipendente
						</Button>
					</Section>
				</Card>
			) : null}
			{agent && deleting ? (
				<DeleteAgentDialog
					nome={agent.nome}
					unsaved={dirty}
					pending={removing}
					onConfirm={remove}
					onClose={() => setDeleting(false)}
				/>
			) : null}
		</>
	);
}
