import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const BIOME = join(ROOT, "node_modules/.bin/biome");
const MIDDLEWARE = "apps/data-service/src/hono/middleware";

type Diagnostic = { category: string; severity: string; message: string };
type Report = { diagnostics: Diagnostic[] };

function lint(relPath: string): Diagnostic[] {
	const result = spawnSync(BIOME, ["lint", "--reporter=json", relPath], {
		cwd: ROOT,
		encoding: "utf8",
		timeout: 30_000,
		killSignal: "SIGKILL",
	});
	return (JSON.parse(result.stdout) as Report).diagnostics;
}

const pluginMessages = (relPath: string): string[] =>
	lint(relPath)
		.filter((d) => d.category === "plugin")
		.map((d) => d.message);

let probeCount = 0;

// Plugins and rule overrides are scoped by path in biome.json, so a probe has to sit where the code
// it stands for sits, under a name that matches the same globs (`suffix` ".test.ts" for a test file).
function probeDiagnostics(dir: string, source: string, suffix = ".ts"): Diagnostic[] {
	probeCount += 1;
	const relPath = `${dir}/zz-plugin-probe-${process.pid}-${probeCount}${suffix}`;
	writeFileSync(join(ROOT, relPath), source);
	try {
		return lint(relPath);
	} finally {
		rmSync(join(ROOT, relPath));
	}
}

const probeIn = (dir: string, source: string): string[] =>
	probeDiagnostics(dir, source)
		.filter((d) => d.category === "plugin")
		.map((d) => d.message);

const probeMiddleware = (source: string): string[] => probeIn(MIDDLEWARE, source);

const MIDDLEWARE_JSON_MESSAGE =
	"Middleware must throw (`AppError` or `HTTPException`), so `onErrorHandler` writes the error body with its `requestId`.";

const NO_TS_IGNORE = "lint/suspicious/noTsIgnore";

// One row per place where biome.json overrides rules, so an override that re-allows @ts-ignore fails here.
describe("noTsIgnore", () => {
	it.each([
		["// @ts-ignore", "apps/data-service/src", ".ts"],
		["/* @ts-ignore */", "apps/data-service/src", ".ts"],
		["// @ts-ignore", "apps/data-service/src", ".test.ts"],
		["// @ts-ignore", "scripts", ".ts"],
	])("fails lint on %s in %s/*%s", (comment, dir, suffix) => {
		const diagnostics = probeDiagnostics(dir, `${comment}\nexport const probe = 1;\n`, suffix);
		expect(diagnostics.map(({ category, severity }) => ({ category, severity }))).toEqual([
			{ category: NO_TS_IGNORE, severity: "error" },
		]);
	});

	it("leaves @ts-expect-error allowed", () => {
		const diagnostics = probeDiagnostics(
			"apps/data-service/src",
			'// @ts-expect-error\nexport const probe: number = "x";\n',
		);
		expect(diagnostics.filter((d) => d.category === NO_TS_IGNORE)).toEqual([]);
	});
});

describe("no-then-chains plugin", () => {
	it("reports a .then() chain in data-service source", () => {
		const messages = probeIn(
			"apps/data-service/src",
			`export const probe = (url: string) => fetch(url).then((r) => r);
`,
		);
		expect(messages).toEqual(["Use `await` instead of a `.then()` chain."]);
	});
});

describe("no-middleware-json-response plugin", () => {
	it("tells middleware to throw an AppError or HTTPException", () => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = async (c) => c.json({ error: "Unauthorized" }, 401);
`);
		expect(messages).toEqual([MIDDLEWARE_JSON_MESSAGE]);
	});

	it("rejects middleware that writes its own JSON response", () => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = async (c, next) => {
	if (!c.get("requestId")) return c.json({ error: "Unauthorized" }, 401);
	if (c.req.header("x-block")) return c.json({ error: "Blocked" });
	await next();
};
`);
		expect(messages).toHaveLength(2);
		for (const message of messages) expect(message).toMatch(/HTTPException/);
	});

	it("allows middleware to read the request body", () => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = async (c, next) => {
	c.set("body", await c.req.json());
	await next();
};
`);
		expect(messages).toEqual([]);
	});

	it("keeps no-raw-throw active in middleware", () => {
		const messages = probeMiddleware(`export function probe(): never {
	throw new Error("boom");
}
`);
		expect(messages).toEqual([expect.stringMatching(/typed error class/)]);
	});

	it.each([
		[`${MIDDLEWARE}/error-handler.ts`, "writes every error body"],
		[`${MIDDLEWARE}/require-auth.test.ts`, "builds test apps"],
		["apps/data-service/src/hono/handlers/client-handlers.ts", "answers with c.json"],
	])("leaves %s alone (it %s)", (relPath) => {
		expect(pluginMessages(relPath)).toEqual([]);
	});
});
