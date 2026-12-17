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

const RAW_THROW_MESSAGE =
	"Throw `AppError` or `InvariantError` from `@repo/data-ops/errors`, never a bare `Error` or a built-in subclass of it.";

const throwing = (statement: string): string =>
	`export function probe(err: unknown): never {\n\t${statement}\n}\n`;

describe("no-raw-throw plugin", () => {
	it.each([
		`throw new Error("x");`,
		"throw new Error();",
		"throw new Error;",
		`throw new Error("x", { cause: err });`,
		`throw Error("x");`,
		"throw Error();",
		`throw new TypeError("x");`,
		`throw new RangeError("x");`,
		`throw new SyntaxError("x");`,
		`throw new ReferenceError("x");`,
		`throw new EvalError("x");`,
		`throw new URIError("x");`,
		`throw new AggregateError([err], "x");`,
		`throw TypeError("x");`,
		// (2026-12-17, A9) The class reached through globalThis, self or window.
		`throw new globalThis.Error("b");`,
		`throw globalThis.TypeError("c");`,
		"throw new self.RangeError();",
		"throw new globalThis.Error;",
		`throw new window.AggregateError([], "x");`,
	])("reports %s in data-service source", (statement) => {
		expect(probeIn("apps/data-service/src", throwing(statement))).toEqual([RAW_THROW_MESSAGE]);
	});

	it("reports in data-ops source too", () => {
		expect(probeIn("packages/data-ops/src", throwing(`throw new Error("x");`))).toEqual([
			RAW_THROW_MESSAGE,
		]);
	});

	it.each([
		`throw new AppError("x", "CONFLICT", 409);`,
		`throw new InvariantError("x");`,
		`throw new HTTPException(429, { res: new Response() });`,
		"throw err;",
		"throw missingDatabaseEnvError();",
		`throw new foo.Error("x");`,
		`throw new globalThis.Other("x");`,
	])("leaves %s alone", (statement) => {
		expect(probeIn("apps/data-service/src", throwing(statement))).toEqual([]);
	});

	it("leaves tests alone", () => {
		const diagnostics = probeDiagnostics(
			"apps/data-service/src",
			throwing(`throw new Error("x");`),
			".test.ts",
		);
		expect(diagnostics.filter((d) => d.category === "plugin")).toEqual([]);
	});
});

const ERROR_SUBCLASS_MESSAGE =
	"Only `@repo/data-ops/errors` defines error classes: throw its `AppError` or `InvariantError` instead of extending an error class.";

describe("no-error-subclass plugin", () => {
	it.each([
		"class Probe extends Error {}",
		"export class Probe extends Error {}",
		"class Probe extends TypeError {}",
		"class Probe extends AggregateError {}",
		"class Probe extends AppError {}",
		"class Probe extends InvariantError {}",
		"class Probe extends ApiError {}",
		"class Probe extends HTTPException {}",
		"export const Probe = class extends Error {};",
		"export const Probe = class Named extends Error {};",
		"export default class extends Error {}",
		"export default class Probe extends Error {}",
		"abstract class Probe extends Error {}",
		"export abstract class Probe extends Error {}",
		"export default abstract class Probe extends Error {}",
		"export default abstract class extends Error {}",
		`export class Probe extends Error {\n\tconstructor() {\n\t\tsuper("x");\n\t\tthis.name = "Probe";\n\t}\n}`,
		// (2026-12-17, A9) The same qualified forms count.
		"class Probe extends globalThis.Error {}",
		"class Probe extends self.TypeError {}",
		"export abstract class Probe<T> extends globalThis.Error {\n\tvalue?: T;\n}",
		"export const Probe = class extends self.Error {};",
		"export const Probe = class extends globalThis.AppError {};",
	])("reports %s in data-service source", (declaration) => {
		expect(probeIn("apps/data-service/src", `${declaration}\n`)).toEqual([ERROR_SUBCLASS_MESSAGE]);
	});

	// The scope leaves out only the errors module itself, not the rest of its package.
	it("reports beside the errors module in data-ops source", () => {
		expect(probeIn("packages/data-ops/src", "export class Probe extends Error {}\n")).toEqual([
			ERROR_SUBCLASS_MESSAGE,
		]);
	});

	it.each([
		"export class Probe {}",
		"export class Probe extends Map<string, string> {}",
		"export class Probe extends ProbeBase {}",
		"export class Probe extends ns.Error {}",
		// Type-level `extends` is no class.
		"export function probe<T extends Error>(e: T): T {\n\treturn e;\n}",
		"export type Probe<T> = T extends Error ? true : false;",
		"export interface Probe extends Error {\n\tcode: string;\n}",
	])("leaves %s alone", (declaration) => {
		expect(probeIn("apps/data-service/src", `${declaration}\n`)).toEqual([]);
	});

	it("leaves the errors module and tests alone", () => {
		expect(pluginMessages("packages/data-ops/src/errors.ts")).toEqual([]);
		const diagnostics = probeDiagnostics(
			"apps/data-service/src",
			"export class Probe extends Error {}\n",
			".test.ts",
		);
		expect(diagnostics.filter((d) => d.category === "plugin")).toEqual([]);
	});
});

const NO_CONSOLE = "lint/suspicious/noConsole";

describe("noConsole", () => {
	it.each(["apps/data-service/src", "packages/data-ops/src"])(
		"fails lint on a console call in %s",
		(dir) => {
			const diagnostics = probeDiagnostics(
				dir,
				"export const probe = (err: unknown) => console.error(err);\n",
			);
			expect(diagnostics.filter((d) => d.category === NO_CONSOLE).map((d) => d.severity)).toEqual([
				"error",
			]);
		},
	);

	it.each([
		["scripts", ".ts"],
		["apps/data-service/src", ".test.ts"],
	])("leaves console calls in %s/*%s alone", (dir, suffix) => {
		const diagnostics = probeDiagnostics(
			dir,
			"export const probe = (err: unknown) => console.error(err);\n",
			suffix,
		);
		expect(diagnostics.filter((d) => d.category === NO_CONSOLE)).toEqual([]);
	});
});

describe("no-middleware-json-response plugin", () => {
	it.each(["async (c) =>", "async (c, next) =>"])(
		"tells middleware to throw an AppError or HTTPException (%s), once",
		(head) => {
			const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = ${head} c.json({ error: "Unauthorized" }, 401);
`);
			expect(messages).toEqual([MIDDLEWARE_JSON_MESSAGE]);
		},
	);

	// A context named c is reported in any function: a helper a middleware calls answers too.
	it("rejects a one-parameter helper that answers through c", () => {
		const messages = probeMiddleware(`import type { Context } from "hono";

export const deny = (c: Context) => {
	return c.text("Unauthorized", 401);
};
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

	it.each(
		[
			`c.text("Unauthorized", 401)`,
			"c.body(null, 401)",
			`c.html("<p>Unauthorized</p>", 401)`,
			"c.newResponse(null, 401)",
		].flatMap((call) => [
			["async (c) =>", call],
			["async (c, next) =>", call],
		]),
	)("rejects middleware %s %s", (head, call) => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = ${head} ${call};
`);
		expect(messages).toEqual([MIDDLEWARE_JSON_MESSAGE]);
	});

	// (2026-12-17, A9) Whatever the context is named, in each form a middleware takes.
	it.each([
		["ctx.json(...) in async (ctx, next) =>", `async (ctx, next) => ctx.json({ error: "x" }, 401)`],
		[
			"context.text(...) in async function d(context: Context, next: Next)",
			`async function d(context: Context, next: Next) {\n\treturn context.text("x", 401);\n}`,
		],
		[
			"c.json(...) in async (c: Context, next: Next) =>",
			`async (c: Context, next: Next) => c.json({ error: "x" }, 401)`,
		],
		["c.body(...) in (c, next) =>", "(c, next) => c.body(null, 401)"],
		[
			"c.html(...) in function d(c, next)",
			`function d(c: Context, next: Next) {\n\treturn c.html("x", 401);\n}`,
		],
	])("rejects %s", (_form, middleware) => {
		const messages = probeMiddleware(`import type { Context, Next } from "hono";

export const probe = ${middleware};
`);
		expect(messages).toEqual([MIDDLEWARE_JSON_MESSAGE]);
	});

	// (2026-12-17, A9) A Response a middleware returns itself bypasses onErrorHandler too.
	it.each([
		`new Response("Unauthorized", { status: 401 })`,
		"new Response",
		`Response.json({ error: "Unauthorized" }, { status: 401 })`,
	])("rejects middleware that returns %s", (response) => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";

export const probe: MiddlewareHandler = async (c, next) => {
	if (c.req.header("x-block")) return ${response};
	await next();
};
`);
		expect(messages).toEqual([MIDDLEWARE_JSON_MESSAGE]);
	});

	it.each([
		[
			"ctx.req.json()",
			`async (ctx: Context, next: Next) => {\n\tctx.set("body", await ctx.req.json());\n\tawait next();\n}`,
		],
		[
			"r.json() on a fetched response",
			`async (c: Context, next: Next) => {\n\tconst r = await fetch("https://example.com");\n\tc.set("body", await r.json());\n\tawait next();\n}`,
		],
		[
			"c.header(...) and c.res.headers.set(...)",
			`async (c: Context, next: Next) => {\n\tc.header("X-Probe", "1");\n\tawait next();\n\tc.res.headers.set("X-Probe-After", "1");\n}`,
		],
		[
			"a one-parameter helper that returns Response.json(...)",
			`(seconds: number): Response =>\n\tResponse.json({ error: "x" }, { status: 429, headers: { "Retry-After": String(seconds) } })`,
		],
	])("allows %s", (_form, code) => {
		const messages = probeMiddleware(`import type { Context, Next } from "hono";

export const probe = ${code};
`);
		expect(messages).toEqual([]);
	});

	// rate-limiter.ts's factory takes two parameters too; its 429 is an HTTPException's res.
	it("allows an HTTPException's res built inside a two-parameter factory", () => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

export const probe = (key: string, { seconds }: { seconds: number }): MiddlewareHandler => {
	return async (c, next) => {
		if (c.req.header(key)) {
			throw new HTTPException(429, { res: Response.json({ retryAfter: seconds }, { status: 429 }) });
		}
		await next();
	};
};
`);
		expect(messages).toEqual([]);
	});

	// rate-limiter.ts's shape: the 429 is a prepared response that onErrorHandler renders.
	it("allows a prepared HTTPException response and the helper that builds it", () => {
		const messages = probeMiddleware(`import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

const throttled = (seconds: number): Response =>
	Response.json({ error: "Too many requests", code: "RATE_LIMITED", retryAfter: seconds }, { status: 429 });

export const probe: MiddlewareHandler = async (c, next) => {
	if (c.req.header("x-block")) throw new HTTPException(429, { res: throttled(60) });
	await next();
};
`);
		expect(messages).toEqual([]);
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
		expect(messages).toEqual([RAW_THROW_MESSAGE]);
	});

	it.each([
		[`${MIDDLEWARE}/error-handler.ts`, "writes every error body"],
		[`${MIDDLEWARE}/rate-limiter.ts`, "throws a prepared 429"],
		[`${MIDDLEWARE}/require-auth.test.ts`, "builds test apps"],
		["apps/data-service/src/hono/handlers/client-handlers.ts", "answers with c.json"],
	])("leaves %s alone (it %s)", (relPath) => {
		expect(pluginMessages(relPath)).toEqual([]);
	});
});
