import { env } from "cloudflare:workers";
import { App } from "./app";

// cloudflare.config.ts, dev environment: RATE_LIMIT_AUTH is 20 requests per 60s.
const AUTH_LIMIT = 20;

// Auth is never initialized here, so the handler behind the limiter fails with a
// 500. That is the point: these assertions are about which middleware the route
// is wired to, and a 500 proves the request reached the handler rather than
// being turned away by the limiter.
const signIn = (ip: string) =>
	App.request(
		"/api/auth/sign-in/email",
		{
			method: "POST",
			headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
			body: JSON.stringify({ email: "a@example.com", password: "pass" }),
		},
		env,
	);

describe("App middleware wiring", () => {
	it("rate limits /api/auth/* once the configured limit is exceeded", async () => {
		const ip = "198.51.100.1";

		for (let i = 0; i < AUTH_LIMIT; i++) {
			expect((await signIn(ip)).status).not.toBe(429);
		}

		const res = await signIn(ip);

		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("60");
		expect(await res.json()).toEqual({
			error: "Too many requests",
			code: "RATE_LIMITED",
			retryAfter: 60,
			requestId: res.headers.get("X-Request-Id"),
		});
	});

	it("leaves the liveness probe unmetered", async () => {
		const ip = "198.51.100.2";

		for (let i = 0; i <= AUTH_LIMIT; i++) {
			const res = await App.request("/health/live", { headers: { "cf-connecting-ip": ip } }, env);
			expect(res.status).toBe(200);
		}
	});

	// Validation fails before the service runs, so no database is needed.
	it("answers GET /clients?limit=abc with the VALIDATION body, behind CORS", async () => {
		const res = await App.request(
			"/clients?limit=abc",
			{ headers: { "x-request-id": "req-app-limit" } },
			env,
		);

		expect(res.status).toBe(400);
		expect(res.headers.get("x-request-id")).toBe("req-app-limit");
		expect(await res.json()).toEqual({
			error: expect.any(String),
			code: "VALIDATION",
			field: "limit",
			requestId: "req-app-limit",
		});
	});
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CF_RAY = "8f1e2d3c4b5a6978-WAW";

describe("App request id", () => {
	let consoleError: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleError.mockRestore();
	});

	// Auth is never initialized here, so `requireAuth()` on GET /clients/:id
	// throws and every request ends in onErrorHandler's 500: one response carries
	// the id in its header and its body, and one log record carries it too.
	const idsOfFailedRequest = async (headers: Record<string, string>) => {
		const res = await App.request("/clients/42", { headers }, env);
		expect(res.status).toBe(500);
		const body = (await res.json()) as { requestId: unknown };
		expect(consoleError).toHaveBeenCalledTimes(1);
		const record = JSON.parse(String(consoleError.mock.calls[0]?.[0])) as { requestId: unknown };
		return {
			header: res.headers.get("x-request-id"),
			body: body.requestId,
			logged: record.requestId,
		};
	};

	// The rule: a caller's X-Request-Id is kept when it is at most 255 characters
	// of [A-Za-z0-9_=-]; otherwise cf-ray; otherwise a fresh UUID.
	const CALLER_IDS: { name: string; sent: string | undefined; kept: boolean }[] = [
		{ name: "abc-123_x=", sent: "abc-123_x=", kept: true },
		{ name: "ABC-123_X=", sent: "ABC-123_X=", kept: true },
		{ name: "255 × a", sent: "a".repeat(255), kept: true },
		{ name: "256 × a", sent: "a".repeat(256), kept: false },
		{ name: "a b", sent: "a b", kept: false },
		{ name: "<script>", sent: "<script>", kept: false },
		{ name: "a.b", sent: "a.b", kept: false },
		{ name: "an empty id", sent: "", kept: false },
		{ name: "no id", sent: undefined, kept: false },
	];
	const RAYS: { ray: string; cfRay: string | undefined }[] = [
		{ ray: "with cf-ray", cfRay: CF_RAY },
		{ ray: "without cf-ray", cfRay: undefined },
	];
	const CASES = CALLER_IDS.flatMap((id) => RAYS.map((ray) => ({ ...id, ...ray })));

	it.each(CASES)(
		"$name, $ray: header, body and log carry the same id",
		async ({ sent, kept, cfRay }) => {
			const headers: Record<string, string> = {};
			if (sent !== undefined) headers["x-request-id"] = sent;
			if (cfRay !== undefined) headers["cf-ray"] = cfRay;

			const expected = kept ? sent : (cfRay ?? expect.stringMatching(UUID));

			expect(await idsOfFailedRequest(headers)).toEqual({
				header: expected,
				body: expected,
				logged: expected,
			});
		},
	);

	it("gives one unexpected failure the same id in its header, its body and its log record", async () => {
		const { header, body, logged } = await idsOfFailedRequest({});

		expect(header).toMatch(UUID);
		expect(body).toBe(header);
		expect(logged).toBe(header);
	});

	it("applies the same rule to a successful response", async () => {
		const kept = await App.request(
			"/health/live",
			{ headers: { "x-request-id": "abc-123_x=" } },
			env,
		);
		const replaced = await App.request(
			"/health/live",
			{ headers: { "x-request-id": "<script>" } },
			env,
		);

		expect(kept.headers.get("x-request-id")).toBe("abc-123_x=");
		expect(replaced.headers.get("x-request-id")).toMatch(UUID);
	});
});
