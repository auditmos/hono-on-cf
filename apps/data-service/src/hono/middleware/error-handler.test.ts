import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
// workerd's node:fs can't read the repository; Vite inlines the file instead.
import exampleVars from "../../../.example.vars?raw";
import { onErrorHandler, SECRET_ENV_KEYS } from "./error-handler";
import { requestId } from "./request-id";

const makeApp = (throwSomething: () => never) => {
	const app = new Hono<{ Bindings: Env }>();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	app.get("/boom", () => {
		throwSomething();
	});
	return app;
};

describe("onErrorHandler", () => {
	it("uses HTTPException status and message", async () => {
		const app = makeApp(() => {
			throw new HTTPException(403, { message: "forbidden" });
		});

		const res = await app.request("/boom");

		expect(res.status).toBe(403);
		const body = (await res.json()) as { error: string; requestId: string };
		expect(body.error).toBe("forbidden");
		expect(typeof body.requestId).toBe("string");
		expect(res.headers.get("x-request-id")).toBe(body.requestId);
	});

	it("falls back to HTTPException response body when message is empty", async () => {
		const app = makeApp(() => {
			throw new HTTPException(418, {
				res: new Response("I'm a teapot", { status: 418 }),
			});
		});

		const res = await app.request("/boom");

		expect(res.status).toBe(418);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("I'm a teapot");
	});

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

/** The secret names `.example.vars` declares, one `KEY=` per line. */
const exampleVarsKeys = (): string[] =>
	exampleVars
		.split("\n")
		.map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line.trim())?.[1])
		.filter((key): key is string => key !== undefined);

describe("SECRET_ENV_KEYS", () => {
	it("names exactly the keys of .example.vars", () => {
		expect(exampleVarsKeys().length).toBeGreaterThan(0);
		expect([...SECRET_ENV_KEYS].sort()).toEqual(exampleVarsKeys().sort());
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
		expect(await res.json()).toEqual({ error: "Upstream down", requestId: "req-503" });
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
		{ status: 401, message: "Unauthorized" },
		{ status: 451, message: "Unavailable For Legal Reasons" }, // the highest 4xx Hono types
	] as const)(
		"never logs an HTTPException of $status and keeps its body",
		async ({ status, message }) => {
			const app = makeMountedApp(() => {
				throw new HTTPException(status, { message });
			});

			const res = await app.request("/clients/42", { headers: { "x-request-id": "req-4xx" } });

			expect(res.status).toBe(status);
			expect(await res.json()).toEqual({ error: message, requestId: "req-4xx" });
			expect(consoleError).not.toHaveBeenCalled();
		},
	);
});
