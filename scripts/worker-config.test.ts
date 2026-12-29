import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import viteConfig from "../apps/data-service/vite.config.mts";
import {
	ENVIRONMENTS,
	type Environment,
	loadWorker,
	secretsFile,
	WORKER_CONFIG,
} from "./worker-config";

const ROOT = join(import.meta.dirname, "..");
const DATA_SERVICE = join(ROOT, "apps/data-service");

function read(relPath: string): string {
	return readFileSync(join(ROOT, relPath), "utf8");
}

const CF = join(DATA_SERVICE, "node_modules/.bin/cf");
const CF_OPTIONS = {
	cwd: DATA_SERVICE,
	encoding: "utf8",
	stdio: "pipe",
	timeout: 60_000,
	killSignal: "SIGKILL",
	env: { ...process.env, CF_SEND_TELEMETRY: "false", CI: "1" },
} as const;

const worker = (environment: Environment) => loadWorker(join(ROOT, WORKER_CONFIG), environment);

// The dev config reads it, and a shell started by portless has it set.
beforeEach(() => {
	vi.stubEnv("PORTLESS_URL", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

/** Environments that run on Cloudflare's network, as opposed to the local dev runtime. */
const SERVER_ENVIRONMENTS = ["staging", "production"] as const;
const LOCAL_ENVIRONMENT = "dev";

describe("cloudflare.config.ts is the only Worker configuration", () => {
	// Everything git would commit, so a stray file fails here before it is pushed. Git
	// still lists a file whose deletion is not staged yet, hence the existence check.
	const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
		cwd: ROOT,
		encoding: "utf8",
	})
		.split("\n")
		.filter((file) => file && existsSync(join(ROOT, file)));

	it("exists for the Worker", () => {
		expect(files).toContain(WORKER_CONFIG);
	});

	it("has no Wrangler configuration beside it", () => {
		// `cf` ignores a Wrangler file once cloudflare.config.ts exists, and refuses to
		// build when only the Wrangler one does. Either way it is a second source of
		// truth that nothing reads, so an edit to it would silently do nothing.
		const present = files.filter((file) =>
			/^wrangler\.(jsonc?|toml|config\.[cm]?[jt]s)$/.test(basename(file)),
		);
		expect(present).toEqual([]);
	});
});

describe("a mode has to be chosen on purpose", () => {
	const load = async (mode: string | undefined) => {
		const { default: config } = await import("../apps/data-service/cloudflare.config");
		return config({ mode, isPreview: false }).worker.name;
	};

	it.each(["prod", "development", "stagin"])("refuses %s", async (mode) => {
		await expect(load(mode)).rejects.toThrow(`Unknown mode "${mode}"`);
	});

	it("never resolves to a deployed Worker when there is no mode", async () => {
		expect(await load(undefined)).toBe((await worker(LOCAL_ENVIRONMENT)).name);
	});

	// A build that names no mode runs as `production`, the same mode as a deliberate one.
	type ModeGuard = { name: string; apply: string; config: (c: object, e: object) => void };
	const guard = (viteConfig.plugins ?? [])
		.flat()
		.find((plugin) => (plugin as { name?: string }).name === "require-mode") as ModeGuard;

	/** Runs the guard as `vite build <args>` would. */
	function build(mode: string, ...args: string[]): void {
		const { argv } = process;
		process.argv = ["node", "vite", "build", ...args];
		try {
			guard.config({}, { mode });
		} finally {
			process.argv = argv;
		}
	}

	it.each([
		["no mode", []],
		["an empty one, as from `--mode $UNSET`", ["--mode"]],
		["another flag where the mode belongs", ["--mode", "--force"]],
	])("refuses to build for production with %s", (_label, args) => {
		expect(() => build("production", ...args)).toThrow(/--mode dev, staging or production/);
	});

	it.each(ENVIRONMENTS)("builds with --mode %s", (mode) => {
		expect(() => build(mode, "--mode", mode)).not.toThrow();
		expect(() => build(mode, `--mode=${mode}`)).not.toThrow();
	});

	// The guard trusts `cf` not to fill in a mode of its own. An upgrade that starts to
	// would let a bare `cf deploy` ship to production. `cf build` never uploads.
	it("refuses through `cf` too", () => {
		const { status, stdout, stderr } = spawnSync(CF, ["build"], CF_OPTIONS);
		expect(stdout + stderr).toContain("Name the environment to build for");
		expect(status).toBeGreaterThan(0);
	}, 70_000);
});

describe("the deploy scripts", () => {
	const scriptsOf = (manifest: string): Record<string, string> =>
		JSON.parse(read(manifest)).scripts;

	it.each(SERVER_ENVIRONMENTS)("deploy:%s names its own environment with --mode", (environment) => {
		expect(scriptsOf("apps/data-service/package.json")[`deploy:${environment}`]).toBe(
			`node deploy.ts --mode ${environment}`,
		);
		expect(scriptsOf("package.json")[`deploy:${environment}:data-service`]).toBe(
			`pnpm run --filter data-service deploy:${environment}`,
		);
	});

	it("deploy to a Worker of their own per environment", async () => {
		// Two environments under one name would overwrite each other's deploys.
		const names = await Promise.all(ENVIRONMENTS.map(async (name) => (await worker(name)).name));
		expect(names).not.toContain(undefined);
		expect(new Set(names).size).toBe(ENVIRONMENTS.length);
	});

	/** Runs a command that could deploy, and returns all it printed, without the colours. */
	function runDeploy(cwd: string, command: string, ...args: string[]) {
		const { status, stdout, stderr } = spawnSync(command, args, {
			...CF_OPTIONS,
			cwd,
			// Credentials nobody has: were `--dry-run` or a refusal ever lost, nothing could be uploaded.
			env: {
				...CF_OPTIONS.env,
				CLOUDFLARE_ACCOUNT_ID: "invalid",
				CLOUDFLARE_API_TOKEN: "invalid",
			},
		});
		return { status, output: stripVTControlCharacters(stdout + stderr) };
	}

	/** Runs a deploy script as someone would type it. */
	const run = (cwd: string, script: string, ...args: string[]) =>
		runDeploy(cwd, "pnpm", "run", script, ...args);

	/** The steps `cf deploy` announces. The dry runs below prove it still words them like this. */
	const CF_STEPS = [/^├ +Build$/m, /^├ +Deploy$/m];

	describe.each(SERVER_ENVIRONMENTS)("for %s", (environment) => {
		const fromRoot = `deploy:${environment}:data-service`;

		// `cf` ignores whatever follows a `--`, so `-- --dry-run` would deploy for real.
		it.each([
			["before --dry-run", ROOT, fromRoot, ["--", "--dry-run"]],
			["in the app's folder", DATA_SERVICE, `deploy:${environment}`, ["--", "--dry-run"]],
			[
				"before --secrets-file",
				ROOT,
				fromRoot,
				["--", "--secrets-file", `.dev.vars.${environment}.example`],
			],
			["after a valid option", ROOT, fromRoot, ["--dry-run", "--", "x"]],
			["with nothing after it", ROOT, fromRoot, ["--"]],
		])(
			"refuses a `--` %s, before cf starts",
			(_where, cwd, script, args) => {
				const { status, output } = run(cwd, script, ...args);
				expect(output).toMatch(/nothing was deployed.*without `--`/i);
				for (const step of CF_STEPS) expect(output).not.toMatch(step);
				expect(status).toBeGreaterThan(0);
			},
			70_000,
		);

		// With a secrets file it is the first deploy's command, as the README gives it: the
		// flag has to get through both scripts, and its path is read from the app's folder.
		it.each([
			["alone", []],
			["with a secrets file", ["--secrets-file", `.dev.vars.${environment}.example`]],
		])(
			"dry-runs that environment with --dry-run %s",
			(_with, args) => {
				const { status, output } = run(ROOT, fromRoot, "--dry-run", ...args);
				expect(status, output).toBe(0);
				for (const step of CF_STEPS) expect(output).toMatch(step);
				expect(output).toContain(`env.CLOUDFLARE_ENV ("${environment}")`);
				expect(output).toContain("--dry-run: exiting now.");
			},
			70_000,
		);

		it("fails when the secrets file is missing", () => {
			const { status, output } = run(
				ROOT,
				fromRoot,
				"--dry-run",
				"--secrets-file",
				".dev.vars.missing",
			);
			expect(output).toContain(".dev.vars.missing");
			expect(output).not.toContain("--dry-run: exiting now.");
			expect(status).toBeGreaterThan(0);
		}, 70_000);

		it("hands cf an argument as it was given, and ends with cf's exit code", () => {
			// `cf` quotes an option it does not know. A `--` inside an argument is not one of its own.
			const odd = '--no such -- "$HOME"  option';
			const cf = runDeploy(DATA_SERVICE, CF, "deploy", "--mode", environment, odd);
			const { status, output } = run(DATA_SERVICE, `deploy:${environment}`, odd);
			expect(cf.output).toContain('no such -- \\"$HOME\\"  option');
			expect(output).toContain(cf.output.trim());
			expect(status).toBe(cf.status);
		}, 70_000);
	});
});

/**
 * Values that stay secrets: database connection credentials, the Better Auth
 * signing secret, and the deployment target's public base URL. The base URL is
 * held back deliberately — it is only knowable once a custom domain is wired
 * (deferred to the deploy-ergonomics slice), and a versioned placeholder would
 * mis-issue auth callbacks silently instead of failing loudly on a missing secret.
 */
const SECRET_KEYS = [
	"DATABASE_HOST",
	"DATABASE_USERNAME",
	"DATABASE_PASSWORD",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
];

/** Plain, non-sensitive values that belong in versioned per-environment config. */
const PLAIN_CONFIG_KEYS = ["CLOUDFLARE_ENV", "SERVICE_NAME", "ALLOWED_ORIGINS"];

/** Assignment keys declared by an environment's secrets template, ignoring comments and blank lines. */
function secretTemplateKeys(environment: Environment): string[] {
	return read(`${secretsFile(environment)}.example`)
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#") && line.includes("="))
		.map((line) => line.split("=")[0]?.trim())
		.filter((key): key is string => Boolean(key));
}

describe("every environment survives a config dry-run", () => {
	// Needs no credentials: it bundles and validates without reaching the platform.
	const cf = (...args: string[]): string => execFileSync(CF, args, CF_OPTIONS);

	it.each(ENVIRONMENTS)(
		"dry-runs cleanly for %s",
		(environment) => {
			cf("build", "--mode", environment);
			// Source maps ship with every version, so logged stack traces point at source.
			const bundle = join(DATA_SERVICE, ".cloudflare/output/v1/workers/default/bundle");
			expect(JSON.parse(readFileSync(join(bundle, "index.js.map"), "utf8")).sources).not.toEqual(
				[],
			);
			expect(() => cf("workers", "versions", "create", "--prebuilt", "--dry-run")).not.toThrow();
		},
		180_000,
	);
});

describe("Smart Placement runs the Worker near its database", () => {
	it.each(SERVER_ENVIRONMENTS)("is enabled on %s", async (environment) => {
		expect((await worker(environment)).placement?.mode).toBe("smart");
	});

	it("is absent from local development, which has no placement decision to make", async () => {
		expect((await worker(LOCAL_ENVIRONMENT)).placement).toBeUndefined();
	});
});

describe("configuration splits by sensitivity, not by convenience", () => {
	it.each(ENVIRONMENTS)("declares the environment name in %s's config", async (name) => {
		expect((await worker(name)).env?.CLOUDFLARE_ENV).toEqual({ type: "text", value: name });
	});

	it.each(ENVIRONMENTS)("declares the service name in %s's config", async (name) => {
		const { env } = await worker(name);
		expect(env?.SERVICE_NAME).toEqual({ type: "text", value: expect.stringMatching(/./) });
	});

	it.each(ENVIRONMENTS)("declares the allowed origins in %s's config", async (name) => {
		expect((await worker(name)).env?.ALLOWED_ORIGINS).toMatchObject({ type: "text" });
	});

	it.each(ENVIRONMENTS)("requires every secret on %s, without a value", async (name) => {
		// A version upload fails while a declared secret is unset, so a missing one
		// stops the rollout instead of surfacing as a 500.
		const { env = {} } = await worker(name);
		const declared = Object.entries(env).filter(([, binding]) => binding.type === "secret");
		expect(declared.map(([key]) => key).toSorted()).toEqual(SECRET_KEYS.toSorted());
		for (const [, binding] of declared) expect(binding).toEqual({ type: "secret" });
	});

	it.each(ENVIRONMENTS)("keeps every plain value out of %s's secrets template", (name) => {
		for (const key of PLAIN_CONFIG_KEYS) {
			const keys = secretTemplateKeys(name);
			expect(keys, `${key} is versioned config, not a secret`).not.toContain(key);
		}
	});

	it.each(ENVIRONMENTS)("lists exactly the declared secrets in %s's template", (name) => {
		expect(secretTemplateKeys(name).toSorted()).toEqual(SECRET_KEYS.toSorted());
	});

	describe("BETTER_AUTH_URL under portless, which puts the app's URL in PORTLESS_URL", () => {
		const url = "https://hono-on-cf.localhost";

		it("is that URL in dev, so .dev.vars needs no edit", async () => {
			vi.stubEnv("PORTLESS_URL", url);
			expect((await worker("dev")).env?.BETTER_AUTH_URL).toEqual({ type: "text", value: url });
		});

		it.each(["", undefined])("stays a secret in dev when PORTLESS_URL is %j", async (unset) => {
			vi.stubEnv("PORTLESS_URL", unset);
			expect((await worker("dev")).env?.BETTER_AUTH_URL).toEqual({ type: "secret" });
		});

		it.each(["test", undefined])("stays a secret in mode %s, no dev server's", async (mode) => {
			vi.stubEnv("PORTLESS_URL", url);
			const { default: config } = await import("../apps/data-service/cloudflare.config");
			const { env } = (await config({ mode, isPreview: false })).worker;
			expect(env.BETTER_AUTH_URL).toEqual({ type: "secret" });
		});

		it.each(SERVER_ENVIRONMENTS)("stays a secret on %s either way", async (name) => {
			for (const value of [url, undefined]) {
				vi.stubEnv("PORTLESS_URL", value);
				expect((await worker(name)).env?.BETTER_AUTH_URL).toEqual({ type: "secret" });
			}
		});
	});

	it("generates the Worker's types before it checks them", () => {
		// The types are gitignored, so a fresh clone and CI have none until this
		// runs, and a compatibilityDate bump needs no second, generated file.
		const { scripts } = JSON.parse(read("apps/data-service/package.json"));
		expect(scripts["cf-typegen"]).toBe("cf workers types --mode dev");
		expect(scripts.types).toBe("pnpm run cf-typegen && tsc --noEmit");
	});

	it("generates them on install too, so a fresh clone's tests find them", () => {
		// `pnpm run test` runs tsc on the Worker (data-ops-source-resolution.test.ts),
		// and tsc knows no `cloudflare:workers` and no `Env` without them.
		const { scripts } = JSON.parse(read("package.json"));
		expect(scripts.prepare).toBe("simple-git-hooks && pnpm run --filter data-service cf-typegen");
	});
});
