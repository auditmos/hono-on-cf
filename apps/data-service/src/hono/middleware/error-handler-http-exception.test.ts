import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { onErrorHandler } from "./error-handler";

// How onErrorHandler renders an HTTPException. Logging and the generic 500 are
// in error-handler.test.ts.

const makeApp = (throwSomething: () => never) => {
	const app = new Hono<{ Bindings: Env }>();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	app.get("/boom", () => {
		throwSomething();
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

	// The `error` of an HTTPException: its message; when that is empty, the
	// prepared JSON body's `error`; else the prepared text body; else the status text.
	// Prepared responses are built when the row runs, not when the table is.
	it.each<{
		source: string;
		status: 404 | 409 | 418;
		message?: string;
		res?: () => Response;
		error: string;
	}>([
		{
			source: "the message, over a prepared JSON error",
			status: 409,
			message: "From message",
			res: () => Response.json({ error: "From JSON" }),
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
			source: "an empty message: the prepared JSON body's error",
			status: 409,
			res: () => Response.json({ error: "From JSON" }),
			error: "From JSON",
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
		{
			source: "an empty message and a status with no text of its own: Error",
			status: 418,
			error: "Error",
		},
	])("takes error from $source", async ({ status, message, res, error }) => {
		const answered = await answer(status, { message, res: res?.() });

		expect(answered.status).toBe(status);
		expect(((await answered.json()) as { error: unknown }).error).toBe(error);
	});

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
