import { env } from "cloudflare:workers";
import { ErrorResponseSchema } from "@repo/data-ops/errors";
import { App } from "./app";

// Better Auth's own answer for a path it doesn't know: `{ message, code }`, not
// the contract body. Stubbed at the module boundary, since App never calls setAuth().
const betterAuthHandler = vi.fn(async () =>
	Response.json({ message: "Not Found", code: "NOT_FOUND" }, { status: 404 }),
);

vi.mock("@repo/data-ops/auth/server", () => ({
	getAuth: () => ({ handler: betterAuthHandler }),
}));

const ORIGIN = "http://localhost:5173"; // allowed by createCorsMiddleware in dev

/**
 * The rule: a request no route answers is thrown as `HTTPException(404)` from
 * `App.notFound`, so `onErrorHandler` writes it like every other error body,
 * with the request id and CORS headers. A 4xx is never logged.
 */
describe("App answers a request no route matches with the contract body", () => {
	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		betterAuthHandler.mockClear();
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	it.each([
		{ request: "an unknown path", method: "GET", path: "/no-such-route" },
		{ request: "an unknown path under a known prefix", method: "GET", path: "/health/nope" },
		{ request: "a wrong method on a known path", method: "PATCH", path: "/health/live" },
		{ request: "a wrong method on a known pattern", method: "PATCH", path: "/clients/42" },
	])("answers $request ($method $path) with 404 NOT_FOUND", async ({ method, path }) => {
		const res = await App.request(path, { method, headers: { Origin: ORIGIN } }, env);

		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).toMatch(/^application\/json/);
		const requestId = res.headers.get("x-request-id");
		expect(requestId).toBeTruthy();
		const body: unknown = await res.json();
		expect(body).toEqual({ error: "Not Found", code: "NOT_FOUND", requestId });
		expect(ErrorResponseSchema.safeParse(body).success).toBe(true);
		expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("puts the caller's well-formed X-Request-Id in the 404 body", async () => {
		const res = await App.request(
			"/no-such-route",
			{ headers: { "x-request-id": "req-404" } },
			env,
		);

		expect(res.headers.get("x-request-id")).toBe("req-404");
		expect(await res.json()).toEqual({
			error: "Not Found",
			code: "NOT_FOUND",
			requestId: "req-404",
		});
	});

	it.each(["GET", "POST", "PATCH"])(
		"leaves /api/auth/* to Better Auth: %s on a path it doesn't know gets its own answer",
		async (method) => {
			const res = await App.request(
				"/api/auth/no-such-endpoint",
				{ method, headers: { "cf-connecting-ip": "198.51.100.40" } },
				env,
			);

			expect(betterAuthHandler).toHaveBeenCalledOnce();
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ message: "Not Found", code: "NOT_FOUND" });
		},
	);
});
