import { resolve } from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject } from "vitest/config";

// The Worker suite runs inside workerd, not Node, so tests reach the same
// bindings the deployed Worker does — the rate limiter is enforced by the
// platform rather than by a stub returning whatever a test author chose.
// Bindings come from cloudflare.config.ts, evaluated in Vitest's own mode,
// `test`, which is the `dev` configuration. Everything runs locally, with no
// credentials, no network and no container runtime.
export default defineProject({
	plugins: [cloudflareTest({ config: true })],
	resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
	test: {
		globals: true,
		include: ["src/**/*.test.ts"],
	},
});
