/** The addresses of the pages: the only place that writes them. */
export const ROUTES = {
	home: "/",
	signIn: "/entra",
	setup: "/crea-proprietario",
	account: "/account",
	organizations: "/organizzazioni",
	newOrganization: "/organizzazioni/nuova",
	extensions: "/estensioni",
	registerExtension: "/estensioni/nuova",
	extension: "/estensioni/:extension/:version",
	organization: "/o/:organizationId",
	deployment: "/o/:organizationId/in-funzione",
	statute: "/o/:organizationId/statuto",
	versions: "/o/:organizationId/statuto/versioni",
	version: "/o/:organizationId/statuto/versioni/:version"
} as const;

export const extensionPath = (name: string, version: string) =>
	`/estensioni/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;

export const organizationPath = (id: string) => `/o/${encodeURIComponent(id)}`;

export const deploymentPath = (organization: string) => `${organizationPath(organization)}/in-funzione`;

/** The parts of a statute, under the address of the draft or of an approved version. */
const PARTS = { goals: "obiettivi", phases: "fasi", agents: "agenti", tools: "strumenti" } as const;

export const PART_ROUTES = { ...PARTS, agent: `${PARTS.agents}/:agentId` } as const;

const partsUnder = (general: string) => ({
	general,
	goals: `${general}/${PARTS.goals}`,
	phases: `${general}/${PARTS.phases}`,
	agents: `${general}/${PARTS.agents}`,
	agent: (id: string) => `${general}/${PARTS.agents}/${encodeURIComponent(id)}`,
	tools: `${general}/${PARTS.tools}`
});

export type StatutePaths = ReturnType<typeof partsUnder>;

export const statutePaths = (organization: string) => partsUnder(`${organizationPath(organization)}/statuto`);

export const versionsPath = (organization: string) => `${organizationPath(organization)}/statuto/versioni`;

export const versionPaths = (organization: string, version: number) =>
	partsUnder(`${versionsPath(organization)}/${version}`);
