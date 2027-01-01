import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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
	if?: string;
	env?: Record<string, string>;
	run?: string;
	uses?: string;
	with?: Record<string, string | boolean>;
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

	it("runs every check in the job `suite`, in one order", () => {
		expect((ci.jobs.suite.steps as WorkflowStep[]).map((step) => step.name)).toEqual([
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
		expect(collectRunCommands({ jobs: { suite: ci.jobs.suite } })).toEqual([
			"pnpm install --frozen-lockfile",
			"pnpm peers check",
			"pnpm run lint:ci",
			"pnpm run types",
			`pnpm run test:${expression("matrix.part")}`,
			"pnpm run check:docs",
			"pnpm run knip",
		]);
	});

	it.each(["suite", "new-project"])(
		"splits the job `%s` in two, and lets both halves finish",
		(job) => {
			expect(ci.jobs[job].strategy).toEqual({
				"fail-fast": false,
				matrix: { part: ["packages", "tooling"] },
			});
			// Each half tests its own part; whatever else has a condition runs in `tooling`, once.
			for (const step of ci.jobs[job].steps as WorkflowStep[]) {
				expect([undefined, "matrix.part == 'tooling'"]).toContain(step.if);
				if (step.name === "Test") expect(step.if).toBeUndefined();
			}
		},
	);

	it("runs every test file in one half, and in one only", async () => {
		const dir = mkdtempSync(join(realpathSync(tmpdir()), "ci-halves-"));
		// This process's own Vitest variables would reach the ones started here.
		const env = Object.fromEntries(
			Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
		);
		const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
		const filesOf = async (script: string): Promise<string[]> => {
			const output = join(dir, `${script.replace(":", "-")}.json`);
			const list = scripts[script].replace(
				/^vitest run/,
				`vitest list --filesOnly --json=${output}`,
			);
			await promisify(execFile)("pnpm", ["exec", "sh", "-c", list], {
				cwd: ROOT,
				env,
				timeout: 60_000,
				killSignal: "SIGKILL",
			});
			return JSON.parse(readFileSync(output, "utf8")).map((entry: { file: string }) => entry.file);
		};
		try {
			const [all = [], packages = [], tooling = []] = await Promise.all(
				["test", "test:packages", "test:tooling"].map(filesOf),
			);
			expect(packages).not.toEqual([]);
			expect(tooling).not.toEqual([]);
			expect([...packages, ...tooling].sort()).toEqual(all.sort());
		} finally {
			rmSync(dir, { recursive: true });
		}
	}, 70_000);

	it("runs the job `suite` always: release.yml alone decides to skip the checks", () => {
		expect(ci.jobs.suite.if).toBeUndefined();
		expect(ci.jobs.suite.needs).toBeUndefined();
		expect(ci.jobs["new-project"].needs).toBeUndefined();
	});

	it("ends in the job `checks`, which always runs and waits for every other job", () => {
		const { checks, ...others } = ci.jobs;
		expect(checks.name).toBe("Checks");
		expect(checks.if).toBe("always()");
		expect([...checks.needs].sort()).toEqual(Object.keys(others).sort());
		expect(checks["continue-on-error"]).toBeUndefined();
	});

	describe("the verdict of the job `checks`", () => {
		const steps: WorkflowStep[] = ci.jobs.checks.steps;
		const verdict = steps.findIndex((step) => step.name === "Every job did what it had to");

		/** Runs the step as the runner does, for these results of the two jobs. */
		const passes = (SUITE: string, NEW_PROJECT: string, IS_TEMPLATE: boolean): boolean =>
			spawnSync("bash", ["-e", "-c", steps[verdict]?.run ?? "exit 2"], {
				env: { PATH: process.env.PATH, SUITE, NEW_PROJECT, IS_TEMPLATE: String(IS_TEMPLATE) },
				timeout: 10_000,
				killSignal: "SIGKILL",
			}).status === 0;

		it("reads the results of the two jobs and the repository", () => {
			expect(steps[verdict]?.env).toEqual({
				SUITE: expression("needs.suite.result"),
				NEW_PROJECT: expression("needs.new-project.result"),
				IS_TEMPLATE: expression("github.repository == 'auditmos/hono-on-cf'"),
			});
		});

		it("passes when both jobs succeeded", () => {
			expect(passes("success", "success", true)).toBe(true);
			expect(passes("success", "success", false)).toBe(true);
		});

		it("lets a project skip the job `New project`, and the template not", () => {
			expect(passes("success", "skipped", false)).toBe(true);
			expect(passes("success", "skipped", true)).toBe(false);
		});

		it.each(["failure", "cancelled", "skipped", ""])("fails when `suite` ended as %j", (result) => {
			expect(passes(result, "success", true)).toBe(false);
			expect(passes(result, "success", false)).toBe(false);
			expect(passes(result, "skipped", false)).toBe(false);
		});

		it.each(["failure", "cancelled", ""])("fails when `new-project` ended as %j", (result) => {
			expect(passes("success", result, true)).toBe(false);
			expect(passes("success", result, false)).toBe(false);
		});

		it("comes before the run names its tree, which needs it to have passed", () => {
			expect(steps.slice(verdict).map((step) => step.name)).toEqual([
				"Every job did what it had to",
				"Read the tested tree",
				`Tested tree ${expression("steps.tree.outputs.sha")}`,
			]);
			// A condition such as always() would name the tree of a run that failed.
			for (const step of steps.slice(verdict)) expect(step.if).toBeUndefined();
		});
	});

	it("checks the template as a new project too, in this repository alone", () => {
		expect(ci.jobs["new-project"].name).toBe(`New project (${expression("matrix.part")})`);
		expect(ci.jobs["new-project"].if).toBe("github.repository == 'auditmos/hono-on-cf'");
		expect(collectRunCommands({ jobs: { project: ci.jobs["new-project"] } }).slice(0, 2)).toEqual([
			"pnpm install --frozen-lockfile",
			"printf 'my-app\\nexample.com\\n' | pnpm run init-project",
		]);
	});

	// The job `suite` is the reference: a check added there and not here fails.
	it("runs on the new project every check that the job `suite` runs, in the same order", () => {
		const stepsAfter = (job: string, name: string): WorkflowStep[] => {
			const steps: WorkflowStep[] = ci.jobs[job].steps;
			const index = steps.findIndex((step) => step.name === name);
			expect(index).toBeGreaterThan(-1);
			return steps.slice(index + 1);
		};
		const checks = stepsAfter("suite", "Install dependencies");
		expect(checks).not.toEqual([]);
		expect(stepsAfter("new-project", "Initialize the project")).toEqual(checks);
	});

	it("only reads the repository, and needs no secret, so a credential-less clone stays green", () => {
		expect(ci.permissions).toEqual({ contents: "read" });
		expect(raw).not.toContain("secrets.");
	});
});

describe("workflows that push nothing through git", () => {
	it.each(["ci.yml", "release.yml"])("%s leaves no token in its checkout", (file) => {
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
	const semanticRelease = steps.findIndex((step) => step.run === "npx semantic-release");

	it("runs on a push to main and nothing else", () => {
		expect(release.on).toEqual({ push: { branches: ["main"] } });
	});

	it("calls the CI workflow instead of duplicating its steps", () => {
		expect(release.jobs.ci).toMatchObject({
			name: "CI",
			uses: "./.github/workflows/ci.yml",
		});
		expect(release.jobs.ci.permissions).toEqual({ contents: "read" });
		const commands = collectRunCommands(release);
		for (const check of ["lint:ci", "types", "test", "check:docs", "knip"]) {
			expect(commands).not.toContain(`pnpm run ${check}`);
		}
	});

	it("releases only what passed those checks", () => {
		// Its condition, with the skip that counts as passed: scripts/tested-tree.test.ts.
		expect(release.jobs.release.needs).toContain("ci");
		expect(release.jobs.release.if).toContain("needs.ci.result == 'success'");
		expect(semanticRelease).toBeGreaterThan(0);
	});

	it("ends with the release: it starts no workflow, and could not", () => {
		expect(semanticRelease).toBe(steps.length - 1);
		expect(collectRunCommands(release).join("\n")).not.toContain("gh workflow");
		expect(release.permissions).toEqual({
			contents: "write",
			issues: "write",
			"pull-requests": "write",
		});
		expect(release.jobs.release.permissions).toBeUndefined();
	});
});

// Deploys are scripts a person runs (docs/decisions/deploy-scripts.md).
describe("no workflow deploys", () => {
	type Job = { uses?: string; steps?: WorkflowStep[] };

	// Names the tools, not the ways to spell a deploy with them: no workflow has another
	// use for `cf`, Wrangler or Cloudflare's API. A name that only contains `cf`
	// (`hono-on-cf`, the `cf-typegen` script) is none of them.
	const DEPLOYS = /\bdeploy|wrangler|cloudflare|(?<![\w-])cf(?![\w-])/i;

	/** Everything the workflow executes that deploys, or could: commands, actions, called workflows. */
	function deploysIn(workflow: { jobs?: Record<string, Job> }): string[] {
		return Object.values(workflow.jobs ?? {})
			.flatMap((job) => [job.uses, ...(job.steps ?? []).flatMap((step) => [step.run, step.uses])])
			.filter((executed) => executed !== undefined)
			.filter((executed) => DEPLOYS.test(executed));
	}

	it.each(readdirSync(WORKFLOWS_DIR))("%s runs no deploy", (file) => {
		expect(deploysIn(readWorkflow(file))).toEqual([]);
	});

	const HOSTS: Array<[string, () => { jobs: Record<string, Job> }]> = [
		["a new workflow", () => ({ jobs: {} })],
		["release.yml", () => readWorkflow("release.yml")],
		["ci.yml", () => readWorkflow("ci.yml")],
	];

	describe.each(HOSTS)("in %s", (_host, workflow) => {
		it.each([
			"pnpm run deploy:staging:data-service",
			"pnpm --filter data-service run deploy:production",
			"pnpm --filter data-service exec cf deploy --mode staging",
			"pnpm exec cf --mode staging deploy",
			"cd apps/data-service\nnode_modules/.bin/cf --mode=staging \\\n  deploy",
			"npx cf@latest deploy --mode staging",
			"pnpm exec cf workers versions create --prebuilt",
			"pnpm exec cf workers deployments create",
			"npx wrangler deploy",
			"npx wrangler versions upload",
			"curl -X PUT https://api.cloudflare.com/client/v4/accounts/a/workers/scripts/b",
			"gh workflow run deploy-api.yml --ref main",
		])("a step that runs %j is reported", (run) => {
			const { jobs } = workflow();
			expect(deploysIn({ jobs: { ...jobs, added: { steps: [{ run }] } } })).toEqual([run]);
			for (const job of Object.values(jobs)) {
				if (!job.steps) continue;
				job.steps.push({ run });
				expect(deploysIn({ jobs })).toEqual([run]);
				job.steps.pop();
			}
		});

		it.each(["cloudflare/wrangler-action@v3", "cloudflare/pages-action@v1", "acme/deploy@v1"])(
			"a step or a job that uses %s is reported",
			(uses) => {
				const { jobs } = workflow();
				expect(deploysIn({ jobs: { ...jobs, added: { steps: [{ uses }] } } })).toEqual([uses]);
				expect(deploysIn({ jobs: { ...jobs, added: { uses } } })).toEqual([uses]);
			},
		);

		it.each(["echo hello", "pnpm run types", "pnpm run --filter data-service cf-typegen"])(
			"a step that runs %j is not",
			(run) => {
				const { jobs } = workflow();
				expect(deploysIn({ jobs: { ...jobs, added: { steps: [{ run }] } } })).toEqual([]);
			},
		);
	});

	// A workflow names a script, not what is in it, so a deploy has to show in the name.
	it.each(["package.json", "apps/data-service/package.json", "packages/data-ops/package.json"])(
		"only a deploy:* script of %s deploys",
		(manifest) => {
			const scripts: Record<string, string> = JSON.parse(
				readFileSync(join(ROOT, manifest), "utf8"),
			).scripts;
			const hidden = Object.entries(scripts).filter(
				([name, command]) => !name.startsWith("deploy:") && /\bdeploy|wrangler/.test(command),
			);
			expect(hidden).toEqual([]);
		},
	);
});
