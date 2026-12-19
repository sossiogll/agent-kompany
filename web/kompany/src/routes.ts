/** The addresses of the pages: the only place that writes them. */
export const ROUTES = {
	home: "/",
	signIn: "/entra",
	setup: "/crea-proprietario",
	account: "/account",
	organizations: "/organizzazioni",
	newOrganization: "/organizzazioni/nuova",
	organization: "/o/:organizationId"
} as const;

export const organizationPath = (id: string) => `/o/${encodeURIComponent(id)}`;
