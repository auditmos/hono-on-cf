import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENVIRONMENTS, loadWorker, WORKER_CONFIG } from "./worker-config";

const ROOT = join(import.meta.dirname, "..");

function read(relPath: string): string {
	return readFileSync(join(ROOT, relPath), "utf8");
}

describe("no dead scheduled-handler surface", () => {
	it("the scheduled/ directory no longer exists", () => {
		expect(existsSync(join(ROOT, "apps/data-service/src/scheduled"))).toBe(false);
	});

	it("the entrypoint declares no scheduled export", () => {
		const entrypoint = read("apps/data-service/src/index.ts");
		expect(entrypoint).not.toMatch(/scheduled/i);
	});

	it.each(ENVIRONMENTS)("%s declares no trigger", async (environment) => {
		const { triggers } = await loadWorker(join(ROOT, WORKER_CONFIG), environment);
		expect(triggers ?? []).toEqual([]);
	});
});

describe("no trace of the superseded deploy pipeline", () => {
	// Patterns, because the test below allows no file to spell these names out.
	it.each([
		["workflow", ".github/workflows", /^deploy\.ya?ml$/],
		["script", "scripts", /^deploy[-]target\./],
	])("its %s no longer exists", (_part, directory, name) => {
		expect(readdirSync(join(ROOT, directory)).filter((file) => name.test(file))).toEqual([]);
	});

	it("nothing outside the history and the decisions names a part of it", () => {
		// The brackets keep this pattern from matching itself.
		const pattern = "deploy[.]yml|deploy[-]target|canar[y]|readiness gat[e]";
		const history = [":!CHANGELOG.md", ":!plans", ":!docs/decisions"];
		const { status, stdout } = spawnSync(
			"git",
			["grep", "--untracked", "-nE", pattern, "--", ".", ...history],
			{ cwd: ROOT, encoding: "utf8" },
		);
		expect(stdout).toBe("");
		// 1 is "no match"; anything else is a grep that did not run.
		expect(status).toBe(1);
	});
});

describe("knip exclusions reference only paths that exist", () => {
	const knipConfig = JSON.parse(read("knip.json"));

	it("every ignore glob resolves to a real directory", () => {
		for (const [workspace, config] of Object.entries(knipConfig.workspaces ?? {})) {
			for (const pattern of (config as { ignore?: string[] }).ignore ?? []) {
				const base = pattern.replace(/\/?\*+$/, "");
				const candidate = join(ROOT, workspace, base);
				expect(
					existsSync(candidate),
					`${workspace}: ignore pattern "${pattern}" (${candidate})`,
				).toBe(true);
			}
		}
	});
});

describe("no JSX configuration in the data-service Worker", () => {
	it("tsconfig.json declares no jsx option", () => {
		const tsconfig = read("apps/data-service/tsconfig.json");
		expect(tsconfig).not.toMatch(/"jsx"/);
	});
});

describe("no empty submodule file", () => {
	it(".gitmodules is gone", () => {
		expect(existsSync(join(ROOT, ".gitmodules"))).toBe(false);
	});
});

describe("pinned Node version", () => {
	it(".node-version pins one exact release of Node 24, the oldest major portless runs on", () => {
		// A bare major is an alias: it moves the runtime under a green build.
		expect(read(".node-version")).toMatch(/^24\.\d+\.\d+\n$/);
		expect(existsSync(join(ROOT, ".nvmrc")), "a second pin would drift from the first").toBe(false);
	});

	it.each(["package.json", "apps/data-service/package.json", "packages/data-ops/package.json"])(
		"%s types that same major",
		(file) => {
			expect(JSON.parse(read(file)).devDependencies["@types/node"]).toMatch(/^\^24(\.|$)/);
		},
	);

	it.each(["ci.yml", "release.yml", "deps-update.yml", "compat-date.yml", "deps-report.yml"])(
		"every setup-node step of %s reads the pinned version",
		(workflow) => {
			const content = read(`.github/workflows/${workflow}`);
			const setups = content.match(/uses: actions\/setup-node@/g) ?? [];
			expect(setups.length).toBeGreaterThan(0);
			expect(content.match(/node-version-file: \.node-version\n/g) ?? []).toHaveLength(
				setups.length,
			);
			expect(content).not.toMatch(/^\s*node-version:/m);
		},
	);

	// taze 21 bumps `.node-version` along with the dependencies unless it gets
	// `--no-node-version`. taze 19 never reads the file, and rejects the flag.
	it.each(["deps:update", "deps:major:update"])("%s leaves the pin where it is", (script) => {
		const { scripts, devDependencies } = JSON.parse(read("package.json"));
		const tazeMajor = Number(/\d+/.exec(devDependencies.taze)?.[0]);
		expect(/\s--no-node-version\b/.test(scripts[script])).toBe(tazeMajor >= 21);
	});
});

describe("declared license metadata matches the shipped LICENSE file", () => {
	const licenseFile = read("LICENSE");
	const isMit = /^MIT License/.test(licenseFile);

	it("the shipped LICENSE file is MIT", () => {
		expect(isMit).toBe(true);
	});

	it("every package.json declares the same license", () => {
		for (const pkg of [
			"package.json",
			"apps/data-service/package.json",
			"packages/data-ops/package.json",
		]) {
			const { license } = JSON.parse(read(pkg));
			expect(license, `${pkg} license field`).toBe("MIT");
		}
	});
});
