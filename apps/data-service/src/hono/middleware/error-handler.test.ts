import { AppError } from "@repo/data-ops/errors";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
// workerd's node:fs can't read the repository; Vite inlines the file instead.
import exampleVars from "../../../.example.vars?raw";
import { onErrorHandler, SECRET_ENV_KEYS } from "./error-handler";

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
	// A 5xx is logged; the logging describe below asserts that record.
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

describe("onErrorHandler", () => {
	it("answers a generic Error with the generic 500 body, never its message", async () => {
		// Drizzle's message for a failed query is the SQL plus the row's values.
		const app = makeApp(() => {
			throw new Error("Failed query: select * from clients\nparams: ada@example.com");
		});

		const res = await app.request("/boom");

		expect(res.status).toBe(500);
		const text = await res.text();
		expect(text).not.toContain("select");
		expect(text).not.toContain("ada@example.com");
		const requestId = res.headers.get("x-request-id");
		expect(requestId).toBeTruthy();
		expect(JSON.parse(text)).toEqual({
			error: "Internal server error",
			code: "INTERNAL",
			requestId,
		});
	});
});

/** The secret names a vars file declares, read as `secretTemplateKeys()` in `scripts/worker-config.test.ts` does. */
const keysOf = (text: string): string[] =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#") && line.includes("="))
		.map((line) => line.split("=")[0]?.trim())
		.filter((key): key is string => Boolean(key));

const exampleVarsKeys = (): string[] => keysOf(exampleVars);

describe("SECRET_ENV_KEYS", () => {
	it("names exactly the keys of .example.vars", () => {
		expect(exampleVarsKeys().length).toBeGreaterThan(0);
		expect([...SECRET_ENV_KEYS].sort()).toEqual(exampleVarsKeys().sort());
	});
});

describe("keysOf, the .example.vars key extraction", () => {
	// The grammar `sync-secrets.sh` pushes secrets by and `secretTemplateKeys()`
	// in `scripts/worker-config.test.ts` reads: on a line that is not blank, does
	// not start with `#` and contains `=`, the trimmed text before the first `=`.
	// Neither can be imported into workerd, so the table pins this copy to it.
	const FORMS: { line: string; key: string | null }[] = [
		{ line: "NEW_SECRET=x", key: "NEW_SECRET" },
		{ line: "  NEW_SECRET=x", key: "NEW_SECRET" },
		{ line: "\tNEW_SECRET=x", key: "NEW_SECRET" },
		{ line: "NEW_SECRET =x", key: "NEW_SECRET" },
		{ line: "NEW_SECRET = x", key: "NEW_SECRET" },
		{ line: "NEW_SECRET=x  ", key: "NEW_SECRET" },
		{ line: "NEW_SECRET=x\r", key: "NEW_SECRET" },
		{ line: "NEW_SECRET=", key: "NEW_SECRET" },
		{ line: "NEW_SECRET=a=b", key: "NEW_SECRET" },
		{ line: "new_secret=x", key: "new_secret" },
		{ line: "newSecret=x", key: "newSecret" },
		{ line: "_NEW_SECRET=x", key: "_NEW_SECRET" },
		{ line: "NEW-SECRET=x", key: "NEW-SECRET" },
		{ line: "1NEW_SECRET=x", key: "1NEW_SECRET" },
		{ line: "export NEW_SECRET=x", key: "export NEW_SECRET" },
		{ line: "DATABASE_HOST=again", key: "DATABASE_HOST" },
		{ line: "# NEW_SECRET=x", key: null },
		{ line: "#NEW_SECRET=x", key: null },
		{ line: "  # NEW_SECRET=x", key: null },
		{ line: "NEW_SECRET", key: null },
		{ line: "", key: null },
		{ line: "   ", key: null },
		{ line: "=x", key: null },
		{ line: " = x", key: null },
	];

	const lines = exampleVars.split("\n");
	const POSITIONS: { position: string; insert: (line: string) => string }[] = [
		{ position: "first", insert: (line) => [line, ...lines].join("\n") },
		{
			position: "middle",
			insert: (line) => {
				const half = Math.floor(lines.length / 2);
				return [...lines.slice(0, half), line, ...lines.slice(half)].join("\n");
			},
		},
		{ position: "last, no newline after", insert: (line) => [...lines, line].join("\n") },
	];

	const CASES = FORMS.flatMap((form) => POSITIONS.map((place) => ({ ...form, ...place })));

	// A line that declares a key adds one to the list, so `names exactly the keys
	// of .example.vars` fails until SECRET_ENV_KEYS names it too.
	it.each(CASES)("reads $line as $key at the $position line", ({ line, key, insert }) => {
		const expected = key === null ? [...SECRET_ENV_KEYS] : [...SECRET_ENV_KEYS, key];

		expect(keysOf(insert(line)).sort()).toEqual(expected.sort());
	});
});

describe("onErrorHandler logging", () => {
	const DB_ERROR = "Failed query: select * from clients\nparams: ada@example.com";

	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	/** Mounts a clients router at `/clients`, as `app.ts` does. */
	const makeMountedApp = (throwSomething: () => never) => {
		const clients = new Hono<{ Bindings: Env }>();
		clients.get("/:id", () => {
			throwSomething();
		});
		const app = new Hono<{ Bindings: Env }>();
		app.use("*", requestId());
		app.onError(onErrorHandler);
		app.route("/clients", clients);
		return app;
	};

	/** The one record logged, parsed; fails unless exactly one string argument was passed once. */
	const loggedRecord = (): unknown => {
		expect(consoleError).toHaveBeenCalledTimes(1);
		const args = consoleError.mock.calls[0] ?? [];
		expect(args).toHaveLength(1);
		expect(typeof args[0]).toBe("string");
		return JSON.parse(args[0] as string);
	};

	it("logs one unhandled_error record with the matched route pattern, not the URL", async () => {
		const app = makeMountedApp(() => {
			throw new Error(DB_ERROR);
		});

		const res = await app.request("/clients/42");

		expect(res.status).toBe(500);
		expect(loggedRecord()).toEqual({
			message: "unhandled_error",
			requestId: res.headers.get("x-request-id"),
			method: "GET",
			route: "/clients/:id",
			error: { name: "Error", message: DB_ERROR, stack: expect.stringContaining(DB_ERROR) },
		});
	});

	/** The logged `error` of a 500 thrown with `message`, under the given env bindings only. */
	const loggedErrorUnder = async (
		message: string,
		bindings: Record<string, string>,
	): Promise<{ message: string; stack: string }> => {
		const app = makeMountedApp(() => {
			throw new Error(message);
		});
		// Only these bindings, so a value in a local .dev.vars can't redact anything here.
		const res = await app.request("/clients/42", {}, bindings);
		expect(res.status).toBe(500);
		return (loggedRecord() as { error: { message: string; stack: string } }).error;
	};

	it("replaces secret values of 8 or more characters with [redacted] in message and stack", async () => {
		const password = "pgpass08"; // exactly 8: the bound
		const authSecret = "better-auth-secret-0123456789";

		const logged = await loggedErrorUnder(`auth ${authSecret} rejected; password ${password}`, {
			DATABASE_PASSWORD: password,
			BETTER_AUTH_SECRET: authSecret,
		});

		expect(logged.message).toBe("auth [redacted] rejected; password [redacted]");
		expect(logged.stack).toContain("auth [redacted] rejected; password [redacted]");
		for (const secret of [password, authSecret]) {
			expect(logged.message).not.toContain(secret);
			expect(logged.stack).not.toContain(secret);
		}
	});

	it("leaves a secret value of 7 characters as it is", async () => {
		const logged = await loggedErrorUnder("password pgpass7 rejected", {
			DATABASE_PASSWORD: "pgpass7",
		});

		expect(logged.message).toBe("password pgpass7 rejected");
		expect(logged.stack).toContain("password pgpass7 rejected");
	});

	it("redacts the value of every key in .example.vars", async () => {
		const bindings = Object.fromEntries(exampleVarsKeys().map((key) => [key, `value-of-${key}`]));

		const logged = await loggedErrorUnder(Object.values(bindings).join(" "), bindings);

		expect(logged.message).toBe(
			exampleVarsKeys()
				.map(() => "[redacted]")
				.join(" "),
		);
	});

	it("redacts a secret that contains another whole, leaving no tail of it", async () => {
		const logged = await loggedErrorUnder("token s3cretpass-and-more", {
			DATABASE_PASSWORD: "s3cretpass",
			BETTER_AUTH_SECRET: "s3cretpass-and-more",
		});

		expect(logged.message).toBe("token [redacted]");
	});

	it("logs an HTTPException of 503 the same way and keeps its body", async () => {
		const app = makeMountedApp(() => {
			throw new HTTPException(503, { message: "Upstream down" });
		});

		const res = await app.request("/clients/42", { headers: { "x-request-id": "req-503" } });

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({
			error: "Upstream down",
			code: "INTERNAL",
			requestId: "req-503",
		});
		expect(loggedRecord()).toEqual({
			message: "unhandled_error",
			requestId: "req-503",
			method: "GET",
			route: "/clients/:id",
			error: {
				name: "HTTPException",
				message: "Upstream down",
				stack: expect.stringContaining("Upstream down"),
			},
		});
	});

	it("logs an HTTPException at the 500 bound", async () => {
		const app = makeMountedApp(() => {
			throw new HTTPException(500, { message: "Bound" });
		});

		const res = await app.request("/clients/42");

		expect(res.status).toBe(500);
		expect(loggedRecord()).toMatchObject({ error: { name: "HTTPException", message: "Bound" } });
	});

	it.each([
		{ status: 401, message: "Unauthorized", code: "UNAUTHORIZED" },
		// the highest 4xx Hono types
		{ status: 451, message: "Unavailable For Legal Reasons", code: "BAD_REQUEST" },
	] as const)(
		"never logs an HTTPException of $status and keeps its body",
		async ({ status, message, code }) => {
			const app = makeMountedApp(() => {
				throw new HTTPException(status, { message });
			});

			const res = await app.request("/clients/42", { headers: { "x-request-id": "req-4xx" } });

			expect(res.status).toBe(status);
			expect(await res.json()).toEqual({ error: message, code, requestId: "req-4xx" });
			expect(consoleError).not.toHaveBeenCalled();
		},
	);

	it("renders an AppError as { error, code, field, requestId } with its status and never logs it", async () => {
		const app = makeMountedApp(() => {
			throw new AppError("Email already exists", "CONFLICT", 409, "email");
		});

		const res = await app.request("/clients/42", { headers: { "x-request-id": "req-409" } });

		expect(res.status).toBe(409);
		expect(res.headers.get("x-request-id")).toBe("req-409");
		expect(await res.json()).toEqual({
			error: "Email already exists",
			code: "CONFLICT",
			field: "email",
			requestId: "req-409",
		});
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("leaves field out of an AppError's body when it has none", async () => {
		const app = makeMountedApp(() => {
			throw new AppError("Client not found", "NOT_FOUND", 404);
		});

		const res = await app.request("/clients/42", { headers: { "x-request-id": "req-404" } });

		expect(res.status).toBe(404);
		const body = await res.json();
		expect(body).toEqual({ error: "Client not found", code: "NOT_FOUND", requestId: "req-404" });
		expect(body).not.toHaveProperty("field");
		expect(consoleError).not.toHaveBeenCalled();
	});
});
