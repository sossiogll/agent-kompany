import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
	api,
	orgUrl,
	useMe,
	useReloadOrgs,
	type OrgDetail,
	type PermissionsDiff
} from "../api";
import PermissionsForm, { type OrgValue } from "../components/PermissionsForm";
import Button from "../ui/Button";
import Card from "../ui/Card";
import ErrorState from "../ui/ErrorState";
import Loading from "../ui/Loading";
import Section from "../ui/Section";
import { SettingsTabs } from "../layout/SectionTabs";

const OFFLINE = "La bacheca non risponde: il programma è acceso?";

/**
 * Nome e permessi di un'organizzazione, in sezioni (bozza dettagli-A.html,
 * §3). «Rivedi e salva» chiede al server che cosa cambierebbe (senza salvare)
 * e mostra il riepilogo; solo «Conferma» salva.
 */
export default function OrgSettingsPage() {
	const { orgId = "" } = useParams();
	const reloadOrgs = useReloadOrgs();
	const me = useMe();
	const navigate = useNavigate();
	const [org, setOrg] = useState<OrgDetail | null>(null);
	const [error, setError] = useState("");
	const [saved, setSaved] = useState(false);
	// Dopo un salvataggio il modulo riparte dai valori scritti dal server.
	const [version, setVersion] = useState(0);
	const latest = useRef(0);

	const load = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const next = await api<OrgDetail>("GET", orgUrl(orgId));
			if (turn !== latest.current) return;
			setOrg(next);
			setVersion(v => v + 1);
			setError("");
		} catch (failure) {
			if (turn !== latest.current) return;
			const status = (failure as { status?: number }).status;
			setError(status === 404 ? (failure as Error).message : OFFLINE);
		}
	}, [orgId]);

	useEffect(() => {
		setOrg(null);
		setSaved(false);
		load();
	}, [load]);

	async function review(value: OrgValue) {
		const { name, ...permissions } = value;
		const diff = await api<PermissionsDiff>(
			"POST",
			`${orgUrl(orgId)}/permissions/diff`,
			permissions
		);
		setSaved(false);
		const renamed = org && name !== org.name;
		return { ...diff, intro: renamed ? `Il nome diventa «${name}».` : undefined };
	}

	async function save(value: OrgValue) {
		await api<OrgDetail>("PUT", orgUrl(orgId), value);
		await Promise.all([reloadOrgs(), load()]);
		setSaved(true);
	}

	return (
		<section className="page settings-page">
			<SettingsTabs orgId={orgId} />
			{error ? <ErrorState message={error} onRetry={load} /> : null}
			{!org && !error ? <Loading /> : null}
			{saved ? (
				<p className="alert ok" data-testid="settings-saved">
					Salvato.
				</p>
			) : null}
			{org ? (
				<PermissionsForm
					key={version}
					initial={org}
					orgId={org.id}
					review={review}
					save={save}
				/>
			) : null}
			{org && me?.utente.proprietario ? (
				<DeleteOrg
					key={org.id}
					org={org}
					onDeleted={async () => {
						await reloadOrgs();
						navigate("/", { replace: true });
					}}
				/>
			) : null}
		</section>
	);
}

/**
 * «Elimina organizzazione», solo per il proprietario: il nome si riscrive per
 * intero prima che il pulsante si accenda. Il server la ferma e sposta la sua
 * cartella nel cestino.
 */
function DeleteOrg({ org, onDeleted }: { org: OrgDetail; onDeleted: () => Promise<void> }) {
	const [nome, setNome] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const field = useId();
	const matches = nome.trim() === org.name;

	async function remove() {
		setPending(true);
		setError("");
		try {
			await api("DELETE", orgUrl(org.id), { conferma: nome.trim() });
			await onDeleted();
		} catch (failure) {
			setError((failure as Error).message);
			setPending(false);
		}
	}

	return (
		<Card as="section" className="sections delete-box" data-testid="delete-org">
			<Section
				title="Elimina organizzazione"
				hint="I giri in corso si fermano. Task, agenti e documenti vanno nel cestino della cartella dati, e nessuno vede più l'organizzazione."
			>
				<label className="delete-org-label" htmlFor={field}>
					Scrivi «{org.name}» per confermare
				</label>
				<input
					id={field}
					className="field delete-org-field"
					data-testid="delete-org-name"
					autoComplete="off"
					spellCheck={false}
					value={nome}
					disabled={pending}
					onChange={event => setNome(event.target.value)}
				/>
				{error ? (
					<p className="alert" data-testid="delete-org-error" role="alert">
						{error}
					</p>
				) : null}
				<Button
					variant="danger"
					data-testid="delete-org-submit"
					disabled={!matches || pending}
					onClick={remove}
				>
					Elimina organizzazione
				</Button>
			</Section>
		</Card>
	);
}
