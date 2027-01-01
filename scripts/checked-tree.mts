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

/** GitHub's events for a pull request moved to another base, by a person or by a deleted branch. */
const BASE_CHANGES = new Set(["base_ref_changed", "automatic_base_change_succeeded"]);
const PAGE = 100;

type PullRequest = {
	number: number;
	merged_at: string | null;
	merge_commit_sha: string | null;
	base: { ref: string; repo: { id: number } };
	head: { sha: string; repo: { id: number } | null };
};

type WorkflowRun = {
	id: number;
	event: string;
	status: string;
	conclusion: string | null;
	head_commit: { tree_id: string } | null;
};

type Artifact = { name: string; expired: boolean; workflow_run: { id: number } | null };

/** Reads one path of GitHub's REST API, relative to the repository. */
export type Api = (path: string) => unknown;

/** What was pushed: the commit, its git tree and the branch. */
export type Push = { commit: string; tree: string; branch: string };

/** The artifact a passed run leaves, named after the git tree it checked. */
export const artifactName = (tree: string): string => `checks-passed-${tree}`;

/**
 * The CI run that checked exactly this tree for the pull request merged as this commit, if there
 * is one. Throws when GitHub cannot say.
 *
 * It starts from the merged pull request, not from the artifact: a run names its artifact itself,
 * so a branch with a rewritten ci.yml could vouch for any tree.
 */
export function findCheckedRun({ commit, tree, branch }: Push, api: Api): number | undefined {
	for (const id of [commit, tree]) {
		if (!/^[0-9a-f]{40,64}$/.test(id)) throw new TypeError(`not a git object: ${id}`);
	}
	const pull = (api(`commits/${commit}/pulls`) as PullRequest[]).find(
		({ merged_at, merge_commit_sha, base, head }) =>
			merged_at !== null &&
			merge_commit_sha === commit &&
			base.ref === branch &&
			head.repo?.id === base.repo.id,
	);
	if (!pull) return undefined;

	// A new base starts no run, so the only one may be by the old base's ci.yml.
	const events = api(`issues/${pull.number}/events?per_page=${PAGE}`) as { event: string }[];
	if (events.length >= PAGE || events.some(({ event }) => BASE_CHANGES.has(event))) {
		return undefined;
	}

	// All of them: a pull request of the same commit into another branch has a run here too, by
	// that branch's ci.yml, and nothing tells the two apart.
	const { total_count, workflow_runs } = api(
		`actions/workflows/ci.yml/runs?head_sha=${pull.head.sha}&per_page=100`,
	) as { total_count: number; workflow_runs: WorkflowRun[] };
	const allPassed = workflow_runs.every(
		({ status, conclusion }) => status === "completed" && conclusion === "success",
	);
	if (!allPassed || workflow_runs.length !== total_count) return undefined;

	// The pull request's own tree, and the one its run tested, which is the merge with the branch.
	const name = artifactName(tree);
	const { artifacts } = api(`actions/artifacts?name=${name}&per_page=100`) as {
		artifacts: Artifact[];
	};
	return workflow_runs.find(
		(run) =>
			run.event === "pull_request" &&
			run.head_commit?.tree_id === tree &&
			artifacts.some(
				(artifact) =>
					artifact.name === name && !artifact.expired && artifact.workflow_run?.id === run.id,
			),
	)?.id;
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

const revision = (name: string): string =>
	execFileSync("git", ["rev-parse", name], { encoding: "utf8" }).trim();

const checkedOutTree = (): string => revision("HEAD^{tree}");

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
		const branch = process.env.GITHUB_REF_NAME ?? "";
		run = findCheckedRun({ commit: revision("HEAD"), tree, branch }, githubApi);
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
