import {
	AppError,
	ErrorResponseSchema,
	InvariantError,
	isUniqueViolation,
	type Result,
	unwrap,
} from "./errors";

describe("AppError", () => {
	it("is a throwable Error carrying message, code, status and field", () => {
		const error = new AppError("Email already exists", "CONFLICT", 409, "email");

		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("AppError");
		expect(error.message).toBe("Email already exists");
		expect(error.code).toBe("CONFLICT");
		expect(error.status).toBe(409);
		expect(error.field).toBe("email");
	});

	it("leaves field undefined when none is given", () => {
		const error = new AppError("Client not found", "NOT_FOUND", 404);

		expect(error.field).toBeUndefined();
	});

	it("accepts the domain code NOT_APPROVED", () => {
		const error = new AppError("Account not approved", "NOT_APPROVED", 403);

		expect(error.code).toBe("NOT_APPROVED");
	});
});

describe("InvariantError", () => {
	it("is an Error named InvariantError, not an AppError", () => {
		const error = new InvariantError("db not initialised");

		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(AppError);
		expect(error.name).toBe("InvariantError");
		expect(error.message).toBe("db not initialised");
	});
});

describe("unwrap", () => {
	it("returns the data of a successful result", () => {
		const result: Result<{ id: string }> = { ok: true, data: { id: "c-1" } };

		expect(unwrap(result)).toEqual({ id: "c-1" });
	});

	it("returns null data as is", () => {
		const result: Result<null> = { ok: true, data: null };

		expect(unwrap(result)).toBeNull();
	});

	it("throws the failed result's own AppError", () => {
		const error = new AppError("Client not found", "NOT_FOUND", 404);
		const result: Result<unknown> = { ok: false, error };

		expect(() => unwrap(result)).toThrow(error);
	});
});

describe("isUniqueViolation", () => {
	/** Drizzle's wrapper: the SQL in `message`, the pg error in `cause`. */
	const drizzleError = (cause: unknown) =>
		new Error("Failed query: insert into clients\nparams: ada@example.com", { cause });
	const pgError = (code: string) => Object.assign(new Error("duplicate key"), { code });

	it("is true for a Postgres 23505 in error.cause.code", () => {
		expect(isUniqueViolation(drizzleError(pgError("23505")))).toBe(true);
	});

	it("is false for another Postgres code", () => {
		expect(isUniqueViolation(drizzleError(pgError("23503")))).toBe(false);
	});

	it("is false for 23505 on the error itself rather than its cause", () => {
		expect(isUniqueViolation(pgError("23505"))).toBe(false);
	});

	it("is false when the cause is not an Error", () => {
		expect(isUniqueViolation(drizzleError({ code: "23505" }))).toBe(false);
	});

	it("is false for an error without a cause", () => {
		expect(isUniqueViolation(new Error("23505"))).toBe(false);
	});

	it.each([null, undefined, "23505", { cause: pgError("23505") }])(
		"is false for the non-Error %o",
		(value) => {
			expect(isUniqueViolation(value)).toBe(false);
		},
	);
});

// Every error body issue #69's acceptance criteria name, as onErrorHandler writes them.
describe("ErrorResponseSchema", () => {
	const BODIES: { name: string; body: Record<string, unknown> }[] = [
		{
			name: "GET/DELETE unknown client",
			body: { error: "Client not found", code: "NOT_FOUND", requestId: "req-1" },
		},
		{
			name: "POST/PUT taken email",
			body: { error: "Email already exists", code: "CONFLICT", field: "email", requestId: "req-1" },
		},
		{
			name: "no session",
			body: { error: "Unauthorized", code: "UNAUTHORIZED", requestId: "req-1" },
		},
		{
			name: "unapproved account",
			body: { error: "Account not approved", code: "NOT_APPROVED", requestId: "req-1" },
		},
		{
			name: "throttled request",
			body: {
				error: "Too many requests",
				code: "RATE_LIMITED",
				retryAfter: 60,
				requestId: "req-1",
			},
		},
		...[
			{ status: 400, code: "VALIDATION" },
			{ status: 401, code: "UNAUTHORIZED" },
			{ status: 403, code: "FORBIDDEN" },
			{ status: 404, code: "NOT_FOUND" },
			{ status: 409, code: "CONFLICT" },
			{ status: 429, code: "RATE_LIMITED" },
			{ status: 405, code: "BAD_REQUEST" },
			{ status: 418, code: "BAD_REQUEST" },
			{ status: 503, code: "INTERNAL" },
		].map(({ status, code }) => ({
			name: `HTTPException(${status})`,
			body: { error: `status ${status}`, code, requestId: "req-1" },
		})),
		{
			name: "prepared HTTPException(429)",
			body: { error: "Slow down", code: "SLOW_DOWN", retryAfter: 60, requestId: "req-1" },
		},
		{
			name: "unexpected error",
			body: { error: "Internal server error", code: "INTERNAL", requestId: "req-1" },
		},
	];

	it.each(BODIES)("parses the $name body", ({ body }) => {
		const result = ErrorResponseSchema.safeParse(body);

		expect(result.success).toBe(true);
		const { retryAfter: _passedThrough, ...contractFields } = body;
		expect(result.data).toEqual(contractFields);
	});

	it("rejects a body without requestId", () => {
		const result = ErrorResponseSchema.safeParse({ error: "Client not found", code: "NOT_FOUND" });

		expect(result.success).toBe(false);
	});

	it("rejects a body without code", () => {
		const result = ErrorResponseSchema.safeParse({ error: "Unauthorized", requestId: "req-1" });

		expect(result.success).toBe(false);
	});

	it("rejects a body without an error message", () => {
		const result = ErrorResponseSchema.safeParse({ code: "NOT_FOUND", requestId: "req-1" });

		expect(result.success).toBe(false);
	});
});
