import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Api, artifactName, findCheckedRun, type Needs, problems } from "./checked-tree.mts";

const ROOT = join(import.meta.dirname, "..");
const TREE = "a".repeat(40);
const OTHER_TREE = "b".repeat(40);
const REPOSITORY = 1;
const FORK = 2;

const artifact = (changes: object = {}) => ({
	name: artifactName(TREE),
	expired: false,
	workflow_run: { id: 10, repository_id: REPOSITORY, head_repository_id: REPOSITORY },
	...changes,
});

const passedRun = {
	id: 10,
	path: ".github/workflows/ci.yml",
	event: "pull_request",
	status: "completed",
	conclusion: "success",
	head_sha: "c".repeat(40),
	head_commit: { tree_id: TREE },
};

/**
 * GitHub with these artifacts, each run `passedRun` with the changes given for its id, and
 * `ofCommit` the CI runs of the commit.
 */
const github =
	(
		artifacts: object[],
		runs: Record<number, object> = {},
		ofCommit: object = { total_count: 1, workflow_runs: [passedRun] },
	): Api =>
	(path) => {
		if (path.startsWith("actions/artifacts?")) return { artifacts };
		if (path === `actions/workflows/ci.yml/runs?head_sha=${passedRun.head_sha}&per_page=100`) {
			return ofCommit;
		}
		const id = Number(/^actions\/runs\/(\d+)$/.exec(path)?.[1]);
		return { ...passedRun, id, ...runs[id] };
	};

describe("findCheckedRun", () => {
	it("finds the run that passed on the same tree", () => {
		expect(findCheckedRun(TREE, github([artifact()]))).toBe(10);
	});

	it("asks GitHub for that tree's artifact alone", () => {
		const paths: string[] = [];
		findCheckedRun(TREE, (path) => {
			paths.push(path);
			return github([])(path);
		});
		expect(paths).toEqual([`actions/artifacts?name=checks-passed-${TREE}&per_page=100`]);
	});

	// A pull request into a side branch runs that branch's ci.yml, which can claim anything.
	it.each<[string, object]>([
		["failed", { conclusion: "failure" }],
		["was cancelled", { conclusion: "cancelled" }],
		["waits for an approval", { conclusion: "action_required" }],
		["is still going", { status: "in_progress", conclusion: null }],
	])("finds nothing when another CI run of the same commit %s", (_case, changes) => {
		const other = { ...passedRun, id: 11, ...changes };
		const ofCommit = { total_count: 2, workflow_runs: [passedRun, other] };
		expect(findCheckedRun(TREE, github([artifact()], {}, ofCommit))).toBeUndefined();
	});

	it("finds nothing when it cannot see every CI run of the commit", () => {
		for (const ofCommit of [
			{ total_count: 101, workflow_runs: [passedRun] },
			{ total_count: 0, workflow_runs: [] },
		]) {
			expect(findCheckedRun(TREE, github([artifact()], {}, ofCommit))).toBeUndefined();
		}
	});

	it.each<[string, object[], Record<number, object>]>([
		["there is none", [], {}],
		["the tree is another one", [artifact({ name: artifactName(OTHER_TREE) })], {}],
		["the artifact has expired", [artifact({ expired: true })], {}],
		["the artifact names no run", [artifact({ workflow_run: null })], {}],
		[
			"it comes from a fork, which can rewrite the workflow",
			[
				artifact({
					workflow_run: { id: 10, repository_id: REPOSITORY, head_repository_id: FORK },
				}),
			],
			{},
		],
		["the run failed", [artifact()], { 10: { conclusion: "failure" } }],
		["the run was cancelled", [artifact()], { 10: { conclusion: "cancelled" } }],
		["the run has not finished", [artifact()], { 10: { status: "in_progress", conclusion: null } }],
		["another workflow made it", [artifact()], { 10: { path: ".github/workflows/x.yml" } }],
		[
			"the run's own commit has another tree",
			[artifact()],
			{ 10: { head_commit: { tree_id: OTHER_TREE } } },
		],
		["the run names no commit", [artifact()], { 10: { head_commit: null } }],
		["it ran on a push", [artifact()], { 10: { event: "push" } }],
		["it was started by hand or by a bot", [artifact()], { 10: { event: "workflow_dispatch" } }],
	])("finds nothing when %s", (_case, artifacts, runs) => {
		expect(findCheckedRun(TREE, github(artifacts, runs))).toBeUndefined();
	});

	it("goes on to the next run when one does not count", () => {
		const second = { id: 11, repository_id: REPOSITORY, head_repository_id: REPOSITORY };
		const api = github([artifact(), artifact({ workflow_run: second })], {
			10: { conclusion: "failure" },
		});
		expect(findCheckedRun(TREE, api)).toBe(11);
	});

	it.each(["", "HEAD", `${TREE}&x=1`])("refuses %j, which is no tree", (tree) => {
		expect(() => findCheckedRun(tree, github([artifact()]))).toThrow("not a git tree");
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
					GITHUB_OUTPUT: outputFile,
					...env,
				},
			},
		);
		return { status, log: stdout + stderr, stdout, output: readFileSync(outputFile, "utf8") };
	}

	const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
		cwd: ROOT,
		encoding: "utf8",
	}).trim();

	it("names the artifact after the tree that is checked out", () => {
		expect(run("name").stdout).toBe(`checks-passed-${tree}\n`);
	});

	it("writes the run that checked this tree", () => {
		const artifacts = JSON.stringify({ artifacts: [artifact({ name: artifactName(tree) })] });
		const passed = JSON.stringify({ ...passedRun, head_commit: { tree_id: tree } });
		const ofCommit = JSON.stringify({ total_count: 1, workflow_runs: [passedRun] });
		const gh = [
			'case "$2" in',
			`repos/acme/app/actions/artifacts*) echo '${artifacts}' ;;`,
			`repos/acme/app/actions/runs/10) echo '${passed}' ;;`,
			`repos/acme/app/actions/workflows/ci.yml/runs*) echo '${ofCommit}' ;;`,
			"*) exit 1 ;;",
			"esac",
		].join("\n");
		expect(run("find", { gh })).toMatchObject({ status: 0, output: "checked_run=10\n" });
	});

	it.each([
		["a request fails", "echo 'HTTP 403' >&2; exit 1"],
		["the answer is no JSON", "echo '<html>'"],
		["the answer has another shape", "echo '{}'"],
		["there is no run", `echo '{"artifacts":[]}'`],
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
