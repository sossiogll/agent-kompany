import { useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";

import Button from "@shared/ui/Button";
import Chip from "@shared/ui/Chip";

import type { Schema } from "../contract/client";
import Dialog from "../ui/Dialog";
import Field from "../ui/Field";
import type { Draft } from "./document";
import type { OrganizationDraft } from "./drafts";
import { describePath, describeValue } from "./paths";
import StatuteFailure from "./StatuteFailure";
import { useSaveStatute } from "./statute";

type Change = Schema<"Change">;

const KINDS: Record<Change["kind"], string> = { added: "Aggiunto", removed: "Tolto", changed: "Cambiato" };

/** A value of the document as a person reads it; an element with many fields is shown whole. */
function Value({ value }: { value: unknown }) {
	if (value === null || value === "") return <span className="hint">niente</span>;
	if (typeof value === "boolean") return value ? "sì" : "no";
	if (typeof value === "object") {
		if (Array.isArray(value) && value.every(item => typeof item !== "object"))
			return value.length > 0 ? <span className="mono">{value.join(", ")}</span> : <span className="hint">niente</span>;
		return <pre className="k-json">{JSON.stringify(value, null, 2)}</pre>;
	}
	return <span className="text">{String(value)}</span>;
}

function ChangeRow({ change, documents }: { change: Change; documents: Draft[] }) {
	return (
		<li className="k-change">
			<div className="k-tool-head">
				<strong>{describePath(change.path, documents)}</strong>
				<Chip>{KINDS[change.kind]}</Chip>
				{change.widens ? (
					<Chip tone="warn">
						<TriangleAlert size={12} /> Allarga i permessi
					</Chip>
				) : null}
			</div>
			<div className={change.kind === "changed" ? "diff" : undefined}>
				{change.kind === "added" ? null : (
					<div>
						<p className="label">Prima</p>
						<Value value={describeValue(change.path, change.before, documents)} />
					</div>
				)}
				{change.kind === "removed" ? null : (
					<div>
						<p className="label">Dopo</p>
						<Value value={describeValue(change.path, change.after, documents)} />
					</div>
				)}
			</div>
		</li>
	);
}

/** What an extension the statute adds or updates could do: whoever approves sees it before saying yes. */
function ExtensionSummary({ extension }: { extension: Schema<"ExtensionChange"> }) {
	return (
		<li className="k-change">
			<strong>
				{extension.name} {extension.version}
			</strong>
			<p className="label">Può raggiungere</p>
			{extension.origins.length === 0 ? <span className="hint">Nessun sito.</span> : null}
			<ul className="k-plain">
				{extension.origins.map(({ origin, credential }) => (
					<li key={origin}>
						<span className="mono">{origin}</span>
						{credential ? <span className="hint"> con la credenziale {credential}</span> : null}
					</li>
				))}
			</ul>
			<p className="label">Strumenti</p>
			<span className="mono">{extension.tools.map(({ name }) => name).join(", ")}</span>
		</li>
	);
}

interface Props {
	organization: string;
	draft: OrganizationDraft;
	changes: Schema<"Changes">;
	onClose: () => void;
	onSaved: (version: number) => void;
}

/** «Cosa cambia», as the core computed it: what widens the permissions comes first. Only «Approva» saves. */
export default function ReviewDialog({ organization, draft, changes, onClose, onSaved }: Props) {
	const save = useSaveStatute(organization);
	const [reason, setReason] = useState("");
	const documents = [draft.document, draft.base];
	const ordered = [...changes.changes].sort((a, b) => Number(b.widens) - Number(a.widens));

	function approve(event: FormEvent) {
		event.preventDefault();
		save.mutate(
			{ draft: draft.document, base: draft.version, reason },
			{ onSuccess: ({ version }) => onSaved(version) }
		);
	}

	return (
		<Dialog title="Cosa cambia" onClose={onClose} busy={save.isPending}>
			{ordered.length === 0 ? <p className="text">Niente: il documento è uguale a quello in vigore.</p> : null}
			<ul className="k-rows">
				{ordered.map(change => (
					<ChangeRow key={change.path} change={change} documents={documents} />
				))}
			</ul>
			{changes.extensions.length > 0 ? (
				<>
					<h3 className="diff-title">Estensioni nuove o aggiornate</h3>
					<ul className="k-rows">
						{changes.extensions.map(extension => (
							<ExtensionSummary key={extension.name} extension={extension} />
						))}
					</ul>
				</>
			) : null}
			<form className="auth-form" onSubmit={approve}>
				<Field
					label="Perché"
					hint="Facoltativo: resta nello storico insieme alla versione."
					value={reason}
					onChange={setReason}
				/>
				<StatuteFailure failure={save.error} documents={documents} />
				<div className="actions">
					<Button type="submit" disabled={save.isPending || ordered.length === 0}>
						Approva e salva
					</Button>
					<Button variant="secondary" disabled={save.isPending} onClick={onClose}>
						Torna a modificare
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
