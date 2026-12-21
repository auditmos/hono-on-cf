/**
 * Guards for the files that hold secrets on a developer's machine. CI never sees one, so
 * what can be checked there is everything around them: the committed examples, what git
 * and coding agents may touch, who reads which file, and the warnings they produce.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import viteConfig from "../apps/data-service/vite.config.mts";
import { ENVIRONMENTS, type Environment, secretsFile, WORKER_CONFIG } from "./worker-config";

const ROOT = join(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

/** Where `cf` finds its own credentials: the .env of the folder it runs in, never the root's. */
const CREDENTIALS = join(dirname(WORKER_CONFIG), ".env");
const FILES = [...ENVIRONMENTS.map(secretsFile), CREDENTIALS];
const EXAMPLES = FILES.map((file) => `${file}.example`);

const temporary: string[] = [];

afterEach(() => {
	for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temporaryDir(): string {
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "secret-files-"));
	temporary.push(dir);
	return dir;
}

describe("the committed examples", () => {
	it.each(["staging", "production"] as const)("carry no value for %s", (environment) => {
		// A placeholder there would be uploaded by the first deploy, and everyone knows it.
		const values = Object.values(parseEnv(read(`${secretsFile(environment)}.example`)));
		expect(values.filter((value) => value !== "")).toEqual([]);
	});

	it("name the two credentials cf reads, without a value", () => {
		// A token there overrides `cf auth login`, so a placeholder would break every command.
		expect(parseEnv(read(`${CREDENTIALS}.example`))).toEqual({
			CLOUDFLARE_ACCOUNT_ID: "",
			CLOUDFLARE_API_TOKEN: "",
		});
	});
});

describe("what git may commit", () => {
	const ignored = (file: string): boolean =>
		spawnSync("git", ["check-ignore", "--quiet", "--no-index", file], { cwd: ROOT }).status === 0;

	it.each([...FILES, `${secretsFile("dev")}.prod`, "packages/data-ops/.env.dev"])(
		"never %s",
		(file) => {
			expect(ignored(file)).toBe(true);
		},
	);

	// `cf migrate` appends its own `.dev.vars*` to .gitignore, which would hide them.
	it.each(EXAMPLES)("%s", (file) => {
		expect(ignored(file)).toBe(false);
	});
});

describe("what a coding agent may read", () => {
	// Claude Code reads its deny rules as gitignore patterns, so git can evaluate them.
	const denied = (file: string): boolean => {
		const { permissions } = JSON.parse(read(".claude/settings.json")) as {
			permissions: { deny: string[] };
		};
		const patterns = permissions.deny.flatMap((rule) => /^Read\((.+)\)$/.exec(rule)?.[1] ?? []);
		const dir = temporaryDir();
		execFileSync("git", ["init", "--quiet"], { cwd: dir });
		writeFileSync(join(dir, ".gitignore"), patterns.join("\n"));
		return spawnSync("git", ["check-ignore", "--quiet", file], { cwd: dir }).status === 0;
	};

	it.each([...FILES, "packages/data-ops/.env.dev", ".env"])("never %s", (file) => {
		expect(denied(file)).toBe(true);
	});

	it.each(EXAMPLES)("%s", (file) => {
		expect(denied(file)).toBe(false);
	});
});

describe("the db scripts", () => {
	const { scripts } = JSON.parse(read("packages/data-ops/package.json")) as {
		scripts: Record<string, string>;
	};
	const names = Object.keys(scripts).filter((name) => name.startsWith("db:"));

	it.each(names)("%s connects with its environment's secrets file", (name) => {
		// One file per environment, so a script and the Worker cannot use two databases.
		const environment = ENVIRONMENTS.find((candidate) => name.endsWith(`:${candidate}`)) ?? "dev";
		const file = /-f (\S+)/.exec(scripts[name] ?? "")?.[1] ?? "";
		expect(join("packages/data-ops", file)).toBe(secretsFile(environment));
	});
});

describe("the warnings of a dev server and a build", () => {
	type Hook = (this: { environment: { config: object } }) => Promise<void>;
	const plugin = (viteConfig.plugins ?? [])
		.flat()
		.find((candidate) => (candidate as { name?: string }).name === "local-secrets") as
		| { buildStart: Hook }
		| undefined;

	const COMPLETE = {
		DATABASE_HOST: "uniq-1",
		DATABASE_USERNAME: "uniq-2",
		DATABASE_PASSWORD: "uniq-3",
		BETTER_AUTH_SECRET: "uniq-4",
		BETTER_AUTH_URL: "uniq-5",
	};

	/** What a run of `command` in `mode` warns about, given these secrets files. */
	async function warnings(
		command: string,
		mode: string,
		files: Record<string, object>,
	): Promise<string[]> {
		const envDir = temporaryDir();
		for (const [name, values] of Object.entries(files)) {
			const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
			writeFileSync(join(envDir, name), lines.join("\n"));
		}
		const seen: string[] = [];
		const logger = { warn: (message: string) => seen.push(message) };
		const config = { command, envDir, logger, mode, root: join(ROOT, dirname(WORKER_CONFIG)) };
		await plugin?.buildStart.call({ environment: { config } });
		return seen;
	}

	it("are none when every secret has a value and every key is declared", async () => {
		expect(plugin).toBeDefined();
		expect(await warnings("serve", "dev", { ".dev.vars": COMPLETE })).toEqual([]);
		expect(await warnings("build", "staging", { ".dev.vars.staging": COMPLETE })).toEqual([]);
	});

	it("name the secrets left empty", async () => {
		const values = { ...COMPLETE, DATABASE_HOST: "", BETTER_AUTH_SECRET: "" };
		expect(await warnings("build", "staging", { ".dev.vars.staging": values })).toEqual([
			"Secrets left empty in .dev.vars.staging: DATABASE_HOST, BETTER_AUTH_SECRET",
		]);
	});

	it("name the keys the config does not declare, and never a value", async () => {
		const seen = await warnings("serve", "dev", {
			".dev.vars": { ...COMPLETE, TYPO_KEY: "uniq-6" },
		});
		expect(seen).toEqual(["Not declared in cloudflare.config.ts, but in .dev.vars: TYPO_KEY"]);
		expect(seen.join()).not.toContain("uniq-");
	});

	it("are about the one file the mode picks, never both", async () => {
		const files = { ".dev.vars": { DATABASE_HOST: "" }, ".dev.vars.staging": COMPLETE };
		expect(await warnings("serve", "staging", files)).toEqual([]);
	});

	it("leave .dev.vars out of a build, which never uploads it", async () => {
		expect(await warnings("build", "staging", { ".dev.vars": { DATABASE_HOST: "" } })).toEqual([]);
	});

	it("are none without a file, as in CI", async () => {
		expect(await warnings("build", "production", {})).toEqual([]);
		expect(await warnings("serve", "dev", {})).toEqual([]);
	});
});

describe("init-project", () => {
	/** Runs the script in `root`, answering each question once it is asked. */
	async function init(root: string): Promise<string> {
		const child = spawn(TSX, [join(root, "scripts/init-project.ts")], {
			timeout: 60_000,
			killSignal: "SIGKILL",
		});
		let output = "";
		const answers = [
			["Project name", "my-app\n"],
			["Custom domain", "\n"],
		];
		for await (const chunk of child.stdout) {
			output += chunk;
			if (answers[0]?.[0] && output.includes(answers[0][0]))
				child.stdin.write(answers.shift()?.[1]);
		}
		return output;
	}

	it("creates each file from its example, and never overwrites one", async () => {
		const root = temporaryDir();
		const app = dirname(WORKER_CONFIG);
		mkdirSync(join(root, app), { recursive: true });
		for (const file of [...EXAMPLES, WORKER_CONFIG, join(app, "package.json"), "package.json"]) {
			cpSync(join(ROOT, file), join(root, file));
		}
		cpSync(join(ROOT, "scripts"), join(root, "scripts"), { recursive: true });
		symlinkSync(join(ROOT, app, "node_modules"), join(root, app, "node_modules"));
		const filledIn = "DATABASE_HOST=filled-in\n";
		writeFileSync(join(root, secretsFile("staging")), filledIn);

		expect(await init(root)).toContain('Project "my-app" initialized');

		const created = (environment: Environment) =>
			readFileSync(join(root, secretsFile(environment)), "utf8");
		expect(created("dev")).toBe(read(`${secretsFile("dev")}.example`));
		expect(created("production")).toBe(read(`${secretsFile("production")}.example`));
		expect(readFileSync(join(root, CREDENTIALS), "utf8")).toBe(read(`${CREDENTIALS}.example`));
		expect(created("staging")).toBe(filledIn);
	}, 70_000);
});
