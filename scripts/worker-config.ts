/**
 * Reads a Worker's `cloudflare.config.ts`.
 *
 * The file is code, not data, so it is evaluated rather than parsed: what comes
 * back is the configuration `cf` would build with for the same mode.
 */

import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The Worker's configuration file, relative to the repository root. */
export const WORKER_CONFIG = join("apps", "data-service", "cloudflare.config.ts");

/** Every environment. Each one's name is also the `--mode` that selects it. */
export const ENVIRONMENTS = ["dev", "staging", "production"] as const;

export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * The file that holds an environment's secrets on a developer's machine, relative to the
 * repository root. Never committed; the example it is copied from is, as `<file>.example`.
 */
export function secretsFile(environment: Environment): string {
	const suffix = environment === "dev" ? "" : `.${environment}`;
	return join(dirname(WORKER_CONFIG), `.dev.vars${suffix}`);
}

/** The parts of a Worker's configuration the repository's scripts and tests read. */
export type WorkerSettings = {
	name?: string;
	compatibilityDate?: string;
	compatibilityFlags?: string[];
	domains?: Array<string | { hostname: string; production?: boolean }>;
	placement?: { mode?: string };
	env?: Record<string, { type: string; value?: unknown }>;
	triggers?: Array<{ type: string }>;
};

type Config = { worker?: WorkerSettings };
type ConfigExport = Config | ((context: { mode: string; isPreview: boolean }) => Config);

/** The Worker the config file declares for an environment. Throws what the file throws. */
export async function loadWorker(file: string, environment: Environment): Promise<WorkerSettings> {
	const { default: config } = (await import(pathToFileURL(file).href)) as { default: ConfigExport };
	const resolved =
		typeof config === "function" ? config({ mode: environment, isPreview: false }) : config;
	return (await resolved).worker ?? {};
}
