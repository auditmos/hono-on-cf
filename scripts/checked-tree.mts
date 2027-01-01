/**
 * Decides, for .github/workflows/ci.yml, whether the checks of a push may be skipped, and whether
 * a run passed. Why, and what counts as proof: docs/decisions/ci-speed.md.
 *
 *   node scripts/checked-tree.mts find      writes `checked_run=<id>` when CI has passed on exactly
 *                                          the files checked out, `checked_run=` otherwise
 *   node scripts/checked-tree.mts verdict   exits 1 unless every job in NEEDS did what it had to
 *   node scripts/checked-tree.mts name      prints the name of the artifact that proves this tree
 *
 * It runs before anything is installed, on the runner's own Node: no dependency, no import of
 * another file here.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CI_WORKFLOW = ".github/workflows/ci.yml";

type Artifact = {
	name: string;
	expired: boolean;
	workflow_run: { id: number; repository_id: number; head_repository_id: number } | null;
};

type WorkflowRun = {
	id: number;
	path: string;
	event: string;
	status: string;
	conclusion: string | null;
	head_sha: string;
	head_commit: { tree_id: string } | null;
};

/** Reads one path of GitHub's REST API, relative to the repository. */
export type Api = (path: string) => unknown;

/** The artifact a passed run leaves, named after the git tree it checked. */
export const artifactName = (tree: string): string => `checks-passed-${tree}`;

const passed = (run: WorkflowRun): boolean =>
	run.status === "completed" && run.conclusion === "success";

/**
 * True when no CI run of this commit failed or is still going. A pull request into a branch with a
 * rewritten ci.yml runs that ci.yml, and the API does not say so; the run of the pull request into
 * main is then in this list beside it, and has to have passed as well.
 */
function everyRunPassed(commit: string, api: Api): boolean {
	const { total_count, workflow_runs } = api(
		`actions/workflows/ci.yml/runs?head_sha=${commit}&per_page=100`,
	) as { total_count: number; workflow_runs: WorkflowRun[] };
	return (
		workflow_runs.length > 0 && workflow_runs.length === total_count && workflow_runs.every(passed)
	);
}

/** The run that passed CI on exactly this tree, if there is one. Throws when GitHub cannot say. */
export function findCheckedRun(tree: string, api: Api): number | undefined {
	if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new TypeError(`not a git tree: ${tree}`);
	const name = artifactName(tree);
	const { artifacts } = api(`actions/artifacts?name=${name}&per_page=100`) as {
		artifacts: Artifact[];
	};
	for (const artifact of artifacts) {
		const source = artifact.workflow_run;
		if (artifact.name !== name || artifact.expired || !source) continue;
		// A fork's pull request can rewrite ci.yml and name an artifact as it likes.
		if (source.head_repository_id !== source.repository_id) continue;
		const run = api(`actions/runs/${source.id}`) as WorkflowRun;
		if (
			run.path === CI_WORKFLOW &&
			run.event === "pull_request" &&
			passed(run) &&
			// The run names its artifact itself, so the branch has to have this very tree too.
			run.head_commit?.tree_id === tree &&
			everyRunPassed(run.head_sha, api)
		) {
			return run.id;
		}
	}
	return undefined;
}

/** The `needs` context of the job that decides. */
export type Needs = Record<string, { result: string; outputs?: Record<string, string> }>;

/** What is wrong with a run, one line per job; empty when it passed. */
export function problems(needs: Needs, { isTemplate }: { isTemplate: boolean }): string[] {
	const { plan, ...jobs } = needs;
	if (!plan || !jobs.suite || !jobs["new-project"]) return ["NEEDS lacks a job of ci.yml"];
	const alreadyChecked = plan.result === "success" && Boolean(plan.outputs?.checked_run);
	return Object.entries(jobs).flatMap(([job, { result }]) => {
		if (result === "success") return [];
		const maySkip = alreadyChecked || (job === "new-project" && !isTemplate);
		if (result === "skipped" && maySkip) return [];
		return [`${job}: ${result}`];
	});
}

function checkedOutTree(): string {
	return execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
}

const githubApi: Api = (path) =>
	JSON.parse(
		execFileSync("gh", ["api", `repos/${process.env.GH_REPO}/${path}`], {
			encoding: "utf8",
			timeout: 30_000,
			killSignal: "SIGKILL",
			maxBuffer: 16 * 1024 * 1024,
		}),
	);

/** Any doubt, a failed request included, means the full checks. */
function find(): void {
	let run: number | undefined;
	try {
		const tree = checkedOutTree();
		run = findCheckedRun(tree, githubApi);
		console.log(
			run
				? `Tree ${tree} passed CI in run ${run}.`
				: `No passed run for tree ${tree}: full checks.`,
		);
	} catch (error) {
		console.log(`::warning::Could not look for a passed run, so full checks: ${error}`);
	}
	const output = `checked_run=${run ?? ""}\n`;
	if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
	else console.log(output.trim());
}

function verdict(): void {
	const needs = JSON.parse(process.env.NEEDS ?? "{}") as Needs;
	const found = problems(needs, { isTemplate: process.env.IS_TEMPLATE === "true" });
	for (const problem of found) console.error(`✗ ${problem}`);
	if (found.length > 0) process.exitCode = 1;
	else console.log("✓ Every check passed, here or in the run named by the job `Plan`.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const command = process.argv[2];
	if (command === "find") find();
	else if (command === "verdict") verdict();
	else if (command === "name") console.log(artifactName(checkedOutTree()));
	else {
		console.error("Usage: node scripts/checked-tree.mts find | verdict | name");
		process.exitCode = 1;
	}
}
