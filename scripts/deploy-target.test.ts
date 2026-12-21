import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDeployEnvironment, resolveReadinessUrl, resolveWorkerName } from "./deploy-target";

const ROOT = join(import.meta.dirname, "..");
const DEPLOY_TARGET = join(ROOT, "scripts/deploy-target.ts");

const fixtures: string[] = [];

afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

/** A repository whose Worker config returns only the `worker` given, for whichever mode is asked. */
function makeFixture(workers: Partial<Record<"staging" | "production", object>>): string {
	const root = mkdtempSync(join(tmpdir(), "deploy-target-"));
	fixtures.push(root);
	const app = join(root, "apps/data-service");
	mkdirSync(app, { recursive: true });
	writeFileSync(join(app, "package.json"), JSON.stringify({ type: "module" }), "utf8");
	writeFileSync(
		join(app, "cloudflare.config.ts"),
		`const workers = ${JSON.stringify(workers)};
export default ({ mode }: { mode: string }) => ({ worker: workers[mode] });
`,
		"utf8",
	);
	return root;
}

describe("resolveDeployEnvironment", () => {
	it("sends a push to main to staging", () => {
		expect(resolveDeployEnvironment({ eventName: "push", ref: "refs/heads/main" })).toBe("staging");
	});

	it("sends a version tag to production", () => {
		expect(resolveDeployEnvironment({ eventName: "push", ref: "refs/tags/v1.2.3" })).toBe(
			"production",
		);
	});

	it("honours an explicit manual dispatch", () => {
		expect(
			resolveDeployEnvironment({
				eventName: "workflow_dispatch",
				ref: "refs/heads/main",
				input: "production",
			}),
		).toBe("production");
		expect(
			resolveDeployEnvironment({
				eventName: "workflow_dispatch",
				ref: "refs/heads/main",
				input: "staging",
			}),
		).toBe("staging");
	});

	it("never reaches production from a branch push, whatever the branch is called", () => {
		const branches = [
			"refs/heads/main",
			"refs/heads/production",
			"refs/heads/v1.2.3",
			"refs/heads/release/production",
			"refs/heads/feature/x",
		];
		for (const ref of branches) {
			expect(resolveDeployEnvironment({ eventName: "push", ref })).not.toBe("production");
		}
	});

	it("deploys nothing from a ref it does not recognise", () => {
		expect(resolveDeployEnvironment({ eventName: "push", ref: "refs/heads/feature/x" })).toBeNull();
		expect(resolveDeployEnvironment({ eventName: "push", ref: "refs/tags/nightly" })).toBeNull();
		expect(
			resolveDeployEnvironment({ eventName: "pull_request", ref: "refs/heads/main" }),
		).toBeNull();
	});

	it("refuses a dispatch input that names no known environment", () => {
		expect(
			resolveDeployEnvironment({
				eventName: "workflow_dispatch",
				ref: "refs/heads/main",
				input: "prod",
			}),
		).toBeNull();
	});
});

describe("resolveReadinessUrl", () => {
	it("probes the environment's custom domain, not its liveness endpoint", async () => {
		const root = makeFixture({ staging: { domains: ["api-staging.example.com"] } });
		expect(await resolveReadinessUrl(root, "staging")).toBe(
			"https://api-staging.example.com/health/ready",
		);
	});

	it("reads the environment asked for, not the first one", async () => {
		const root = makeFixture({
			staging: { domains: ["api-staging.example.com"] },
			production: { domains: [{ hostname: "api.example.com" }] },
		});
		expect(await resolveReadinessUrl(root, "production")).toBe(
			"https://api.example.com/health/ready",
		);
	});

	it("resolves nothing for an environment that binds no domain", async () => {
		// The template ships its domains commented out, so there is nothing to
		// probe. A deploy must refuse to promote rather than promote unwatched.
		const root = makeFixture({ staging: { name: "svc-staging" } });
		expect(await resolveReadinessUrl(root, "staging")).toBeNull();
	});

	it("ignores a route, and a domain that serves only previews", async () => {
		const root = makeFixture({
			staging: {
				triggers: [{ type: "fetch", pattern: "api-staging.example.com/*", zone: "example.com" }],
				domains: [{ hostname: "previews.example.com", production: false }],
			},
		});
		expect(await resolveReadinessUrl(root, "staging")).toBeNull();
	});
});

describe("deploy-target CLI", () => {
	function run(args: string[], cwd = ROOT): { stdout: string; stderr: string; status: number } {
		const result = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [DEPLOY_TARGET, ...args], {
			cwd,
			encoding: "utf8",
			// A deliberately bare environment: no credentials, no tokens, no proxy.
			env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
		});
		return { stdout: result.stdout, stderr: result.stderr, status: result.status ?? -1 };
	}

	it("emits the resolved environment as workflow output", () => {
		const root = makeFixture({
			staging: { name: "svc-staging", domains: ["api-staging.example.com"] },
		});
		const { stdout, status } = run(["--event", "push", "--ref", "refs/heads/main", "--root", root]);
		expect(status).toBe(0);
		expect(stdout.trim().split("\n")).toEqual([
			"environment=staging",
			"readiness_url=https://api-staging.example.com/health/ready",
			"worker_name=svc-staging",
		]);
	});

	it("reports that nothing deploys rather than guessing", () => {
		const { stdout, status } = run(["--event", "push", "--ref", "refs/heads/topic"]);
		expect(status).toBe(0);
		expect(stdout).toContain("environment=");
		expect(stdout).not.toMatch(/environment=(staging|production)/);
	});

	it("refuses to deploy an environment it cannot probe", () => {
		// Credentials are configured — this is a real deployment — but no custom
		// domain is bound, so no readiness gate is possible. Fail before uploading
		// anything rather than promote a version nobody is watching.
		const root = makeFixture({ staging: { name: "svc-staging" } });
		const { stderr, status } = run(["--event", "push", "--ref", "refs/heads/main", "--root", root]);
		expect(status).not.toBe(0);
		expect(stderr).toContain("no custom domain");
		expect(stderr).toContain("init-project");
	});
});

describe("resolveWorkerName", () => {
	it("reads the environment's deployed Worker name", async () => {
		const root = makeFixture({ staging: { name: "svc-staging" }, production: { name: "svc" } });
		expect(await resolveWorkerName(root, "staging")).toBe("svc-staging");
		expect(await resolveWorkerName(root, "production")).toBe("svc");
	});

	it("gives each environment of this repository's own Worker a name of its own", async () => {
		// Two environments under one name would overwrite each other's deploys.
		const staging = await resolveWorkerName(ROOT, "staging");
		const production = await resolveWorkerName(ROOT, "production");
		expect(staging).toBeTruthy();
		expect(production).toBeTruthy();
		expect(staging).not.toBe(production);
	});

	it("resolves nothing for an environment that names no Worker", async () => {
		expect(await resolveWorkerName(makeFixture({ staging: {} }), "staging")).toBeNull();
	});
});
