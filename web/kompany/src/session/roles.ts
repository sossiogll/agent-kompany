const LABELS: Record<string, string> = { owner: "Proprietario" };

/** The name of a role; one this client does not know yet is shown as the core calls it. */
export const roleLabel = (role: string) => LABELS[role] ?? role;
