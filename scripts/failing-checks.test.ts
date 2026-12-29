import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
	scripts: Record<"knip" | "lint:ci", string>;
};

const projects: string[] = [];

// A project of its own per case: the probes other tests write into this repository would fail a
// check of the whole tree, and a probe here would fail theirs.
function project(files: Record<string, string>): string {
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "failing-checks-"));
	projects.push(dir);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

afterEach(() => {
	for (const dir of projects.splice(0)) rmSync(dir, { recursive: true });
});

/** Runs a script of the root package.json as pnpm would, in another folder. */
function runScript(name: keyof typeof scripts, cwd: string): { status: number; output: string } {
	const { status, stdout, stderr } = spawnSync(scripts[name], {
		cwd,
		shell: true,
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...process.env,
			PATH: [join(ROOT, "node_modules/.bin"), process.env.PATH].join(delimiter),
		},
	});
	return { status: status ?? -1, output: stripVTControlCharacters(stdout + stderr) };
}

describe("pnpm run knip", () => {
	const knipProject = (workspace: object): string =>
		project({
			"package.json": JSON.stringify({ name: "probe", main: "index.js" }),
			"index.js": "export const probe = 1;\n",
			"knip.json": JSON.stringify({ workspaces: { ".": workspace } }),
		});

	it("fails on an exception that nothing needs, and names it", () => {
		const { status, output } = runScript("knip", knipProject({ ignoreBinaries: ["jq"] }));
		expect(output).toContain("jq");
		expect(status).toBe(1);
	});

	it("passes without one", () => {
		expect(runScript("knip", knipProject({}))).toMatchObject({ status: 0 });
	});
});

describe("pnpm run lint:ci", () => {
	// The repository's own Biome config, so the rule levels are the ones it sets.
	const lintProject = (source: string): string => {
		const dir = project({ "apps/data-service/src/probe.ts": source });
		for (const path of ["biome.json", ".biome-plugins", ".gitignore"]) {
			cpSync(join(ROOT, path), join(dir, path), { recursive: true });
		}
		return dir;
	};

	it.each([
		[
			"a biome-ignore that suppresses nothing",
			"// biome-ignore lint/suspicious/noExplicitAny: probe\nexport const a = 1;\n",
			"suppressions/unused",
		],
		[
			"a violation of a rule set to `warn`",
			"export const first = (list: string[]): string => list[0]!;\n",
			"lint/style/noNonNullAssertion",
		],
	])("fails on %s", (_case, source, category) => {
		const { status, output } = runScript("lint:ci", lintProject(source));
		expect(output).toContain(category);
		// A warning, not an error: only the option in the script makes it fail.
		expect(output).toContain("Found 1 warning.");
		expect(output).not.toMatch(/Found \d+ error/);
		expect(status).toBe(1);
	});

	it("passes without a warning", () => {
		expect(runScript("lint:ci", lintProject("export const a = 1;\n"))).toMatchObject({ status: 0 });
	});
});
