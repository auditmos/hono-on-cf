/**
 * With the database unreachable, no console line holds an email, a password or
 * a session token. Better Auth's router rethrows an error that is not an
 * `APIError` (`onAPIError.throw`) instead of printing it, so it reaches
 * `onErrorHandler`: one `unhandled_error` record, its query parameters
 * redacted, and the contract's 500. Better Auth's own log lines go through
 * `logAuthEvent`. An `APIError` stays Better Auth's to answer.
 *
 * The real Better Auth runs behind `App`; `fetch`, which the Neon HTTP driver
 * calls, stands in for the database.
 */

import { env } from "cloudflare:workers";
import { setAuth } from "@repo/data-ops/auth/server";
import { getDb, initDatabase } from "@repo/data-ops/database/setup";
import { App } from "./app";

const EMAIL = "app-auth-logs.ada@example.com";
const PASSWORD = "App-Auth-Logs-Password-9";
const TOKEN = "AppAuthLogsSessionToken0123456789";
const CLIENT_ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

const workerEnv: Env = Object.assign({}, env, {
	DATABASE_HOST: "db.app-auth-logs.invalid/neondb",
	DATABASE_USERNAME: "app-auth-logs-user",
	DATABASE_PASSWORD: "app-auth-logs-password",
	BETTER_AUTH_SECRET: "app-auth-logs-test-secret-0123456789",
	BETTER_AUTH_URL: "http://localhost",
});

beforeAll(() => {
	initDatabase({
		host: workerEnv.DATABASE_HOST,
		username: workerEnv.DATABASE_USERNAME,
		password: workerEnv.DATABASE_PASSWORD,
	});
	setAuth({
		secret: workerEnv.BETTER_AUTH_SECRET,
		baseURL: workerEnv.BETTER_AUTH_URL,
		adapter: { drizzleDb: getDb(), provider: "pg" },
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** Every `fetch` fails the way it does when the database host cannot be reached. Returns the SQL it was sent. */
function databaseUnreachable(): string[] {
	const queries: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
		const { query } = JSON.parse(String(init?.body)) as { query: string };
		queries.push(query);
		throw new TypeError("Network connection lost.");
	});
	return queries;
}

/** Neon's HTTP endpoint answering every query with no rows. Returns the SQL it was sent. */
function databaseWithNoRows(): string[] {
	const queries: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
		const { query } = JSON.parse(String(init?.body)) as { query: string };
		queries.push(query);
		return Response.json({ command: "SELECT", fields: [], rows: [], rowCount: 0 });
	});
	return queries;
}

/** A console argument as a reader of the log sees it: an `Error` with its stack and cause. */
function rendered(value: unknown): string {
	if (typeof value === "string") return value;
	if (value instanceof Error) {
		return [value.name, value.message, value.stack, rendered(value.cause)].join("\n");
	}
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

/** Every line written to any console method, its arguments rendered and joined. */
function captureConsole(): string[] {
	const lines: string[] = [];
	for (const method of ["debug", "info", "log", "warn", "error"] as const) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map(rendered).join(" "));
		});
	}
	return lines;
}

interface LogRecord {
	message: string;
	requestId?: string;
	method?: string;
	route?: string;
	error?: { name: string; message: string; stack?: string };
}

/** Each line parsed as a JSON record; a line that is not one fails the test. */
function records(lines: string[]): LogRecord[] {
	return lines.map((line) => JSON.parse(line) as LogRecord);
}

/** The `unhandled_error` records among the lines; a line that is not JSON is none. */
function unhandled(lines: string[]): LogRecord[] {
	return lines.flatMap((line) => {
		try {
			const record = JSON.parse(line) as LogRecord;
			return record.message === "unhandled_error" ? [record] : [];
		} catch {
			return [];
		}
	});
}

function randIp() {
	const o = () => Math.floor(Math.random() * 250) + 1;
	return `10.${o()}.${o()}.${o()}`;
}

function send(
	method: string,
	path: string,
	init: { headers?: Record<string, string>; body?: unknown },
) {
	return App.request(
		path,
		{
			method,
			headers: {
				"content-type": "application/json",
				origin: "http://localhost",
				"cf-connecting-ip": randIp(),
				...init.headers,
			},
			...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
		},
		workerEnv,
	);
}

function expectNoLeak(lines: string[], leaks: string[]) {
	for (const line of lines) {
		for (const leak of leaks) {
			expect(line, "no console line carries a credential").not.toContain(leak);
		}
	}
}

describe("the database is unreachable: no console line carries the email or the password", () => {
	it.each<{ path: string; body: Record<string, string> }>([
		{ path: "sign-in/email", body: { email: EMAIL, password: PASSWORD } },
		{ path: "sign-up/email", body: { email: EMAIL, password: PASSWORD, name: "Ada" } },
	])(
		"POST /api/auth/$path: the contract's 500 and one unhandled_error record",
		async ({ path, body }) => {
			const queries = databaseUnreachable();
			const lines = captureConsole();

			const res = await send("POST", `/api/auth/${path}`, {
				headers: { "x-request-id": "req-auth-db-down" },
				body,
			});

			expect(
				queries.some((q) => q.includes('from "auth_user"')),
				"the user was looked up by email",
			).toBe(true);
			expectNoLeak(lines, [EMAIL, encodeURIComponent(EMAIL), PASSWORD]);
			expect(res.status).toBe(500);
			expect(res.headers.get("x-request-id")).toBe("req-auth-db-down");
			expect(await res.json()).toEqual({
				error: "Internal server error",
				code: "INTERNAL",
				requestId: "req-auth-db-down",
			});
			expect(records(lines), "one unhandled_error record, nothing else").toEqual([
				expect.objectContaining({
					message: "unhandled_error",
					requestId: res.headers.get("x-request-id"),
					method: "POST",
					route: "/api/auth/*",
					error: expect.objectContaining({
						name: "DrizzleQueryError",
						message: expect.stringMatching(
							/^Failed query: select .* from "auth_user" .*\nparams: \[redacted\]$/,
						),
					}),
				}),
			]);
		},
	);
});

describe("the session lookup fails: no console line carries the session token", () => {
	it("GET /clients/:id with a bearer: requireAuth's lookup, the contract's 500", async () => {
		const queries = databaseUnreachable();
		const lines = captureConsole();

		const res = await send("GET", `/clients/${CLIENT_ID}`, {
			headers: { Authorization: `Bearer ${TOKEN}`, "x-request-id": "req-session-db-down" },
		});

		expect(
			queries.some((q) => q.includes('from "auth_session"')),
			"the session was looked up",
		).toBe(true);
		expectNoLeak(lines, [TOKEN]);
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({
			error: "Internal server error",
			code: "INTERNAL",
			requestId: "req-session-db-down",
		});
		expect(unhandled(lines).map((r) => r.requestId)).toEqual(["req-session-db-down"]);
		expect(
			records(lines).map((r) => r.message),
			"Better Auth's own line, then the unhandled_error record",
		).toEqual(["auth_log", "unhandled_error"]);
	});

	it("GET /api/auth/get-session with a bearer: Better Auth's own 500, no unhandled_error", async () => {
		const queries = databaseUnreachable();
		const lines = captureConsole();

		const res = await send("GET", "/api/auth/get-session", {
			headers: { Authorization: `Bearer ${TOKEN}` },
		});

		expect(queries.some((q) => q.includes('from "auth_session"'))).toBe(true);
		expectNoLeak(lines, [TOKEN]);
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({
			message: "Failed to get session",
			code: "FAILED_TO_GET_SESSION",
		});
		expect(records(lines), "Better Auth's own line, nothing else").toEqual([
			{
				message: "auth_log",
				level: "error",
				text: "INTERNAL_SERVER_ERROR",
				errorName: "DrizzleQueryError",
			},
		]);
	});
});

describe("an APIError is still Better Auth's to answer", () => {
	it("sign-in with a malformed email: Better Auth's 400 and body, no query, nothing logged", async () => {
		const queries = databaseUnreachable();
		const lines = captureConsole();

		const res = await send("POST", "/api/auth/sign-in/email", {
			body: { email: "not-an-email", password: PASSWORD },
		});

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ message: "Invalid email", code: "INVALID_EMAIL" });
		expect(queries).toEqual([]);
		expect(lines).toEqual([]);
	});

	it("sign-in with an unknown email: Better Auth's 401 and body, no unhandled_error", async () => {
		const queries = databaseWithNoRows();
		const lines = captureConsole();

		const res = await send("POST", "/api/auth/sign-in/email", {
			body: { email: EMAIL, password: PASSWORD },
		});

		expect(queries.some((q) => q.includes('from "auth_user"'))).toBe(true);
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({
			message: "Invalid email or password",
			code: "INVALID_EMAIL_OR_PASSWORD",
		});
		expectNoLeak(lines, [EMAIL, PASSWORD]);
		expect(unhandled(lines)).toEqual([]);
	});

	it("Better Auth's own warning is one auth_log line", async () => {
		databaseWithNoRows();
		const lines = captureConsole();

		await send("POST", "/api/auth/sign-in/email", { body: { email: EMAIL, password: PASSWORD } });

		expect(records(lines)).toEqual([
			{ message: "auth_log", level: "warn", text: "User not found" },
		]);
	});
});
