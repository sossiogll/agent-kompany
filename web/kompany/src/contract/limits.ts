/**
 * The sizes the contract publishes, shown while a text is being written. The core is who refuses: here they only count,
 * and `tests/limits.test.ts` fails when they are not the contract's.
 */
export const LIMITS = {
	mission: 4000,
	role: 4000,
	goals: 12,
	goalTitle: 120,
	goalDescription: 1000
} as const;
