import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { onErrorHandler } from "../middleware/error-handler";

const mockGetSession = vi.fn();
const mockGetClients = vi.fn();
const mockGetClient = vi.fn();
const mockCreateClient = vi.fn();
const mockUpdateClient = vi.fn();
const mockDeleteClient = vi.fn();

vi.mock("@repo/data-ops/auth/server", () => ({
	getAuth: () => ({
		api: { getSession: mockGetSession },
	}),
}));

// Mocked at the database boundary, so every request runs the real service and
// proves how it maps what data-ops returns or throws. The schemas stay real.
vi.mock("@repo/data-ops/client", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/data-ops/client")>()),
	getClients: mockGetClients,
	getClient: mockGetClient,
	createClient: mockCreateClient,
	updateClient: mockUpdateClient,
	deleteClient: mockDeleteClient,
}));

const APPROVED_SESSION = {
	session: { id: "sess-1", userId: "user-1", token: "tok" },
	user: { id: "user-1", email: "a@example.com", name: "A", approved: true },
};

const UNAPPROVED_SESSION = {
	session: { id: "sess-2", userId: "user-2", token: "tok2" },
	user: { id: "user-2", email: "b@example.com", name: "B", approved: false },
};

// Version 4 UUIDs: Zod 4's `z.uuid()` rejects a version-0 id such as 00000000-…-000000000001.
const VALID_UUID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const UNKNOWN_UUID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const CLIENT = { id: VALID_UUID, name: "Test", surname: "User", email: "t@example.com" };

const NOT_FOUND_BODY = (id: string) => ({
	error: "Client not found",
	code: "NOT_FOUND",
	requestId: id,
});

const CONFLICT_BODY = (id: string) => ({
	error: "Email already exists",
	code: "CONFLICT",
	field: "email",
	requestId: id,
});

/** What Drizzle throws for a failed query: the SQL in `message`, the pg error in `cause`. */
const drizzleQueryError = (pgCode: string) =>
	new Error("Failed query: insert into clients\nparams: t@example.com", {
		cause: Object.assign(new Error("duplicate key value violates unique constraint"), {
			code: pgCode,
		}),
	});

// Wired like app.ts, so every error body is written by onErrorHandler.
const makeApp = async () => {
	const { default: clients } = await import("./client-handlers");
	const app = new Hono();
	app.use("*", requestId());
	app.onError(onErrorHandler);
	return app.route("/clients", clients);
};

const authed = (requestIdHeader: string, init: RequestInit = {}): RequestInit => ({
	...init,
	headers: {
		Authorization: "Bearer tok",
		"Content-Type": "application/json",
		"x-request-id": requestIdHeader,
	},
});

describe("client handlers", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("GET / answers 200 { data, pagination } as data-ops returned it, without auth", async () => {
		const app = await makeApp();
		const list = {
			data: [CLIENT],
			pagination: { total: 1, limit: 10, offset: 0, hasMore: false },
		};
		mockGetClients.mockResolvedValueOnce(list);

		const res = await app.request("/clients");

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(list);
	});

	it("GET /:id answers 200 with the client as-is", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockGetClient.mockResolvedValueOnce(CLIENT);

		const res = await app.request(`/clients/${VALID_UUID}`, authed("req-get"));

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(CLIENT);
	});

	it("GET /:id answers 404 { error, code, requestId } for an unknown client", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockGetClient.mockResolvedValueOnce(null);

		const res = await app.request(`/clients/${UNKNOWN_UUID}`, authed("req-404"));

		expect(res.status).toBe(404);
		expect(res.headers.get("x-request-id")).toBe("req-404");
		expect(await res.json()).toEqual(NOT_FOUND_BODY("req-404"));
	});

	it("GET /:id answers 401 { error, code, requestId } without a session", async () => {
		const app = await makeApp();

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request(`/clients/${VALID_UUID}`, {
			headers: { "x-request-id": "req-401" },
		});

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			error: "Unauthorized",
			code: "UNAUTHORIZED",
			requestId: "req-401",
		});
	});

	it("POST / returns 401 without auth", async () => {
		const app = await makeApp();

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request("/clients", { method: "POST" });

		expect(res.status).toBe(401);
	});

	it("POST / returns 403 with unapproved user", async () => {
		const app = await makeApp();

		mockGetSession.mockResolvedValueOnce(UNAPPROVED_SESSION);

		const res = await app.request("/clients", {
			method: "POST",
			headers: {
				Authorization: "Bearer tok2",
				"Content-Type": "application/json",
				"x-request-id": "req-403",
			},
			body: JSON.stringify({ name: "Test", surname: "User", email: "t@example.com" }),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Account not approved",
			code: "NOT_APPROVED",
			requestId: "req-403",
		});
	});

	it("POST / answers 201 with the created client as-is", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockCreateClient.mockResolvedValueOnce(CLIENT);

		const res = await app.request(
			"/clients",
			authed("req-201", {
				method: "POST",
				body: JSON.stringify({ name: "Test", surname: "User", email: "t@example.com" }),
			}),
		);

		expect(res.status).toBe(201);
		expect(await res.json()).toEqual(CLIENT);
	});

	it("POST / answers 409 { error, code, field, requestId } when the email is taken", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockCreateClient.mockImplementationOnce(async () => {
			throw drizzleQueryError("23505");
		});

		const res = await app.request(
			"/clients",
			authed("req-409-post", {
				method: "POST",
				body: JSON.stringify({ name: "Test", surname: "User", email: "t@example.com" }),
			}),
		);

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(CONFLICT_BODY("req-409-post"));
	});

	it("POST / answers the generic 500 for a database error that is not a unique violation", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const app = await makeApp();
			mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
			mockCreateClient.mockImplementationOnce(async () => {
				throw drizzleQueryError("23503");
			});

			const res = await app.request(
				"/clients",
				authed("req-500", {
					method: "POST",
					body: JSON.stringify({ name: "Test", surname: "User", email: "t@example.com" }),
				}),
			);

			expect(res.status).toBe(500);
			expect(await res.json()).toEqual({
				error: "Internal server error",
				code: "INTERNAL",
				requestId: "req-500",
			});
			expect(consoleError).toHaveBeenCalledTimes(1);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("PUT /:id answers 200 with the updated client as-is", async () => {
		const app = await makeApp();
		const updated = { ...CLIENT, name: "Renamed" };
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockUpdateClient.mockResolvedValueOnce(updated);

		const res = await app.request(
			`/clients/${VALID_UUID}`,
			authed("req-put", { method: "PUT", body: JSON.stringify({ name: "Renamed" }) }),
		);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(updated);
	});

	it("PUT /:id answers 409 { error, code, field, requestId } when the email is taken", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockUpdateClient.mockImplementationOnce(async () => {
			throw drizzleQueryError("23505");
		});

		const res = await app.request(
			`/clients/${VALID_UUID}`,
			authed("req-409-put", { method: "PUT", body: JSON.stringify({ email: "t@example.com" }) }),
		);

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual(CONFLICT_BODY("req-409-put"));
	});

	it("PUT /:id answers 404 { error, code, requestId } for an unknown client", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockUpdateClient.mockResolvedValueOnce(null);

		const res = await app.request(
			`/clients/${UNKNOWN_UUID}`,
			authed("req-404-put", { method: "PUT", body: JSON.stringify({ name: "Renamed" }) }),
		);

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual(NOT_FOUND_BODY("req-404-put"));
	});

	it("PUT /:id returns 401 without auth", async () => {
		const app = await makeApp();

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request(`/clients/${VALID_UUID}`, { method: "PUT" });

		expect(res.status).toBe(401);
	});

	it("DELETE /:id answers 204 with an empty body", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockDeleteClient.mockResolvedValueOnce(true);

		const res = await app.request(
			`/clients/${VALID_UUID}`,
			authed("req-204", { method: "DELETE" }),
		);

		expect(res.status).toBe(204);
		expect(await res.text()).toBe("");
	});

	it("DELETE /:id answers 404 with the same body as GET for an unknown client", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);
		mockDeleteClient.mockResolvedValueOnce(false);

		const res = await app.request(
			`/clients/${UNKNOWN_UUID}`,
			authed("req-404-delete", { method: "DELETE" }),
		);

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual(NOT_FOUND_BODY("req-404-delete"));
	});

	it("DELETE /:id returns 401 without auth", async () => {
		const app = await makeApp();

		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request(`/clients/${VALID_UUID}`, { method: "DELETE" });

		expect(res.status).toBe(401);
	});
});

describe("client handlers: request validation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	const postClient = (requestIdHeader: string, body: string) =>
		authed(requestIdHeader, { method: "POST", body });

	it("POST / answers 400 VALIDATION with the email issue's message and field", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);

		const res = await app.request(
			"/clients",
			postClient(
				"req-email",
				JSON.stringify({ name: "Ada", surname: "Lovelace", email: "ada@example" }),
			),
		);

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: "Invalid email format",
			code: "VALIDATION",
			field: "email",
			requestId: "req-email",
		});
		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it("POST / without a session answers 401 before validating an invalid body", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(null);

		const res = await app.request("/clients", postClient("req-order", "{not json"));

		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "UNAUTHORIZED", requestId: "req-order" });
	});

	it("POST / answers only the first failing issue", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);

		const res = await app.request(
			"/clients",
			postClient("req-first", JSON.stringify({ name: "", surname: "", email: "x" })),
		);

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: "Name is required",
			code: "VALIDATION",
			field: "name",
			requestId: "req-first",
		});
	});

	it("GET / answers 400 VALIDATION on field limit for limit=abc, without a session", async () => {
		const app = await makeApp();

		const res = await app.request("/clients?limit=abc", {
			headers: { "x-request-id": "req-limit" },
		});
		const body = await res.json();

		expect(res.status).toBe(400);
		// Zod's default wording for `limit` is not bound (issue #70), only that it is a message.
		expect(body).toEqual({
			error: expect.any(String),
			code: "VALIDATION",
			field: "limit",
			requestId: "req-limit",
		});
		expect(mockGetClients).not.toHaveBeenCalled();
	});

	// The database refuses these, so letting them through would answer 500.
	it.each([
		["limit", "1.5"],
		["offset", "0.5"],
		["offset", "1e300"],
	])("GET / answers 400 VALIDATION on field %s for %s", async (field, value) => {
		const app = await makeApp();

		const res = await app.request(`/clients?${field}=${value}`);

		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ code: "VALIDATION", field });
		expect(mockGetClients).not.toHaveBeenCalled();
	});

	it.each([
		["GET", undefined],
		["PUT", JSON.stringify({ name: "Ada" })],
		["DELETE", undefined],
	])(
		"%s /not-a-uuid answers 400 { error: 'Invalid ID format', field: 'id' }",
		async (method, body) => {
			const app = await makeApp();
			mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);

			const res = await app.request("/clients/not-a-uuid", authed("req-id", { method, body }));

			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Invalid ID format",
				code: "VALIDATION",
				field: "id",
				requestId: "req-id",
			});
		},
	);

	it("PUT /:id answers 400 'At least one field required' with no field key for {}", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);

		const res = await app.request(
			`/clients/${VALID_UUID}`,
			authed("req-empty", { method: "PUT", body: "{}" }),
		);
		const body = await res.json();

		expect(res.status).toBe(400);
		expect(body).toEqual({
			error: "At least one field required",
			code: "VALIDATION",
			requestId: "req-empty",
		});
		expect(body).not.toHaveProperty("field");
		expect(mockUpdateClient).not.toHaveBeenCalled();
	});

	it("POST / answers 400 'Malformed JSON in request body' for a JSON body that does not parse", async () => {
		const app = await makeApp();
		mockGetSession.mockResolvedValueOnce(APPROVED_SESSION);

		const res = await app.request("/clients", postClient("req-json", "{not json"));
		const body = await res.json();

		expect(res.status).toBe(400);
		expect(body).toEqual({
			error: "Malformed JSON in request body",
			code: "VALIDATION",
			requestId: "req-json",
		});
		expect(body).not.toHaveProperty("field");
		expect(mockCreateClient).not.toHaveBeenCalled();
	});
});
