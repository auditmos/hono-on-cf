import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { onErrorHandler } from "./error-handler";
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
});
