import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { z } from "zod";
import { onErrorHandler } from "./middleware/error-handler";
import { validate } from "./validation";

// Wired like app.ts, so the hook's AppError is written by onErrorHandler.
const appValidating = (schema: z.ZodType) => {
	const app = new Hono();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	app.post("/", validate("json", schema), (c) => c.json({ valid: c.req.valid("json") }, 200));
	return app;
};

const postJson = (app: Hono, body: unknown) =>
	app.request("/", {
		method: "POST",
		headers: { "Content-Type": "application/json", "x-request-id": "req-v" },
		body: JSON.stringify(body),
	});

describe("validate", () => {
	it("names a nested object's field by its path joined with '.'", async () => {
		const app = appValidating(z.object({ address: z.object({ zip: z.string().min(5) }) }));

		const res = await postJson(app, { address: { zip: "1" } });

		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({
			code: "VALIDATION",
			field: "address.zip",
			requestId: "req-v",
		});
	});

	it("names an array element's field with its index as a segment", async () => {
		const app = appValidating(z.object({ items: z.array(z.object({ name: z.string().min(1) })) }));

		const res = await postJson(app, { items: [{ name: "" }] });

		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ code: "VALIDATION", field: "items.0.name" });
	});

	it("leaves `field` out when the issue's path is empty (an object-level refine)", async () => {
		const app = appValidating(
			z.object({ a: z.string().optional() }).refine((v) => v.a, { error: "Need a" }),
		);

		const res = await postJson(app, {});
		const body = await res.json();

		expect(res.status).toBe(400);
		expect(body).toEqual({ error: "Need a", code: "VALIDATION", requestId: "req-v" });
		expect(body).not.toHaveProperty("field");
	});

	it("answers only the first failing issue, in the schema's key order", async () => {
		const app = appValidating(
			z.object({ a: z.string().min(1, "A is required"), b: z.string().min(1, "B is required") }),
		);

		const res = await postJson(app, { a: "", b: "" });

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: "A is required",
			code: "VALIDATION",
			field: "a",
			requestId: "req-v",
		});
	});

	it("answers 'Invalid request' without a field if a failed parse names no issue", async () => {
		// Zod never fails without an issue; this stands in for a schema that does.
		const noIssues = {
			safeParseAsync: async () => ({ success: false, error: { issues: [] } }),
		} as unknown as z.ZodType;
		const app = appValidating(noIssues);

		const res = await postJson(app, {});
		const body = await res.json();

		expect(res.status).toBe(400);
		expect(body).toEqual({ error: "Invalid request", code: "VALIDATION", requestId: "req-v" });
		expect(body).not.toHaveProperty("field");
	});

	it("hands a valid input to the route as the schema's typed output", async () => {
		const Schema = z.object({ count: z.coerce.number(), tag: z.string().default("none") });
		const app = new Hono();
		app.get("/", validate("query", Schema), (c) => {
			const query = c.req.valid("query");
			expectTypeOf(query).toEqualTypeOf<{ count: number; tag: string }>();
			return c.json(query, 200);
		});

		const res = await app.request("/?count=3");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ count: 3, tag: "none" });
	});
});
