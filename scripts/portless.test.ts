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
		expect(read("README.md")).toContain(`Node ${read(".nvmrc").trim()}`);
	});

	it.each(readdirSync(join(ROOT, WORKFLOWS)))("is not used by the workflow %s", (workflow) => {
		expect(read(join(WORKFLOWS, workflow))).not.toContain("portless");
	});
});

describe("the dev server's port", () => {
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
	])("with PORT %s", async (_label, port, expected) => {
		// strictPort: a taken port fails, where Vite would move to the next one unnoticed.
		expect(await serverWith(port)).toEqual({ port: expected, strictPort: true });
	});

	it("is not set by the dev script, whose flag would win over PORT", () => {
		const { scripts } = JSON.parse(read("apps/data-service/package.json")) as PackageJson;
		expect(scripts.dev).toBe("cf dev --mode dev");
	});
});
