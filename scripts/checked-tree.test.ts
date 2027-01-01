import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Api, artifactName, findCheckedRun, type Needs, problems } from "./checked-tree.mts";

const ROOT = join(import.meta.dirname, "..");
const TREE = "a".repeat(40);
const OTHER_TREE = "b".repeat(40);
const COMMIT = "c".repeat(40);
const HEAD = "d".repeat(40);
const PUSH = { commit: COMMIT, tree: TREE, branch: "main" };
const REPOSITORY = { id: 1 };
const FORK = { id: 2 };

const mergedPull = {
	number: 7,
	merged_at: "2027-01-01T00:00:00Z",
	merge_commit_sha: COMMIT,
	base: { ref: "main", repo: REPOSITORY },
	head: { sha: HEAD, repo: REPOSITORY },
};

const passedRun = {
	id: 10,
	event: "pull_request",
	status: "completed",
	conclusion: "success",
	head_commit: { tree_id: TREE },
};

const proof = { name: artifactName(TREE), expired: false, workflow_run: { id: 10 } };

/** GitHub after a merge whose tree was checked, but for what is given. */
function github({
	pulls = [mergedPull] as object[],
	events = [{ event: "merged" }] as object[],
	runs = [passedRun] as object[],
	total = runs.length,
	artifacts = [proof] as object[],
} = {}): Api {
	const answers: Record<string, unknown> = {
		[`commits/${COMMIT}/pulls`]: pulls,
		"issues/7/events?per_page=100": events,
		[`actions/workflows/ci.yml/runs?head_sha=${HEAD}&per_page=100`]: {
			total_count: total,
			workflow_runs: runs,
		},
		[`actions/artifacts?name=${artifactName(TREE)}&per_page=100`]: { artifacts },
	};
	return (path) => answers[path] ?? expect.unreachable(`unexpected request: ${path}`);
}

describe("findCheckedRun", () => {
	it("finds the run that checked this tree for the merged pull request", () => {
		expect(findCheckedRun(PUSH, github())).toBe(10);
	});

	it.each<[string, object[]]>([
		["a push without a pull request", []],
		["a pull request that is not merged", [{ ...mergedPull, merged_at: null }]],
		["one merged as another commit", [{ ...mergedPull, merge_commit_sha: HEAD }]],
		["one into another branch", [{ ...mergedPull, base: { ref: "side", repo: REPOSITORY } }]],
		["one from a fork", [{ ...mergedPull, head: { sha: HEAD, repo: FORK } }]],
		["one whose fork is deleted", [{ ...mergedPull, head: { sha: HEAD, repo: null } }]],
	])("finds nothing for %s", (_case, pulls) => {
		expect(findCheckedRun(PUSH, github({ pulls }))).toBeUndefined();
	});

	it.each<[string, object]>([
		["failed", { conclusion: "failure" }],
		["was cancelled", { conclusion: "cancelled" }],
		["waits for an approval", { conclusion: "action_required" }],
		["is still going", { status: "in_progress", conclusion: null }],
	])("finds nothing when a run of the pull request's commit %s", (_case, changes) => {
		const other = { ...passedRun, id: 11, ...changes };
		// Alone, and beside one that passed: that one may be by a side branch's ci.yml.
		expect(findCheckedRun(PUSH, github({ runs: [{ ...passedRun, ...changes }] }))).toBeUndefined();
		expect(findCheckedRun(PUSH, github({ runs: [passedRun, other] }))).toBeUndefined();
	});

	// Opened into a side branch, it ran that branch's ci.yml, and the new base started no run.
	it.each(["base_ref_changed", "automatic_base_change_succeeded"])(
		"finds nothing for a pull request that was moved to main: %s",
		(event) => {
			const events = [{ event }, { event: "merged" }];
			expect(findCheckedRun(PUSH, github({ events }))).toBeUndefined();
		},
	);

	it("finds nothing when it may not see every event of the pull request", () => {
		const events = Array.from({ length: 100 }, () => ({ event: "labeled" }));
		expect(findCheckedRun(PUSH, github({ events }))).toBeUndefined();
	});

	it.each<[string, Parameters<typeof github>[0]]>([
		["the commit has no run", { runs: [] }],
		["GitHub does not list every run", { total: 101 }],
		["a bot or a person started the run", { runs: [{ ...passedRun, event: "workflow_dispatch" }] }],
		[
			"the pull request's tree is another one",
			{ runs: [{ ...passedRun, head_commit: { tree_id: OTHER_TREE } }] },
		],
		["the run names no commit", { runs: [{ ...passedRun, head_commit: null }] }],
		["the run tested another tree, main having moved", { artifacts: [] }],
		["the artifact has expired", { artifacts: [{ ...proof, expired: true }] }],
		[
			"the artifact is for another tree",
			{ artifacts: [{ ...proof, name: artifactName(OTHER_TREE) }] },
		],
		// A branch with a rewritten ci.yml can upload one under this name.
		[
			"another commit's run made the artifact",
			{ artifacts: [{ ...proof, workflow_run: { id: 99 } }] },
		],
		["the artifact names no run", { artifacts: [{ ...proof, workflow_run: null }] }],
	])("finds nothing when %s", (_case, answers) => {
		expect(findCheckedRun(PUSH, github(answers))).toBeUndefined();
	});

	it.each(["", "HEAD", `${TREE}&x=1`])("refuses %j, which is no git object", (id) => {
		expect(() => findCheckedRun({ ...PUSH, tree: id }, github())).toThrow("not a git object");
		expect(() => findCheckedRun({ ...PUSH, commit: id }, github())).toThrow("not a git object");
	});
});

describe("problems", () => {
	const needs = (plan: Needs[string], suite: string, newProject: string): Needs => ({
		plan,
		suite: { result: suite },
		"new-project": { result: newProject },
	});
	const notPlanned = { result: "skipped", outputs: {} };
	const unchecked = { result: "success", outputs: { checked_run: "" } };
	const checked = { result: "success", outputs: { checked_run: "10" } };
	const template = { isTemplate: true };
	const project = { isTemplate: false };

	it.each([
		["a pull request", notPlanned],
		["a push nobody checked", unchecked],
		["a push whose plan failed", { result: "failure", outputs: {} }],
	])("passes %s when every job succeeded", (_case, plan) => {
		expect(problems(needs(plan, "success", "success"), template)).toEqual([]);
	});

	it("passes a push whose tree was checked, with every job skipped", () => {
		expect(problems(needs(checked, "skipped", "skipped"), template)).toEqual([]);
	});

	it("lets a project skip the job `New project`, and the template not", () => {
		expect(problems(needs(notPlanned, "success", "skipped"), project)).toEqual([]);
		expect(problems(needs(notPlanned, "success", "skipped"), template)).toEqual([
			"new-project: skipped",
		]);
	});

	it.each([
		["a pull request", notPlanned],
		["a push nobody checked", unchecked],
		["a plan that failed after it wrote a run", { ...checked, result: "failure" }],
	])("fails %s whose suite was skipped", (_case, plan) => {
		expect(problems(needs(plan, "skipped", "success"), template)).toEqual(["suite: skipped"]);
	});

	it.each(["failure", "cancelled"])("fails on a job that ended in %s, even when checked", (end) => {
		for (const plan of [notPlanned, unchecked, checked]) {
			expect(problems(needs(plan, end, end), template)).toEqual([
				`suite: ${end}`,
				`new-project: ${end}`,
			]);
		}
	});

	it("fails when a job is missing from what it was given", () => {
		for (const job of ["plan", "suite", "new-project"]) {
			const { [job]: _missing, ...rest } = needs(notPlanned, "success", "success");
			expect(problems(rest, template)).toEqual(["NEEDS lacks a job of ci.yml"]);
		}
	});
});

describe("the command", () => {
	const folders: string[] = [];

	afterEach(() => {
		for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
	});

	/** Runs the script as ci.yml does, with `gh` a shell script of this body. */
	function run(command: string, { gh = "exit 1", env = {} } = {}) {
		const dir = mkdtempSync(join(realpathSync(tmpdir()), "checked-tree-"));
		folders.push(dir);
		writeFileSync(join(dir, "gh"), `#!/bin/sh\n${gh}\n`);
		chmodSync(join(dir, "gh"), 0o755);
		const outputFile = join(dir, "output");
		writeFileSync(outputFile, "");
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			[join(ROOT, "scripts/checked-tree.mts"), command],
			{
				cwd: ROOT,
				encoding: "utf8",
				timeout: 30_000,
				killSignal: "SIGKILL",
				env: {
					...process.env,
					PATH: [dir, process.env.PATH].join(delimiter),
					GH_REPO: "acme/app",
					GITHUB_REF_NAME: "main",
					GITHUB_OUTPUT: outputFile,
					...env,
				},
			},
		);
		return { status, log: stdout + stderr, stdout, output: readFileSync(outputFile, "utf8") };
	}

	const [tree = "", commit = ""] = execFileSync("git", ["rev-parse", "HEAD^{tree}", "HEAD"], {
		cwd: ROOT,
		encoding: "utf8",
	})
		.trim()
		.split("\n");

	it("names the artifact after the tree that is checked out", () => {
		expect(run("name").stdout).toBe(`checks-passed-${tree}\n`);
	});

	it("writes the run that checked this tree", () => {
		const answers = {
			[`commits/${commit}/pulls`]: [{ ...mergedPull, merge_commit_sha: commit }],
			"issues/7/events*": [{ event: "merged" }],
			"actions/workflows/ci.yml/runs*": {
				total_count: 1,
				workflow_runs: [{ ...passedRun, head_commit: { tree_id: tree } }],
			},
			"actions/artifacts*": { artifacts: [{ ...proof, name: artifactName(tree) }] },
		};
		const cases = Object.entries(answers).map(
			([path, answer]) => `repos/acme/app/${path}) echo '${JSON.stringify(answer)}' ;;`,
		);
		const gh = ['case "$2" in', ...cases, "*) exit 1 ;;", "esac"].join("\n");
		expect(run("find", { gh })).toMatchObject({ status: 0, output: "checked_run=10\n" });
	});

	it.each([
		["a request fails", "echo 'HTTP 403' >&2; exit 1"],
		["the answer is no JSON", "echo '<html>'"],
		["the answer has another shape", "echo '{}'"],
		["there is no pull request", "echo '[]'"],
	])("asks for the full checks, and does not fail, when %s", (_case, gh) => {
		expect(run("find", { gh })).toMatchObject({ status: 0, output: "checked_run=\n" });
	});

	it("turns the verdict into the exit code, and names the job", () => {
		const needs = { plan: { result: "skipped" }, suite: { result: "success" } };
		const passed = { ...needs, "new-project": { result: "success" } };
		const failed = { ...needs, "new-project": { result: "failure" } };
		const verdict = (value: object) =>
			run("verdict", { env: { NEEDS: JSON.stringify(value), IS_TEMPLATE: "true" } });
		expect(verdict(passed).status).toBe(0);
		expect(verdict(failed)).toMatchObject({ status: 1, log: "✗ new-project: failure\n" });
	});

	it.each(["verdict", "nonsense"])("fails on %j without what it needs", (command) => {
		expect(run(command).status).toBe(1);
	});
});
