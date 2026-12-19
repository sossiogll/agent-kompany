import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const shared = fileURLToPath(new URL("../src", import.meta.url));

export default defineConfig(({ command, mode }) => {
	const api = process.env.KOMPANY_API_URL;
	if (command === "serve" && mode !== "test" && !api)
		throw new Error("KOMPANY_API_URL is missing: the address of `kompany api`, as http://host:port");
	return {
		plugins: [react()],
		resolve: { alias: { "@shared": shared } },
		server: {
			port: 5174,
			strictPort: true,
			fs: { allow: [".."] },
			// The page and the API share an origin, as behind the proxy of an installation: the session cookie needs it.
			proxy: { "/api": { target: api, changeOrigin: true } }
		},
		preview: { port: 5174, strictPort: true },
		test: { environment: "happy-dom", include: ["tests/**/*.test.{ts,tsx}"] }
	};
});
