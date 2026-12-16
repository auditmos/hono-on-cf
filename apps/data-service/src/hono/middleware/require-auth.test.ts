import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { onErrorHandler } from "./error-handler";

const mockGetSession = vi.fn();

vi.mock("@repo/data-ops/auth/server", () => ({
	getAuth: () => ({
		api: {
			getSession: mockGetSession,
		},
	}),
}));

// Wired like app.ts: a short-circuit reaches the caller through onErrorHandler,
// so the body carries the request's correlation id.
const makeApp = async () => {
	const { requireAuth } = await import("./require-auth");
	const app = new Hono();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	app.use("/*", requireAuth());
	return app;
};

describe("requireAuth", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns 401 when no Authorization header is present", async () => {
		const app = await makeApp();
		app.get("/protected", (c) => c.json({ ok: true }));

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request("/protected");

		expect(res.status).toBe(401);
	});

	it("returns 401 with the request id when token is invalid/unknown", async () => {
		const app = await makeApp();
		app.get("/protected", (c) => c.json({ ok: true }));

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request("/protected", {
			headers: { Authorization: "Bearer invalid-token", "x-request-id": "req-401" },
		});

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			error: "Unauthorized",
			code: "UNAUTHORIZED",
			requestId: "req-401",
		});
		expect(res.headers.get("x-request-id")).toBe("req-401");
	});

	it("returns 403 with the request id when user is not approved", async () => {
		const app = await makeApp();
		app.get("/protected", (c) => c.json({ ok: true }));

		mockGetSession.mockResolvedValueOnce({
			session: { id: "sess-1", userId: "user-1", token: "tok" },
			user: {
				id: "user-1",
				email: "test@example.com",
				name: "Test",
				approved: false,
			},
		});

		const res = await app.request("/protected", {
			headers: { Authorization: "Bearer valid-token", "x-request-id": "req-403" },
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Account not approved",
			code: "NOT_APPROVED",
			requestId: "req-403",
		});
	});

	it("passes through and sets session on context when user is approved", async () => {
		const app = await makeApp();

		const sessionData = {
			session: { id: "sess-1", userId: "user-1", token: "tok" },
			user: {
				id: "user-1",
				email: "test@example.com",
				name: "Test User",
				approved: true,
			},
		};
		mockGetSession.mockResolvedValueOnce(sessionData);

		let capturedSession: unknown;
		app.get("/protected", (c) => {
			capturedSession = c.get("session");
			return c.json({ ok: true });
		});

		const res = await app.request("/protected", {
			headers: { Authorization: "Bearer valid-token" },
		});

		expect(res.status).toBe(200);
		expect(capturedSession).toEqual(sessionData);
	});
});
