import { ErrorResponseSchema } from "@repo/data-ops/errors";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { createCorsMiddleware } from "./cors";
import { onErrorHandler } from "./error-handler";

// How onErrorHandler renders an HTTPException. Logging and the generic 500 are
// in error-handler.test.ts.

/**
 * "with CORS" mounts `createCorsMiddleware()` where `app.ts` does. CORS writes
 * `c.res` before the route runs, and once `c.res` exists Hono's setter merges
 * the context's headers back over whatever `onErrorHandler` answers.
 */
type Stack = "bare" | "with CORS";

const STACKS: Stack[] = ["bare", "with CORS"];

/** `throwSomething` gets the context, so a test can set headers on it before the throw. */
const makeApp = (throwSomething: (c: Context) => never, stack: Stack = "bare") => {
	const app = new Hono<{ Bindings: Env }>();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	if (stack === "with CORS") app.use("*", createCorsMiddleware());
	app.get("/boom", (c) => {
		throwSomething(c);
	});
	return app;
};

describe("onErrorHandler with an HTTPException", () => {
	// A 5xx is logged; error-handler.test.ts asserts that record.
	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	/** Answers `/boom` by throwing `new HTTPException(status, options)`. */
	const answer = (
		status: ConstructorParameters<typeof HTTPException>[0],
		options: ConstructorParameters<typeof HTTPException>[1],
	) =>
		makeApp(() => {
			throw new HTTPException(status, options);
		}).request("/boom", { headers: { "x-request-id": "req-http" } });

	it.each([
		{ status: 400, code: "VALIDATION" },
		{ status: 401, code: "UNAUTHORIZED" },
		{ status: 403, code: "FORBIDDEN" },
		{ status: 404, code: "NOT_FOUND" },
		{ status: 409, code: "CONFLICT" },
		{ status: 429, code: "RATE_LIMITED" },
		{ status: 405, code: "BAD_REQUEST" },
		{ status: 418, code: "BAD_REQUEST" },
		{ status: 503, code: "INTERNAL" },
	] as const)("answers status $status with the code $code", async ({ status, code }) => {
		const res = await answer(status, { message: `Thrown with ${status}` });

		expect(res.status).toBe(status);
		expect(res.headers.get("x-request-id")).toBe("req-http");
		expect(await res.json()).toEqual({
			error: `Thrown with ${status}`,
			code,
			requestId: "req-http",
		});
	});

	it("keeps a prepared JSON body's own code, its other fields and its headers, never its requestId", async () => {
		const res = await answer(429, {
			res: Response.json(
				{ error: "Slow down", code: "SLOW_DOWN", retryAfter: 60, requestId: "forged" },
				{ status: 429, headers: { "Retry-After": "60" } },
			),
		});

		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("60");
		expect(await res.json()).toEqual({
			error: "Slow down",
			code: "SLOW_DOWN",
			retryAfter: 60,
			requestId: "req-http",
		});
	});

	it("keeps a prepared response's own headers but not its X-Request-Id or Content-Type", async () => {
		const res = await answer(409, {
			res: new Response("Taken", {
				status: 409,
				headers: { "X-Request-Id": "forged", "Content-Type": "text/plain", "X-Custom": "kept" },
			}),
		});

		expect(res.headers.get("x-request-id")).toBe("req-http");
		expect(res.headers.get("content-type")).toMatch(/^application\/json/);
		expect(res.headers.get("x-custom")).toBe("kept");
		expect(await res.json()).toEqual({ error: "Taken", code: "CONFLICT", requestId: "req-http" });
	});

	// The `error` of an HTTPException, the same in the three Hono templates: the
	// prepared JSON object's non-empty string `error`; else the non-empty message;
	// else the prepared body's text when it is not JSON and not empty; else the
	// status text. Prepared responses are built when the row runs, not when the table is.
	it.each<{
		source: string;
		status: 404 | 409 | 418;
		message?: string;
		res?: () => Response;
		error: string;
	}>([
		{
			source: "a prepared JSON error, over the message",
			status: 409,
			message: "From message",
			res: () => Response.json({ error: "From JSON" }),
			error: "From JSON",
		},
		{
			source: "an empty message: the prepared JSON body's error",
			status: 409,
			res: () => Response.json({ error: "From JSON" }),
			error: "From JSON",
		},
		{
			source: "the message, when the prepared JSON body has no error",
			status: 409,
			message: "From message",
			res: () => Response.json({ detail: "x" }),
			error: "From message",
		},
		{
			source: "the message, when the prepared JSON error is empty",
			status: 409,
			message: "From message",
			res: () => Response.json({ error: "" }),
			error: "From message",
		},
		{
			source: "the message, when the prepared JSON error is not a string",
			status: 409,
			message: "From message",
			res: () => Response.json({ error: 42 }),
			error: "From message",
		},
		{
			source: "the message, over a prepared text body",
			status: 409,
			message: "From message",
			res: () => new Response("From text"),
			error: "From message",
		},
		{
			source: "an empty message and a JSON body without error: the status text",
			status: 409,
			res: () => Response.json({ detail: "x" }),
			error: "Conflict",
		},
		{
			source: "an empty message and a JSON body with an empty error: the status text",
			status: 409,
			res: () => Response.json({ error: "" }),
			error: "Conflict",
		},
		{
			source: "an empty message and a JSON error that is not a string: the status text",
			status: 409,
			res: () => Response.json({ error: 42 }),
			error: "Conflict",
		},
		{
			source: "an empty message and a JSON array body, not its text: the status text",
			status: 409,
			res: () => Response.json(["From array"]),
			error: "Conflict",
		},
		{
			source: "an empty message and a JSON string body, not its text: the status text",
			status: 409,
			res: () => Response.json("From string"),
			error: "Conflict",
		},
		{
			source: "an empty message: the prepared text body",
			status: 418,
			res: () => new Response("I'm a teapot", { status: 418 }),
			error: "I'm a teapot",
		},
		{
			source: "an empty message and an empty prepared body: the status text",
			status: 409,
			res: () => new Response(""),
			error: "Conflict",
		},
		{
			source: "an empty message and no prepared response: the status text",
			status: 404,
			error: "Not Found",
		},
	])("takes error from $source", async ({ status, message, res, error }) => {
		const answered = await answer(status, { message, res: res?.() });

		expect(answered.status).toBe(status);
		expect(((await answered.json()) as { error: unknown }).error).toBe(error);
	});

	// The status text, when nothing the exception carries says more.
	it.each([
		{ status: 400, error: "Bad Request" },
		{ status: 401, error: "Unauthorized" },
		{ status: 403, error: "Forbidden" },
		{ status: 404, error: "Not Found" },
		{ status: 409, error: "Conflict" },
		{ status: 429, error: "Too Many Requests" },
		{ status: 405, error: "Request failed" },
		{ status: 418, error: "Request failed" },
		{ status: 451, error: "Request failed" },
		{ status: 500, error: "Internal server error" },
		{ status: 503, error: "Internal server error" },
	] as const)(
		"answers a bare HTTPException($status) with error $error",
		async ({ status, error }) => {
			const answered = await answer(status, undefined);

			expect(answered.status).toBe(status);
			expect(((await answered.json()) as { error: unknown }).error).toBe(error);
		},
	);

	it.each([
		{
			body: "a prepared body's own code",
			res: () => Response.json({ code: "SLOW_DOWN" }),
			code: "SLOW_DOWN",
		},
		{
			body: "a prepared body without code",
			res: () => Response.json({ error: "x" }),
			code: "RATE_LIMITED",
		},
		{
			body: "a prepared body with an empty code",
			res: () => Response.json({ code: "" }),
			code: "RATE_LIMITED",
		},
		{
			body: "a prepared code that is not a string",
			res: () => Response.json({ code: 7 }),
			code: "RATE_LIMITED",
		},
		{ body: "a prepared text body", res: () => new Response("SLOW_DOWN"), code: "RATE_LIMITED" },
	])("takes code from the status table unless $body says otherwise", async ({ res, code }) => {
		const answered = await answer(429, { message: "Slow down", res: res() });

		expect(((await answered.json()) as { code: unknown }).code).toBe(code);
	});
});

const ORIGIN = "http://localhost:5173"; // allowed by createCorsMiddleware in dev

/**
 * A 401 thrown after `setUp` ran on the context, built from a response with
 * `headers` (and a JSON or text body), answered by the given stack. On the
 * CORS stack it also checks CORS ran, or the row would prove nothing about it.
 */
const answerPrepared = async (
	setUp: (c: Context) => void,
	headers: [string, string][],
	body: "json" | "text",
	stack: Stack,
): Promise<Response> => {
	const res = await makeApp((c) => {
		setUp(c);
		const prepared = new Headers();
		for (const [name, value] of headers) prepared.append(name, value);
		const res =
			body === "json"
				? Response.json({ error: "Who are you?" }, { status: 401, headers: prepared })
				: new Response("Who are you?", { status: 401, headers: prepared });
		throw new HTTPException(401, { res });
	}, stack).request(
		"/boom",
		{ headers: { "x-request-id": "req-headers", Origin: ORIGIN } },
		{ CLOUDFLARE_ENV: "dev" },
	);
	if (stack === "with CORS") expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
	return res;
};

/** The prepared headers that describe the old body, not the JSON answer sent instead. */
const OLD_BODY_HEADERS: [string, string][] = [
	["Content-Encoding", "gzip"],
	["Content-Language", "pl"],
	["Content-Location", "/old"],
	["Content-Disposition", 'attachment; filename="old.txt"'],
	["Content-Range", "bytes 0-1/2"],
	["Transfer-Encoding", "chunked"],
	["ETag", '"abc"'],
	["Last-Modified", "Wed, 21 Oct 2015 07:28:00 GMT"],
];

// The rule (2026-12-17, as tstack-on-cf): no prepared `X-Request-Id`, nor a
// header of the old body (`Content-Type`, `Content-Length`, `OLD_BODY_HEADERS`);
// `Set-Cookie` values add up; `Vary` merges (below); every other name replaces
// the value set on the context before the throw. Every row runs on both stacks.
describe("onErrorHandler with a prepared response's headers", () => {
	const CONTEXT_COOKIES = [[], ["ctx=0"], ["ctx=0", "ctx2=1"]];
	const PREPARED_COOKIES = [[], ["a=1"], ["a=1", "b=2"], ["a=1", "b=2", "c=3"]];
	const BODIES = ["json", "text"] as const;
	const COOKIE_CASES = CONTEXT_COOKIES.flatMap((context) =>
		PREPARED_COOKIES.flatMap((prepared) =>
			BODIES.flatMap((body) => STACKS.map((stack) => ({ context, prepared, body, stack }))),
		),
	);

	it.each(COOKIE_CASES)(
		"answers Set-Cookie $context then $prepared (context, then a prepared $body response, $stack)",
		async ({ context, prepared, body, stack }) => {
			const res = await answerPrepared(
				(c) => {
					for (const cookie of context) c.header("Set-Cookie", cookie, { append: true });
				},
				prepared.map((cookie): [string, string] => ["Set-Cookie", cookie]),
				body,
				stack,
			);

			expect(res.status).toBe(401);
			expect(res.headers.getSetCookie()).toEqual([...context, ...prepared]);
		},
	);

	const HEADER_CASES: {
		name: string;
		context?: string;
		prepared: string[];
		expected: string | null;
	}[] = [
		...OLD_BODY_HEADERS.map(([name, value]) => ({ name, prepared: [value], expected: null })),
		{ name: "ETag", context: '"ctx"', prepared: ['"abc"'], expected: '"ctx"' },
		{ name: "X-Custom", prepared: ["p"], expected: "p" },
		{ name: "X-Custom", context: "ctx", prepared: [], expected: "ctx" },
		{ name: "X-Custom", context: "ctx", prepared: ["p"], expected: "p" },
		{ name: "WWW-Authenticate", prepared: ["Bearer", "Basic"], expected: "Bearer, Basic" },
		{ name: "Retry-After", context: "30", prepared: ["60"], expected: "60" },
		{ name: "Content-Type", prepared: ["text/plain"], expected: "application/json" },
		{ name: "X-Request-Id", prepared: ["forged"], expected: "req-headers" },
		{ name: "X-Request-Id", context: "forged", prepared: ["forged"], expected: "req-headers" },
	];

	const HEADER_ROWS = HEADER_CASES.flatMap((row) =>
		BODIES.flatMap((body) => STACKS.map((stack) => ({ ...row, body, stack }))),
	);

	it.each(HEADER_ROWS)(
		"answers $name: $expected from context $context and prepared $prepared ($body body, $stack)",
		async ({ name, context, prepared, expected, body, stack }) => {
			const res = await answerPrepared(
				(c) => {
					if (context !== undefined) c.header(name, context);
				},
				prepared.map((value): [string, string] => [name, value]),
				body,
				stack,
			);

			expect(res.headers.get(name)).toBe(expected);
		},
	);

	it.each(STACKS)(
		"never copies a prepared Content-Length onto the JSON answer (%s)",
		async (stack) => {
			const res = await answerPrepared(() => {}, [["Content-Length", "999"]], "text", stack);
			const text = await res.text();

			expect(res.headers.get("content-length")).not.toBe("999");
			expect(JSON.parse(text)).toEqual({
				error: "Who are you?",
				code: "UNAUTHORIZED",
				requestId: "req-headers",
			});
		},
	);
});

// The rule (2026-12-17, as tstack-on-cf): a prepared `Vary` is merged into the
// context's, each value once whatever its case, keeping the spelling and order
// it was first seen in. Behind CORS, Hono's `cors` appends its own `Origin`
// after the answer is written, so that stack's answers end with it.
describe("onErrorHandler with a prepared Vary", () => {
	const VARY_CASES: { context?: string; prepared: string[]; merged: string | null }[] = [
		{ prepared: ["Accept"], merged: "Accept" },
		{ prepared: [""], merged: null },
		{ context: "Accept-Encoding", prepared: [], merged: "Accept-Encoding" },
		{ context: "Accept-Encoding", prepared: [""], merged: "Accept-Encoding" },
		{ context: "Accept-Encoding", prepared: ["Accept"], merged: "Accept-Encoding, Accept" },
		{ context: "Accept-Encoding", prepared: ["*"], merged: "Accept-Encoding, *" },
		{
			context: "Accept-Encoding, Cookie",
			prepared: ["accept-encoding ,Accept,, COOKIE"],
			merged: "Accept-Encoding, Cookie, Accept",
		},
		{
			context: "Accept-Encoding",
			prepared: ["Accept", "accept"],
			merged: "Accept-Encoding, Accept",
		},
	];
	const VARY_ROWS = VARY_CASES.flatMap((row) =>
		(["json", "text"] as const).flatMap((body) => STACKS.map((stack) => ({ ...row, body, stack }))),
	);

	it.each(VARY_ROWS)(
		"answers Vary $merged from context $context and prepared $prepared ($body body, $stack)",
		async ({ context, prepared, merged, body, stack }) => {
			const res = await answerPrepared(
				(c) => {
					if (context !== undefined) c.header("Vary", context);
				},
				prepared.map((value): [string, string] => ["Vary", value]),
				body,
				stack,
			);

			const corsVary = merged === null ? "Origin" : `${merged}, Origin`;
			expect(res.headers.get("vary")).toBe(stack === "with CORS" ? corsVary : merged);
		},
	);
});

// The rule: every body onErrorHandler writes parses with ErrorResponseSchema,
// so a prepared `field` is kept exactly when that schema's `field` accepts it.
describe("onErrorHandler with a prepared body's field", () => {
	const FIELDS: { form: string; value?: unknown; kept: boolean }[] = [
		{ form: "absent", kept: false },
		{ form: '"email"', value: "email", kept: true },
		{ form: '"address.zip"', value: "address.zip", kept: true },
		{ form: '""', value: "", kept: true },
		{ form: "7", value: 7, kept: false },
		{ form: "0", value: 0, kept: false },
		{ form: "null", value: null, kept: false },
		{ form: "true", value: true, kept: false },
		{ form: "false", value: false, kept: false },
		{ form: '{ "a": 1 }', value: { a: 1 }, kept: false },
		{ form: '["a"]', value: ["a"], kept: false },
	];

	// Where `field` can stand: beside nothing, beside `error`, beside `error` and
	// `code`, under an exception that has its own message, and in a 5xx.
	const PLACES: {
		place: string;
		status: 401 | 503;
		message?: string;
		body: Record<string, unknown>;
	}[] = [
		{ place: "alone", status: 401, body: {} },
		{ place: "beside error", status: 401, body: { error: "Bad field" } },
		{ place: "beside error and code", status: 401, body: { error: "Bad field", code: "OWN" } },
		{ place: "under a message", status: 401, message: "From message", body: {} },
		{ place: "in a 503", status: 503, body: { error: "Bad field" } },
	];

	const CASES = FIELDS.flatMap((field) => PLACES.map((place) => ({ ...field, ...place })));

	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	it.each(CASES)(
		"keeps field $form only if a string ($place)",
		async ({ value, kept, status, message, body }) => {
			const prepared = value === undefined && !kept ? body : { ...body, field: value };
			const res = await makeApp(() => {
				throw new HTTPException(status, {
					message,
					res: Response.json(prepared, { status }),
				});
			}).request("/boom", { headers: { "x-request-id": "req-field" } });

			const answered = (await res.json()) as Record<string, unknown>;
			expect(ErrorResponseSchema.safeParse(answered).success).toBe(true);
			expect(answered.requestId).toBe("req-field");
			if (kept) expect(answered).toHaveProperty("field", value);
			else expect(answered).not.toHaveProperty("field");
		},
	);
});
