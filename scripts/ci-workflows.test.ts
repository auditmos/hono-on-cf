import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const WORKFLOWS_DIR = join(ROOT, ".github", "workflows");

// biome-ignore lint/suspicious/noExplicitAny: raw parsed workflow YAML, shape varies by file
function readWorkflow(name: string): any {
	return load(readFileSync(join(WORKFLOWS_DIR, name), "utf8"));
}

/** A GitHub Actions expression, as a workflow file spells it. */
function expression(body: string): string {
	return `\${{ ${body} }}`;
}

function collectRunCommands(workflow: {
	jobs?: Record<string, { steps?: Array<{ run?: string }> }>;
}): string[] {
	const commands: string[] = [];
	for (const job of Object.values(workflow.jobs ?? {})) {
		for (const step of job.steps ?? []) {
			if (step.run) commands.push(step.run);
		}
	}
	return commands;
}

type WorkflowStep = {
	name?: string;
	id?: string;
	if?: string;
	run?: string;
	uses?: string;
	with?: Record<string, string | boolean>;
	env?: Record<string, string>;
};

function collectSteps(workflow: {
	jobs?: Record<string, { steps?: WorkflowStep[] }>;
}): WorkflowStep[] {
	return Object.values(workflow.jobs ?? {}).flatMap((job) => job.steps ?? []);
}

// One file holds the checks, under the names all five templates share: workflow
// `CI`, job `checks` / `Checks`. A branch protection rule or a bot that names
// one of them works in every repository.
describe("CI workflow", () => {
	const ci = readWorkflow("ci.yml");
	const raw = readFileSync(join(WORKFLOWS_DIR, "ci.yml"), "utf8");

	it("runs on a pull request, on a dispatch and when release.yml calls it", () => {
		expect(ci.name).toBe("CI");
		expect(Object.keys(ci.on).sort()).toEqual([
			"pull_request",
			"workflow_call",
			"workflow_dispatch",
		]);
	});

	it("can be started on a branch, which is how the bots' pull requests get their checks", () => {
		// A dispatched run has no pull request number to group by.
		expect(ci.concurrency.group).toContain("github.event.pull_request.number || github.ref");
	});

	it("never cancels the checks of a release", () => {
		expect(ci.concurrency["cancel-in-progress"]).toBe(expression("github.event_name != 'push'"));
	});

	it("runs every check in the job `checks`, in one order", () => {
		expect(ci.jobs.checks.name).toBe("Checks");
		expect((ci.jobs.checks.steps as WorkflowStep[]).map((step) => step.name)).toEqual([
			"Checkout",
			"Setup pnpm",
			"Setup Node.js",
			"Install dependencies",
			"Peer dependencies",
			"Lint",
			"Type check",
			"Test",
			"Documentation truth",
			"Knip",
		]);
		expect(collectRunCommands({ jobs: { checks: ci.jobs.checks } })).toEqual([
			"pnpm install --frozen-lockfile",
			"pnpm peers check",
			"pnpm run lint:ci",
			"pnpm run types",
			"pnpm run test",
			"pnpm run check:docs",
			"pnpm run knip",
		]);
	});

	it("checks the template as a new project too, in this repository alone", () => {
		expect(ci.jobs["new-project"].name).toBe("New project");
		expect(ci.jobs["new-project"].if).toBe("github.repository == 'auditmos/hono-on-cf'");
		expect(collectRunCommands({ jobs: { project: ci.jobs["new-project"] } })).toEqual([
			"pnpm install --frozen-lockfile",
			"printf 'my-app\\nexample.com\\n' | pnpm run init-project",
			"pnpm exec tsx scripts/deploy-target.ts --environment staging",
			"pnpm run lint:ci",
			"pnpm run types",
			"pnpm run test",
		]);
	});

	it("only reads the repository, and needs no secret, so a credential-less clone stays green", () => {
		expect(ci.permissions).toEqual({ contents: "read" });
		expect(raw).not.toContain("secrets.");
	});
});

describe("workflows that push nothing through git", () => {
	it.each(["ci.yml", "release.yml", "deploy.yml"])("%s leaves no token in its checkout", (file) => {
		// semantic-release pushes with the token in its own environment.
		const checkouts = collectSteps(readWorkflow(file)).filter((step) =>
			step.uses?.startsWith("actions/checkout@"),
		);
		expect(checkouts.length).toBeGreaterThan(0);
		for (const checkout of checkouts) {
			expect(checkout.with?.["persist-credentials"]).toBe(false);
		}
	});
});

// The weekly job checks nothing itself. A check that failed there ended the job
// before the pull request existed, so the bump reached nobody. The pull request
// always opens, and the CI workflow runs on its branch, where a failure is a
// red check on a diff. The same job runs in all five templates.
describe("dependency bump workflow", () => {
	const workflow = readWorkflow("deps-update.yml");
	const raw = readFileSync(join(WORKFLOWS_DIR, "deps-update.yml"), "utf8");
	const steps = collectSteps(workflow);
	const runs = steps.flatMap((step) => (step.run ? [step.run] : []));
	const open = steps.findIndex((step) => step.uses?.startsWith("peter-evans/create-pull-request"));
	const indexOfRun = (fragment: string): number =>
		steps.findIndex((step) => step.run?.includes(fragment));

	it("bumps, resolves the lockfile, then syncs what follows the bumped packages", () => {
		expect(runs.slice(0, 4)).toEqual([
			"pnpm install --frozen-lockfile",
			"pnpm run deps:update",
			"pnpm install --no-frozen-lockfile",
			"pnpm run --if-present deps:sync",
		]);
		expect(open).toBeGreaterThan(indexOfRun("deps:sync"));
	});

	// The bump installs releases nobody has reviewed, and their install scripts run.
	it("gives the job that installs packages no token that can write", () => {
		const [bump = "", openPr = ""] = raw.split(/^ {2}open-pr:$/m);
		expect(bump).toMatch(/^permissions:\n {2}contents: read$/m);
		expect(bump).toContain("persist-credentials: false");
		expect(bump).not.toMatch(/^\s*[\w-]+:\s*write/m);
		expect(bump).not.toContain("secrets.");
		expect(openPr).toMatch(/^ {6}contents: write$/m);
		expect(openPr).not.toMatch(/uses: (pnpm\/|actions\/setup-node)|run: (pnpm|npm|npx|node)\b/);
	});

	it("runs no check that could stop the pull request from opening", () => {
		const before = steps.slice(0, open).map((step) => step.run ?? "");
		for (const gate of [
			"pnpm run lint:ci",
			"pnpm run types",
			"pnpm run test",
			"pnpm run knip",
			"pnpm run check:docs",
		]) {
			expect(before).not.toContain(gate);
		}
	});

	it("opens the pull request as github-actions[bot], so CODEOWNERS requests the review", () => {
		// A personal token would make its owner the author, and GitHub requests
		// no review from the author: that request is the email.
		expect(steps[open]?.with?.token).toMatch(/^\$\{\{ secrets\.GITHUB_TOKEN \}\}$/);
		expect(raw).not.toMatch(/secrets\.(?!GITHUB_TOKEN\b)\w+/);
		expect(readFileSync(join(ROOT, ".github", "CODEOWNERS"), "utf8")).toMatch(/^\*\s+@\S+/m);
	});

	it("starts the CI workflow on its branch once the pull request is open", () => {
		// GitHub parks the `pull_request` run of a GITHUB_TOKEN pull request
		// until someone approves it. A dispatched run needs no approval.
		const dispatch = indexOfRun("gh workflow run ci.yml --ref chore/deps-update");
		expect(dispatch).toBeGreaterThan(open);
		expect(workflow.jobs["open-pr"].permissions?.actions).toBe("write");
	});

	it("comments on a pull request it updated, so the owner hears of it again", () => {
		const comment = steps[indexOfRun("gh pr comment")];
		expect(comment?.if).toBe("steps.pr.outputs.pull-request-operation == 'updated'");
	});

	it("is scheduled weekly, off the top of the hour", () => {
		// GitHub delays scheduled runs the most at minute 0.
		const [minute, , , , weekday] = String(workflow.on.schedule[0].cron).split(" ");
		expect(minute).not.toBe("0");
		expect(weekday).toBe("1");
	});
});

describe("release workflow", () => {
	const release = readWorkflow("release.yml");
	const steps = (release.jobs.release.steps ?? []) as WorkflowStep[];
	const indexOfStep = (name: string): number => steps.findIndex((step) => step.name === name);
	const semanticRelease = steps.findIndex((step) => step.run === "npx semantic-release");

	it("runs on a push to main and nothing else", () => {
		expect(release.on).toEqual({ push: { branches: ["main"] } });
	});

	it("calls the CI workflow instead of duplicating its steps", () => {
		expect(release.jobs.ci).toEqual({
			name: "CI",
			uses: "./.github/workflows/ci.yml",
			permissions: { contents: "read" },
		});
		const commands = collectRunCommands(release);
		for (const check of ["lint:ci", "types", "test", "check:docs", "knip"]) {
			expect(commands).not.toContain(`pnpm run ${check}`);
		}
	});

	it("releases only what passed those checks", () => {
		expect(release.jobs.release.needs).toBe("ci");
		expect(semanticRelease).toBeGreaterThan(0);
	});

	// A tag semantic-release pushes with GITHUB_TOKEN starts no workflow, so a
	// `push: tags` trigger on deploy.yml never fired. A dispatch is the one event
	// that token may raise.
	it("may start a workflow, which is how the deploys begin", () => {
		expect(release.permissions?.actions).toBe("write");
	});

	// The template is never deployed; a project made from it is.
	const NOT_THE_TEMPLATE = "github.repository != 'auditmos/hono-on-cf'";

	it("starts the staging deploy from main on every run, once the release step is through", () => {
		const staging = indexOfStep("Start the staging deploy");
		expect(staging).toBeGreaterThan(semanticRelease);
		expect(steps[staging]?.if).toBe(NOT_THE_TEMPLATE);
		expect(steps[staging]?.run).toBe(
			"gh workflow run deploy.yml --ref main -f environment=staging",
		);
		expect(steps[staging]?.env?.GH_TOKEN).toBe(expression("secrets.GITHUB_TOKEN"));
	});

	it("starts the production deploy from the new tag, and only when this run cut a release", () => {
		const released = steps.findIndex((step) => step.id === "released");
		const production = indexOfStep("Start the production deploy");
		expect(released).toBeGreaterThan(semanticRelease);
		expect(production).toBeGreaterThan(released);
		expect(steps[production]?.if).toBe(`${NOT_THE_TEMPLATE} && steps.released.outputs.tag != ''`);
		expect(steps[production]?.env?.RELEASE_TAG).toBe(expression("steps.released.outputs.tag"));
		expect(steps[production]?.run).toBe(
			'gh workflow run deploy.yml --ref "$RELEASE_TAG" -f environment=production',
		);
	});

	/** Runs the step's own script where HEAD carries the tags given, and returns its `tag` output. */
	function releasedTag(tags: string[]): string | undefined {
		const repo = mkdtempSync(join(tmpdir(), "released-tag-"));
		const output = join(repo, "github-output");
		// Neither the machine's git settings nor its hooks reach this repository.
		const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
		const run = (command: string, args: string[]): void => {
			execFileSync(command, args, { cwd: repo, env: { ...env, GITHUB_OUTPUT: output } });
		};
		try {
			run("git", ["init", "--quiet"]);
			run("git", [
				...["-c", "user.name=test", "-c", "user.email=test@example.com"],
				...["commit", "--quiet", "--allow-empty", "--message", "chore(release): 1.2.3"],
			]);
			for (const tag of tags) run("git", ["tag", tag]);
			run("bash", ["-e", "-c", steps.find((step) => step.id === "released")?.run ?? "exit 1"]);
			return readFileSync(output, "utf8").match(/^tag=(.*)$/m)?.[1];
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	}

	it("takes a version tag on HEAD, and nothing else, for a release this run cut", () => {
		expect(releasedTag([])).toBe("");
		expect(releasedTag(["nightly", "v1.2.3-rc.1", "v1.2"])).toBe("");
		expect(releasedTag(["nightly", "v1.2.3"])).toBe("v1.2.3");
	});
});

describe("deploy workflow", () => {
	const deploy = readWorkflow("deploy.yml");
	const raw = readFileSync(join(WORKFLOWS_DIR, "deploy.yml"), "utf8");
	const jobs = (deploy.jobs ?? {}) as Record<
		string,
		{
			name?: string;
			if?: string;
			needs?: string | string[];
			environment?: string;
			steps?: WorkflowStep[];
		}
	>;

	it("starts from a dispatch that names its environment, never from a push or a tag", () => {
		expect(Object.keys(deploy.on)).toEqual(["workflow_dispatch"]);
		const choice = deploy.on.workflow_dispatch.inputs.environment;
		expect(choice.required).toBe(true);
		expect(choice.type).toBe("choice");
		expect(choice.options).toEqual(["staging", "production"]);
	});

	it("runs one deploy per environment at a time, and cancels none mid-rollout", () => {
		expect(deploy.concurrency).toEqual({
			group: `deploy-${expression("inputs.environment")}`,
			"cancel-in-progress": false,
		});
	});

	it("reads the environment's Worker name and probe from the tested resolver, not from YAML", () => {
		const target = (jobs.guard?.steps ?? []).find((step) => step.id === "target");
		expect(target?.env?.DEPLOY_ENV).toBe(expression("inputs.environment"));
		expect(target?.run).toContain(
			'pnpm exec tsx scripts/deploy-target.ts --environment "$DEPLOY_ENV" >> "$GITHUB_OUTPUT"',
		);
		// An input spliced into a shell line is a script injection.
		expect(collectRunCommands(deploy).join("\n")).not.toContain("${{");
	});

	it("checks for deployment credentials before doing anything else", () => {
		const guard = jobs.guard?.steps ?? [];
		const credentialStep = guard.findIndex((step) => step.id === "credentials");
		expect(credentialStep).toBe(1); // after checkout, before everything else
		expect(guard[credentialStep]?.env).toMatchObject({
			CLOUDFLARE_API_TOKEN: expect.stringContaining("secrets.CLOUDFLARE_API_TOKEN"),
			CLOUDFLARE_ACCOUNT_ID: expect.stringContaining("secrets.CLOUDFLARE_ACCOUNT_ID"),
		});
	});

	it("skips with a notice naming the exact secrets to add", () => {
		expect(raw).toMatch(/::notice::[^\n]*CLOUDFLARE_API_TOKEN/);
		expect(raw).toMatch(/::notice::[^\n]*CLOUDFLARE_ACCOUNT_ID/);
	});

	it("reports green on a clone with no credentials", () => {
		// Skipping is not failing: every step past the guard is conditional, and
		// the guard itself never exits non-zero for an absent secret.
		const guard = jobs.guard?.steps ?? [];
		for (const step of guard.slice(2)) {
			expect(step.if ?? "").toContain("steps.credentials.outputs.configured == 'true'");
		}
		expect(jobs.deploy?.if).toContain("needs.guard.outputs.configured == 'true'");
	});

	it("deploys the environment the dispatch named, under that environment's protection rules", () => {
		expect(jobs.deploy?.needs).toContain("guard");
		expect(jobs.deploy?.environment).toBe(expression("inputs.environment"));
		// A skipped job shows an expression in its name unevaluated, so the run's
		// title names the environment and the job's name holds none.
		expect(deploy["run-name"]).toBe(`Deploy ${expression("inputs.environment")}`);
		expect(jobs.deploy?.name).toBe("Deploy");
	});
});

describe("deploy workflow rolls out gradually behind a readiness gate", () => {
	const deploy = readWorkflow("deploy.yml");
	const steps = ((deploy.jobs?.deploy?.steps ?? []) as WorkflowStep[]).filter((step) => step.run);
	const named = (fragment: string): number =>
		steps.findIndex((step) => (step.name ?? "").toLowerCase().includes(fragment));
	const script = steps.map((step) => step.run).join("\n");

	it("uploads a version instead of replacing the running one", () => {
		expect(script).toContain("cf workers versions create --prebuilt \\\n");
		// `cf deploy` replaces production in place, whichever way it is invoked.
		expect(script).not.toMatch(/\b(?:cf|cloudflare|wrangler) deploy(?![a-z])/);
	});

	it("builds for the environment the dispatch named, and uploads that same build", () => {
		expect(script.match(/cf build/g)).toHaveLength(1);
		expect(script).toContain('cf build --mode "$DEPLOY_ENV"');
		expect(deploy.jobs?.deploy?.env?.DEPLOY_ENV).toBe(expression("inputs.environment"));
		for (const upload of script.match(/versions create[^\n]*/g) ?? []) {
			expect(upload).toContain("--prebuilt");
		}
	});

	it("proves the bundle builds before uploading anything", () => {
		expect(script).toContain("--dry-run");
		expect(named("dry run")).toBeLessThan(named("upload"));
	});

	it("sends a fraction of traffic to the new version before all of it", () => {
		// A canary share must precede the full share, or the rollout is a
		// replace-in-place wearing a different command.
		expect(steps[named("canary")]?.run).toContain('--argjson share "$CANARY_PERCENTAGE"');
		expect(steps[named("promote")]?.run).toContain("version_id: $new, percentage: 100");
		expect(named("canary")).toBeLessThan(named("promote"));
	});

	it("leaves the rest of the canary's traffic on the version already serving", () => {
		// The API refuses a split that does not add up to 100.
		const canary = steps[named("canary")]?.run;
		expect(canary).toContain("{version_id: $previous, percentage: (100 - $share)}");
	});

	it("stops before uploading when it cannot tell what is serving", () => {
		const previous = steps[named("previous")]?.run ?? "";
		expect(previous).toMatch(/-z "\$previous"[\s\S]*exit 1/);
		expect(previous).toContain("'Enabling deploys' in README.md");
		expect(readFileSync(join(ROOT, "README.md"), "utf8")).toContain("### Enabling deploys");
	});

	it("gates promotion on the readiness probe, never the liveness one", () => {
		const gate = steps[named("readiness gate")];
		expect(gate?.run).toContain("READINESS_URL");
		expect(script).not.toContain("/health/live");
		// The resolver only ever builds a /health/ready URL, and the gate reads
		// the database status that endpoint alone reports.
		expect(gate?.run).toContain('"database":"connected"');
	});

	it("halts the rollout when the gate fails", () => {
		expect(named("readiness gate")).toBeGreaterThan(named("canary"));
		expect(named("readiness gate")).toBeLessThan(named("promote"));
		// The gate exits non-zero, which stops the job before promotion — a
		// `continue-on-error` here would silently promote a broken version.
		expect(steps[named("readiness gate")]?.["continue-on-error"]).toBeUndefined();
	});

	it("verifies the promoted version too, not just the canary", () => {
		expect(named("verify")).toBeGreaterThan(named("promote"));
	});

	it("rolls back to the version that was serving before this run", () => {
		const rollback = steps[named("roll back")];
		expect(rollback?.if).toContain("failure()");
		expect(rollback?.run).toContain("PREVIOUS_VERSION");
		expect(named("previous")).toBeLessThan(named("upload"));
	});
});

describe("the readiness gate probes the canary, not whatever answers", () => {
	const deploy = readWorkflow("deploy.yml");
	const steps = ((deploy.jobs?.deploy?.steps ?? []) as WorkflowStep[]).filter((step) => step.run);
	const gate = steps.find((step) => (step.name ?? "").toLowerCase().includes("readiness gate"));

	it("addresses the new version by id rather than sampling a traffic split", () => {
		// At a 10% split an unaddressed probe usually reaches the *old* version, so
		// a gate that just curls the domain mostly proves the old version works.
		// The version-override header pins the request to the version under test.
		expect(gate?.run).toContain("Cloudflare-Workers-Version-Overrides");
		expect(gate?.run).toContain("NEW_VERSION");
		expect(gate?.run).toContain("WORKER_NAME");
	});

	it("takes the Worker name from the resolver, not from a literal in YAML", () => {
		const guardSteps = (deploy.jobs?.guard?.steps ?? []) as WorkflowStep[];
		const target = guardSteps.find((step) => step.id === "target");
		expect(target).toBeDefined();
		expect(deploy.jobs?.guard?.outputs?.worker_name).toContain("steps.target.outputs.worker_name");
	});
});

describe("a failed readiness check says why", () => {
	const steps = collectSteps(readWorkflow("deploy.yml"));

	/** Runs a step's own shell script, as the runner would, against the URL given. */
	async function probe(step: string, url: string): Promise<{ status: number; log: string }> {
		const script = steps.find((candidate) => candidate.name === step)?.run ?? "";
		const child = spawn("bash", ["-e", "-c", script], {
			timeout: 30_000,
			killSignal: "SIGKILL",
			env: {
				...process.env,
				READINESS_URL: url,
				WORKER_NAME: "svc",
				NEW_VERSION: "v1",
				CANARY_PERCENTAGE: "10",
				GATE_ATTEMPTS: "1",
				GATE_INTERVAL_SECONDS: "0",
			},
		});
		const [stdout, stderr, [status]] = await Promise.all([
			text(child.stdout),
			text(child.stderr),
			once(child, "close"),
		]);
		return { status, log: stdout + stderr };
	}

	/** Serves one readiness answer for as long as `use` runs. */
	async function answering<T>(
		status: number,
		database: string,
		use: (url: string) => Promise<T>,
	): Promise<T> {
		const server = createServer((_request, response) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify({ database }));
		}).listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			return await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		} finally {
			server.close();
		}
	}

	describe.each(["Readiness gate", "Verify the promoted version"])("%s", (step) => {
		it("logs the status and the body of an unhealthy answer", async () => {
			const { status, log } = await answering(503, "disconnected", (url) => probe(step, url));
			expect(status).toBe(1);
			expect(log).toContain('{"database":"disconnected"}');
			expect(log).toContain("503");
		});

		it("logs why there was no answer at all", async () => {
			// Port 9 (discard) has nothing listening, so the connection is refused.
			const { status, log } = await probe(step, "http://127.0.0.1:9");
			expect(status).toBe(1);
			expect(log).toMatch(/curl: \(7\)/);
		});

		it("passes on a healthy answer, and only with a success status", async () => {
			expect((await answering(200, "connected", (url) => probe(step, url))).status).toBe(0);
			expect((await answering(500, "connected", (url) => probe(step, url))).status).toBe(1);
		});
	});
});
