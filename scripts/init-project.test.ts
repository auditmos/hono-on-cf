import { execFileSync, type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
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
import { afterEach, describe, expect, it } from "vitest";
import {
	checkEnvironments,
	isValidDomain,
	needsCustomDomain,
	wireCustomDomain,
} from "./init-project";
import { ENVIRONMENTS, loadWorker, WORKER_CONFIG } from "./worker-config";

const ROOT = join(import.meta.dirname, "..");
const DATA_SERVICE = join(ROOT, "apps/data-service");
const CONFIG = join(ROOT, WORKER_CONFIG);
const shipped = readFileSync(CONFIG, "utf8");

/**
 * True in the template, false once a project has bound a domain: the hosts the script fills in
 * are then gone, so the tests that start from them are skipped rather than failed.
 */
const isUnbound = (
	await Promise.all([loadWorker(CONFIG, "staging"), loadWorker(CONFIG, "production")])
).every(({ domains, env }) => !domains && needsCustomDomain(String(env?.ALLOWED_ORIGINS?.value)));

/** `cf` is a dependency of data-service alone, so a plain `pnpm exec cf` fails in the root. */
const SIGN_IN = "pnpm --filter data-service exec cf auth login";

/** What `cf --version` prints when `cf` is reached the way the sign-in command reaches it. */
function cfVersionThrough(signIn: string, cwd: string): string {
	const [command = "", ...args] = signIn.replace(/cf auth login$/, "cf --version").split(" ");
	return execFileSync(command, args, {
		cwd,
		encoding: "utf8",
		timeout: 60_000,
		killSignal: "SIGKILL",
		env: { ...process.env, CF_SEND_TELEMETRY: "false" },
	}).trim();
}

function installedCfVersion(): string {
	return JSON.parse(readFileSync(join(DATA_SERVICE, "node_modules/cf/package.json"), "utf8"))
		.version;
}

const projects: string[] = [];

afterEach(() => {
	for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true });
});

/** The Worker project with another config, kept apart so its build output is its own. */
function projectWith(config: string): { dir: string; config: string } {
	const dir = mkdtempSync(join(tmpdir(), "init-project-"));
	projects.push(dir);
	for (const linked of ["node_modules", "src"]) {
		symlinkSync(join(DATA_SERVICE, linked), join(dir, linked));
	}
	for (const copied of ["package.json", "tsconfig.json", "vite.config.mts"]) {
		cpSync(join(DATA_SERVICE, copied), join(dir, copied));
	}
	writeFileSync(join(dir, "cloudflare.config.ts"), config, "utf8");
	return { dir, config: join(dir, "cloudflare.config.ts") };
}

describe.runIf(isUnbound)("wireCustomDomain", () => {
	it("binds each remote environment as a custom domain, not a route pattern", async () => {
		// Custom domains create the DNS record and certificate themselves. A route
		// pattern needs a proxied record to already exist, or requests fail outright.
		const { config } = projectWith(wireCustomDomain(shipped, "example.com"));
		expect((await loadWorker(config, "staging")).domains).toEqual(["api-staging.example.com"]);
		expect((await loadWorker(config, "production")).domains).toEqual(["api.example.com"]);
	});

	it("points allowed origins at the same domain", async () => {
		const { config } = projectWith(wireCustomDomain(shipped, "example.com"));
		const origins = async (environment: "staging" | "production") =>
			(await loadWorker(config, environment)).env?.ALLOWED_ORIGINS?.value;
		expect(await origins("staging")).toBe("https://staging.example.com");
		expect(await origins("production")).toBe("https://example.com");
	});

	it("leaves no placeholder host anywhere in the config", () => {
		expect(wireCustomDomain(shipped, "example.com")).not.toContain("YOUR_DOMAIN");
	});

	it("keeps the config's comments, which explain why each setting is there", () => {
		const wired = wireCustomDomain(shipped, "example.com");
		expect(wired).toContain("run the Worker");
		expect(wired).toContain("Sized for uptime monitors");
	});

	it("indents what it uncomments with the tabs the rest of the file uses", () => {
		const wired = wireCustomDomain(shipped, "example.com");
		const domainLines = wired.split("\n").filter((line) => /^\s*domains:/.test(line));
		expect(domainLines).toHaveLength(2);
		for (const line of domainLines) expect(line).toMatch(/^\t+domains: /);
	});

	it("never overwrites a domain someone has already filled in", () => {
		// Re-running during incremental configuration must be safe. Once a real
		// host is in place there is no placeholder left to substitute, so a second
		// run with a different answer is a no-op rather than a silent replacement.
		const wired = wireCustomDomain(shipped, "example.com");
		expect(wireCustomDomain(wired, "somewhere-else.com")).toBe(wired);
		expect(needsCustomDomain(wired)).toBe(false);
	});

	it("recognises the shipped template as still needing a domain", () => {
		expect(needsCustomDomain(shipped)).toBe(true);
	});
});

describe("isValidDomain", () => {
	it("accepts a bare hostname and refuses anything carrying a scheme or path", () => {
		expect(isValidDomain("example.com")).toBe(true);
		expect(isValidDomain("my-app.co.uk")).toBe(true);
		expect(isValidDomain("https://example.com")).toBe(false);
		expect(isValidDomain("example.com/api")).toBe(false);
		expect(isValidDomain("localhost")).toBe(false);
		expect(isValidDomain("")).toBe(false);
	});
});

describe("checkEnvironments", () => {
	it("accepts the config the template ships with", async () => {
		expect(await checkEnvironments(CONFIG, ["staging", "production"])).toEqual([]);
	});

	it("accepts a config whose domain has been wired", async () => {
		const { config } = projectWith(wireCustomDomain(shipped, "example.com"));
		expect(await checkEnvironments(config, ["staging", "production"])).toEqual([]);
	});

	it("reports an environment the config does not declare", async () => {
		const { config } = projectWith(shipped.replace('case "production":', 'case "live":'));
		const issues = await checkEnvironments(config, ["staging", "production"]);
		expect(issues).toHaveLength(1);
		expect(issues[0]).toContain("production");
		expect(issues[0]).toContain('Unknown mode "production"');
	});

	it("reports a config that is not there", async () => {
		const missing = join(ROOT, "apps/none/cloudflare.config.ts");
		expect(await checkEnvironments(missing, ["staging"])).toEqual([`${missing}: file not found`]);
	});
});

describe.runIf(isUnbound)("a run whose answers are piped, not typed", () => {
	/** A copy of the script and of the files it edits. */
	function copyTemplate(): string {
		const root = mkdtempSync(join(realpathSync(tmpdir()), "init-project-"));
		projects.push(root);
		const app = dirname(WORKER_CONFIG);
		mkdirSync(join(root, app), { recursive: true });
		const files = ["package.json", "portless.json", join(app, "package.json"), WORKER_CONFIG];
		for (const file of files) cpSync(join(ROOT, file), join(root, file));
		cpSync(join(ROOT, "scripts"), join(root, "scripts"), { recursive: true });
		symlinkSync(join(DATA_SERVICE, "node_modules"), join(root, app, "node_modules"));
		return root;
	}

	/** Runs the copied script, then closes its input. */
	function run(
		input: string,
		root = copyTemplate(),
	): SpawnSyncReturns<string> & { root: string; config: string } {
		const result = spawnSync(
			join(ROOT, "node_modules/.bin/tsx"),
			[join(root, "scripts/init-project.ts")],
			{ input, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
		);
		return { ...result, root, config: readFileSync(join(root, WORKER_CONFIG), "utf8") };
	}

	it("uses both answers when they arrive together", () => {
		const { status, stdout, config } = run("my-app\nexample.com\n");
		expect(stdout).toContain('Project "my-app" initialized');
		expect(config).toContain('domains: ["api.example.com"]');
		expect(status).toBe(0);
	}, 70_000);

	it.each(["my-app\n", "my-app"])(
		"finishes, with the domain skipped, when the input ends after the name: %j",
		(input) => {
			const { status, stdout, config } = run(input);
			expect(stdout).toContain('Project "my-app" initialized');
			expect(needsCustomDomain(config)).toBe(true);
			expect(stdout).toContain("Bind a domain before the first deploy");
			expect(status).toBe(0);
		},
		70_000,
	);

	it("gives the project's name to the package, the Workers and the readiness response", async () => {
		const { root } = run("my-app\nexample.com\n");
		expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name).toBe("my-app");
		for (const environment of ENVIRONMENTS) {
			const { name, env } = await loadWorker(join(root, WORKER_CONFIG), environment);
			expect(name).toBe(`my-app-ds-${environment}`);
			expect(env?.SERVICE_NAME?.value).toBe("my-app");
		}
	}, 70_000);

	it("changes nothing on a second run, even when the answers contain the template's name", () => {
		const first = run("hono-on-cf-demo\nhono-on-cf.example.com\n");
		expect(first.config).toContain('domains: ["api.hono-on-cf.example.com"]');
		const second = run("hono-on-cf-demo\n", first.root);
		expect(second.status).toBe(0);
		expect(second.config).toBe(first.config);
	}, 130_000);

	it("gives the project's name to its portless URL, once", () => {
		const first = run("my-app\n");
		const file = join(first.root, "portless.json");
		const content = readFileSync(file, "utf8");
		expect(JSON.parse(content)).toEqual({ apps: { "apps/data-service": { name: "my-app" } } });

		const second = run("my-app\n", first.root);
		expect(second.stdout).toContain("· portless.json (skipped)");
		expect(readFileSync(file, "utf8")).toBe(content);
	}, 130_000);

	it("reports a missing portless.json and carries on", () => {
		const root = copyTemplate();
		rmSync(join(root, "portless.json"));
		const { status, stdout } = run("my-app\n", root);
		expect(stdout).toContain("✗ portless.json (missing)");
		expect(existsSync(join(root, "portless.json"))).toBe(false);
		expect(status).toBe(0);
	}, 70_000);

	it("names the README step that deletes the example domain", () => {
		const { stdout } = run("my-app\n");
		const step = /Delete the example `client` domain.*README Step (\d+)/.exec(stdout)?.[1];
		const readme = readFileSync(join(ROOT, "README.md"), "utf8");
		expect(readme).toMatch(new RegExp(`^${step}\\. .*delete the example \`client\` domain`, "m"));
	}, 70_000);

	it("prints a sign-in command that reaches cf from the repository root", () => {
		const { stdout } = run("my-app\n");
		const printed = /Only needed instead of: (.+)$/m.exec(stdout)?.[1];
		// Also keeps the line below from running anything but `cf --version`: the login opens a browser.
		expect(printed).toBe(SIGN_IN);
		expect(cfVersionThrough(printed ?? "", ROOT)).toBe(installedCfVersion());
	}, 130_000);
});

describe("the sign-in command", () => {
	it.each([
		["the repository root", ROOT],
		["apps/data-service", DATA_SERVICE],
	])(
		"reaches cf from %s",
		(_, cwd) => {
			expect(cfVersionThrough(SIGN_IN, cwd)).toBe(installedCfVersion());
		},
		70_000,
	);

	it.each([".env.example", "README.md"])("is the one apps/data-service/%s gives", (file) => {
		const content = readFileSync(join(DATA_SERVICE, file), "utf8");
		const given = [...content.matchAll(/`([^`\n]*cf auth login)`/g)].map(([, command]) => command);
		expect(given).toEqual([SIGN_IN]);
	});
});

describe("the configuration the script produces is deployable", () => {
	// Placeholder-free is not the same as valid. This bundles the wired config with
	// the command the deploy scripts run, so a substitution that broke the file fails
	// here rather than on someone's first deploy.
	it.each(["staging", "production"] as const)(
		"dry-runs cleanly for %s once a domain is bound",
		(environment) => {
			const { dir } = projectWith(wireCustomDomain(shipped, "example.com"));
			const args = ["deploy", "--mode", environment, "--dry-run"];
			execFileSync(join(dir, "node_modules/.bin/cf"), args, {
				cwd: dir,
				stdio: "pipe",
				timeout: 60_000,
				killSignal: "SIGKILL",
				env: {
					...process.env,
					CF_SEND_TELEMETRY: "false",
					CI: "1",
					// Credentials nobody has: were `--dry-run` ever lost, nothing could be uploaded.
					CLOUDFLARE_ACCOUNT_ID: "invalid",
					CLOUDFLARE_API_TOKEN: "invalid",
				},
			});
		},
		180_000,
	);
});
