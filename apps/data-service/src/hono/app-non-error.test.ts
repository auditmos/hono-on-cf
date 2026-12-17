import { env } from "cloudflare:workers";
import { ErrorResponseSchema } from "@repo/data-ops/errors";
import { App } from "./app";

/**
 * Hono hands `onError` only an `Error` (`compose`, `#handleError`), so a thrown
 * string would skip `onErrorHandler` and reach Cloudflare's own 500, with no
 * record. Contract point 6 (2026-12-17): it is logged as `NonError`, its text
 * redacted, and answered as the generic 500. Better Auth is stubbed at the
 * module boundary: its router is the route handler that throws, and its
 * session lookup throws inside `requireAuth()`, a middleware.
 */
const thrown = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("@repo/data-ops/auth/server", () => ({
	getAuth: () => ({
		handler: async () => {
			throw thrown.value;
		},
		api: {
			getSession: async () => {
				throw thrown.value;
			},
		},
	}),
}));

const SECRET = "non-error-db-password-0";
const ORIGIN = "http://localhost:5173"; // allowed by createCorsMiddleware in dev
const workerEnv: Env = Object.assign({}, env, { DATABASE_PASSWORD: SECRET });

const ROUTER = { method: "POST", path: "/api/auth/sign-in/email", route: "/api/auth/*" };
const MIDDLEWARE = { method: "GET", path: "/clients/42", route: "/clients/:id" };

describe("App answers a thrown value that is not an Error", () => {
	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	it.each([
		{
			case: "a string thrown from a route handler",
			at: ROUTER,
			value: `router lost ${SECRET}`,
			logged: { name: "NonError", message: "router lost [redacted]" },
		},
		{
			case: "a string thrown from a middleware",
			at: MIDDLEWARE,
			value: `session lookup lost ${SECRET}`,
			logged: { name: "NonError", message: "session lookup lost [redacted]" },
		},
		{
			case: "a plain object thrown from a middleware",
			at: MIDDLEWARE,
			value: { reason: SECRET },
			logged: { name: "NonError", message: "[object Object]" },
		},
		{
			// `catchNonError` rethrows an Error, so `onError` answers it once, as before.
			case: "an Error thrown from a middleware",
			at: MIDDLEWARE,
			value: new Error(`session lookup lost ${SECRET}`),
			logged: {
				name: "Error",
				message: "session lookup lost [redacted]",
				stack: expect.stringContaining("session lookup lost [redacted]"),
			},
		},
	])("$case: the generic 500 and one record", async ({ at, value, logged }) => {
		thrown.value = value;

		const res = await App.request(
			at.path,
			{ method: at.method, headers: { Origin: ORIGIN, "cf-connecting-ip": "198.51.100.60" } },
			workerEnv,
		);

		expect(res.status).toBe(500);
		expect(res.headers.get("content-type")).toMatch(/^application\/json/);
		const requestId = res.headers.get("x-request-id");
		expect(requestId).toBeTruthy();
		const body: unknown = await res.json();
		expect(body).toEqual({ error: "Internal server error", code: "INTERNAL", requestId });
		expect(ErrorResponseSchema.safeParse(body).success).toBe(true);
		expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);

		expect(consoleError).toHaveBeenCalledTimes(1);
		const args = consoleError.mock.calls[0] ?? [];
		expect(args).toHaveLength(1);
		expect(String(args[0])).not.toContain(SECRET);
		expect(JSON.parse(String(args[0]))).toEqual({
			message: "unhandled_error",
			requestId,
			method: at.method,
			route: at.route,
			error: logged,
		});
	});

	/**
	 * Contract point 6 (2026-12-17, A5): `catchNonError` sits after the
	 * middlewares that only add headers, so CORS finishes on its 500 as it does on
	 * the one `onError` writes. Hono's `cors` appends `Vary: Origin` after
	 * `next()`, which a value unwinding through it would skip.
	 */
	it.each([
		{ case: "a route handler", at: ROUTER },
		{ case: "a middleware", at: MIDDLEWARE },
	])("a string thrown from $case gets the headers an Error thrown there gets", async ({ at }) => {
		const headersFor = async (value: unknown): Promise<[string, string][]> => {
			thrown.value = value;
			const res = await App.request(
				at.path,
				{
					method: at.method,
					headers: {
						Origin: ORIGIN,
						"X-Request-Id": "non-error-headers",
						"cf-connecting-ip": "198.51.100.61",
					},
				},
				workerEnv,
			);
			expect(res.status).toBe(500);
			return [...res.headers].filter(([name]) => name !== "content-length");
		};

		const forError = await headersFor(new Error("lookup lost"));
		const forString = await headersFor("lookup lost");

		expect(forError).toContainEqual(["vary", "Origin"]);
		expect(forString).toEqual(forError);
	});
});
