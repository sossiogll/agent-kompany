import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { StatutePaths } from "../routes";
import { EMPTY, sameDocument, type Draft } from "./document";
import { useStatute } from "./statute";

interface Written {
	/** The version the draft starts from, null when there was no statute. */
	version: number | null;
	base: Draft;
	document: Draft;
}

interface Drafts {
	written: Record<string, Written>;
	write: (organization: string, next: Written | null) => void;
}

const DraftsContext = createContext<Drafts | null>(null);

const isChanged = (written: Written) => !sameDocument(written.base, written.document);

/** Keeps what is being written of each statute while the person goes around the app; it ends with the session. */
export function DraftsProvider({ children }: { children: ReactNode }) {
	const [written, setWritten] = useState<Drafts["written"]>({});
	const unsaved = Object.values(written).some(isChanged);

	useEffect(() => {
		if (!unsaved) return;
		const ask = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [unsaved]);

	const drafts = useMemo(
		() => ({
			written,
			write: (organization: string, next: Written | null) =>
				setWritten(({ [organization]: _, ...others }) => (next ? { ...others, [organization]: next } : others))
		}),
		[written]
	);
	return <DraftsContext value={drafts}>{children}</DraftsContext>;
}

/** The draft of an organization's statute and what can be done with it; without changes it is the latest version. */
export function useDraftOf(organization: string) {
	const drafts = useContext(DraftsContext);
	if (!drafts) throw new Error("useDraftOf needs a DraftsProvider");
	const statute = useStatute(organization);
	const kept = drafts.written[organization];
	if (statute.data === undefined) return { statute, draft: null };

	const latest: Written = {
		version: statute.data?.version ?? null,
		base: statute.data?.document ?? EMPTY,
		document: statute.data?.document ?? EMPTY
	};
	const current = kept && isChanged(kept) ? kept : latest;
	return {
		statute,
		draft: {
			...current,
			changed: isChanged(current),
			/** Another version was approved after the one this draft starts from: the core will refuse it. */
			stale: current.version !== latest.version,
			update: (change: (document: Draft) => Draft) =>
				drafts.write(organization, { ...current, document: change(current.document) }),
			discard: () => drafts.write(organization, null)
		}
	};
}

export type OrganizationDraft = NonNullable<ReturnType<typeof useDraftOf>["draft"]>;

/** The document the pages are about: the draft, or an approved version that can only be read. */
interface OpenStatute {
	document: Draft;
	paths: StatutePaths;
	readOnly: boolean;
	update: (change: (document: Draft) => Draft) => void;
}

const OpenStatuteContext = createContext<OpenStatute | null>(null);

export const OpenStatuteProvider = OpenStatuteContext.Provider;

export function useOpenStatute(): OpenStatute {
	const statute = useContext(OpenStatuteContext);
	if (!statute) throw new Error("useOpenStatute needs an OpenStatuteProvider");
	return statute;
}
