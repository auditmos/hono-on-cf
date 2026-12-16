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
