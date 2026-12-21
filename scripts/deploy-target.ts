/**
 * Deploy target resolution.
 *
 * Decides which environment a workflow run deploys to, and where its readiness
 * probe lives. Both answers are derived from committed configuration rather than
 * restated in workflow YAML, so the rules are testable and cannot drift from the
 * Worker they describe.
 *
 * Reads the filesystem only — no network, no credentials.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorker, WORKER_CONFIG } from "./worker-config";

export type DeployEnvironment = "staging" | "production";

/** The endpoint that verifies database connectivity, unlike `/health/live`. */
const READINESS_PATH = "/health/ready";

export type DeployTrigger = {
	/** GitHub event name, e.g. `push` or `workflow_dispatch`. */
	eventName: string;
	/** Full ref, e.g. `refs/heads/main` or `refs/tags/v1.2.3`. */
	ref: string;
	/** The `environment` input, present only on a manual dispatch. */
	input?: string;
};

/**
 * Returns the environment this trigger deploys to, or `null` when it deploys
 * nothing. Production is reachable only from a version tag or an explicit
 * manual dispatch — never from a branch push, whatever the branch is called.
 */
export function resolveDeployEnvironment(trigger: DeployTrigger): DeployEnvironment | null {
	const { eventName, ref, input } = trigger;

	if (eventName === "workflow_dispatch") return isDeployEnvironment(input) ? input : null;

	if (eventName !== "push") return null;
	if (ref === "refs/heads/main") return "staging";
	// Only a version tag promotes. Matching on the `refs/tags/` prefix — never on
	// the bare name — is what keeps a branch called `v1.2.3` out of production.
	if (/^refs\/tags\/v\d+\.\d+\.\d+/.test(ref)) return "production";
	return null;
}

function isDeployEnvironment(value: string | undefined): value is DeployEnvironment {
	return value === "staging" || value === "production";
}

/**
 * The name the Worker deploys under in an environment. A readiness gate needs it
 * to address a specific version: the `Cloudflare-Workers-Version-Overrides`
 * header is keyed by Worker name.
 */
export async function resolveWorkerName(
	root: string,
	environment: DeployEnvironment,
): Promise<string | null> {
	return (await loadWorker(join(root, WORKER_CONFIG), environment)).name ?? null;
}

/**
 * Returns the readiness URL for an environment, or `null` when the Worker binds
 * no custom domain there — which is the state a fresh template ships in, its
 * domains commented out. A caller that cannot resolve a URL cannot gate a
 * rollout, and must refuse to promote rather than promote unwatched.
 */
export async function resolveReadinessUrl(
	root: string,
	environment: DeployEnvironment,
): Promise<string | null> {
	const { domains = [] } = await loadWorker(join(root, WORKER_CONFIG), environment);
	// Only a custom domain names a whole host, so a `triggers.fetch()` route never
	// counts. Neither does a domain that serves previews alone.
	const [host] = domains.flatMap((domain) => {
		if (typeof domain === "string") return domain;
		return domain.production === false ? [] : domain.hostname;
	});
	return host ? `https://${host}${READINESS_PATH}` : null;
}

// ── CLI ──────────────────────────────────────────────────────────────
//
// Emits `key=value` lines for a workflow to append to $GITHUB_OUTPUT:
//
//   tsx scripts/deploy-target.ts --event push --ref "$GITHUB_REF" >> "$GITHUB_OUTPUT"

function readFlag(argv: string[], flag: string): string | undefined {
	const index = argv.indexOf(flag);
	return index === -1 ? undefined : argv[index + 1];
}

async function main(argv: string[]): Promise<void> {
	const root = readFlag(argv, "--root") ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const environment = resolveDeployEnvironment({
		eventName: readFlag(argv, "--event") ?? "",
		ref: readFlag(argv, "--ref") ?? "",
		input: readFlag(argv, "--input"),
	});

	if (!environment) {
		// Not an error: most runs of most workflows deploy nothing.
		console.log("environment=");
		console.log("readiness_url=");
		console.log("worker_name=");
		return;
	}

	const readinessUrl = await resolveReadinessUrl(root, environment);
	if (!readinessUrl) {
		console.error(
			`✗ ${environment} binds no custom domain, so its rollout cannot be gated on a readiness probe.\n` +
				`  Add "domains" to the "${environment}" case of ${WORKER_CONFIG} —\n` +
				"  `pnpm run init-project` prompts for it. Refusing to deploy a version nobody can watch.",
		);
		process.exit(1);
	}

	console.log(`environment=${environment}`);
	console.log(`readiness_url=${readinessUrl}`);
	console.log(`worker_name=${(await resolveWorkerName(root, environment)) ?? ""}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((error: unknown) => {
		console.error(error);
		process.exit(1);
	});
}
