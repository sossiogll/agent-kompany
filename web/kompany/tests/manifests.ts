import type { Schema } from "../src/contract/client";

/** A valid manifest; `changes` replace whole fields. */
export function manifest(changes: Partial<Schema<"ExtensionManifest">> = {}): Schema<"ExtensionManifest"> {
	return {
		schema: 1,
		name: "github",
		version: "1.2.0",
		image: `ghcr.io/example/github@sha256:${"a".repeat(64)}`,
		transport: "stdio",
		command: ["/server/github", "stdio"],
		env: { GITHUB_HOST: "https://github.com" },
		egress: [
			{
				origin: "https://api.github.com",
				credential: { name: "token", header: "Authorization", prefix: "Bearer " }
			}
		],
		limits: { timeout_seconds: 20, max_response_bytes: 262144 },
		tools: [
			{
				name: "get_issue",
				effect: "read",
				audience: "agent",
				description: "Reads an issue",
				input_schema: {
					type: "object",
					properties: { repository: { type: "string" }, number: { type: "integer" } }
				}
			},
			{
				name: "count_open_issues",
				effect: "read",
				audience: "agent",
				description: "Counts the open issues",
				input_schema: { type: "object", properties: { repository: { type: "string" } } }
			}
		],
		...changes
	};
}

export const registered = (found = manifest()): Schema<"RegisteredExtension"> => ({
	manifest: found,
	content_hash: "f".repeat(64),
	registered_at: "2026-12-19T10:00:00Z"
});
