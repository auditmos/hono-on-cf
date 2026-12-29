import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const WORKFLOWS = ".github/workflows";

const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

type PackageJson = {
	name: string;
	scripts: Record<string, string>;
	devDependencies: Record<string, string>;
};

const rootPackage = JSON.parse(read("package.json")) as PackageJson;

describe("pnpm dev:portless", () => {
	it("runs portless, pinned to an exact version", () => {
		expect(rootPackage.scripts["dev:portless"]).toBe("portless");
		expect(rootPackage.devDependencies.portless).toBe("0.19.0");
	});

	// With PORTLESS=0, portless runs the `dev` script of the folder it is in, and fails without one.
	it("has a root dev script to fall back on when it is bypassed", () => {
		expect(rootPackage.scripts.dev).toBe("pnpm run dev:data-service");
	});

	// Left to itself, portless names the app after its package: `data-service` in every project.
	it("serves the API under the project's name", () => {
		expect(JSON.parse(read("portless.json"))).toEqual({
			apps: { "apps/data-service": { name: rootPackage.name } },
		});
	});

	it.each(["README.md", "AGENTS.md"])("is documented in %s, with its way out", (file) => {
		const doc = read(file);
		for (const text of ["pnpm dev:portless", "sudo", "certificate", "PORTLESS=0"]) {
			expect(doc).toContain(text);
		}
		expect(doc).toContain("portless clean");
	});

	it("needs the Node version README.md names", () => {
		const [major] = read(".node-version").split(".");
		expect(read("README.md")).toContain(`Node ${major} or later (\`.node-version\``);
	});

	it.each(readdirSync(join(ROOT, WORKFLOWS)))("is not used by the workflow %s", (workflow) => {
		expect(read(join(WORKFLOWS, workflow))).not.toContain("portless");
	});
});

describe("the dev server", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	/** The `server` block of the Vite config, loaded with `PORT` set to the given value. */
	async function serverWith(port: string | undefined) {
		vi.resetModules();
		vi.stubEnv("PORT", port);
		const { default: config } = await import("../apps/data-service/vite.config.mts");
		return config.server;
	}

	it.each([
		["unset", undefined, 8788],
		["empty", "", 8788],
		["4123", "4123", 4123],
	])("listens on the right port with PORT %s", async (_label, port, expected) => {
		// strictPort: a taken port fails, where Vite would move to the next one unnoticed.
		expect(await serverWith(port)).toMatchObject({ port: expected, strictPort: true });
	});

	// Vite's default accepts every `http://*.localhost` origin, whatever the Worker answers.
	it("leaves CORS to the Worker", async () => {
		expect(await serverWith(undefined)).toMatchObject({ cors: false });
	});

	it("gets no port from the dev script, whose flag would win over PORT", () => {
		const { scripts } = JSON.parse(read("apps/data-service/package.json")) as PackageJson;
		expect(scripts.dev).toBe("cf dev --mode dev");
	});
});
