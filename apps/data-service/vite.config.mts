import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

/**
 * Every deploy builds first, and a build that names no mode runs as `production`.
 * Only the command line tells that from `--mode production` (`cf` passes the flag on,
 * and only when it was given one), so nothing is built for production unless
 * someone typed it.
 */
const requireMode: Plugin = {
	name: "require-mode",
	apply: "build",
	config(_config, { mode }) {
		const named = /--mode[= ]production(?: |$)/.test(process.argv.join(" "));
		if (mode === "production" && !named) {
			throw new Error("Name the environment to build for: --mode dev, staging or production.");
		}
	},
};

/**
 * Warns, by name and never by value, about what passes silently in the secrets file of
 * this run: a key the config does not declare, and a secret left empty. An environment's
 * first deploy builds and then uploads both. A declared secret missing from the file
 * needs no warning here: the Cloudflare plugin gives one, and that deploy fails.
 */
const localSecrets: Plugin = {
	name: "local-secrets",
	async buildStart() {
		const { command, envDir, logger, mode, root } = this.environment.config;
		if (envDir === false) return;
		// The mode's own file replaces `.dev.vars`, which no build uploads.
		const candidates = [`.dev.vars.${mode}`, ...(command === "serve" ? [".dev.vars"] : [])];
		const file = candidates.find((name) => existsSync(join(envDir, name)));
		if (!file) return;

		const values = parseEnv(readFileSync(join(envDir, file), "utf8"));
		// The dev server restarts in this process when the config changes; without the
		// query, Node would answer with the module it loaded the first time.
		const config = pathToFileURL(join(root, "cloudflare.config.ts"));
		const { default: workerConfig } = await import(`${config.href}?t=${Date.now()}`);
		const env: Record<string, { type: string }> = workerConfig({ mode, isPreview: false }).worker
			.env;
		const undeclared = Object.keys(values).filter((name) => !Object.hasOwn(env, name));
		const empty = Object.keys(env).filter(
			(name) => env[name]?.type === "secret" && values[name] === "",
		);
		if (undeclared.length > 0) {
			logger.warn(`Not declared in cloudflare.config.ts, but in ${file}: ${undeclared.join(", ")}`);
		}
		if (empty.length > 0) logger.warn(`Secrets left empty in ${file}: ${empty.join(", ")}`);
	},
};

export default defineConfig({
	// The dev server does not read the `@/` alias from tsconfig.json unless told to.
	resolve: { tsconfigPaths: true },
	server: {
		// portless (`pnpm dev:portless`) hands the port to use over in PORT.
		port: Number(process.env.PORT) || 8788,
		strictPort: true,
		// Vite's own CORS accepts every localhost origin and answers preflights itself,
		// which would hide the Worker's answer (`src/hono/middleware/cors.ts`).
		cors: false,
	},
	plugins: [
		requireMode,
		localSecrets,
		// `pnpm run cf-typegen` writes the committed `worker-configuration.d.ts`. A
		// second copy generated on every dev start would declare the same globals twice.
		cloudflare({ types: { generate: false } }),
	],
});
