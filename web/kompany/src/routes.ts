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
	organization: "/o/:organizationId"
} as const;

export const extensionPath = (name: string, version: string) =>
	`/estensioni/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;

export const organizationPath = (id: string) => `/o/${encodeURIComponent(id)}`;
