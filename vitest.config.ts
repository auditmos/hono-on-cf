import { configDefaults, defineConfig } from "vitest/config";

const LINT_PROBES = "scripts/biome-plugins.test.ts";

export default defineConfig({
	test: {
		projects: [
			"packages/data-ops",
			"apps/data-service",
			{
				test: {
					name: "repo-tooling",
					include: ["scripts/**/*.test.ts"],
					exclude: [...configDefaults.exclude, LINT_PROBES],
				},
			},
			{
				// Its probes are files written into apps/ and scripts/ and removed again. Tests that read
				// that tree (tsc over data-service, doc-drift's walk) fail on a probe that vanishes mid-read,
				// so the probes run after every other test has finished.
				test: {
					name: "lint-probes",
					include: [LINT_PROBES],
					sequence: { groupOrder: 1 },
				},
			},
		],
	},
});
