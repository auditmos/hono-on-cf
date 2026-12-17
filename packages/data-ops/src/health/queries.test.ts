import { getDb } from "../database/setup";
import { checkDatabase } from "./queries";

vi.mock("../database/setup", () => ({
	getDb: vi.fn(),
}));

const CONSOLE_METHODS = ["error", "warn", "log", "info", "debug"] as const;

/** Every console call, by method, so a test proves nothing else was logged. */
function captureConsole(): { method: string; args: unknown[] }[] {
	const calls: { method: string; args: unknown[] }[] = [];
	for (const method of CONSOLE_METHODS) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			calls.push({ method, args });
		});
	}
	return calls;
}

function failWith(error: unknown): void {
	vi.mocked(getDb).mockReturnValue({
		execute: vi.fn().mockRejectedValue(error),
		// biome-ignore lint/suspicious/noExplicitAny: test stub
	} as any);
}

describe("checkDatabase", () => {
	let calls: { method: string; args: unknown[] }[] = [];

	beforeEach(() => {
		vi.mocked(getDb).mockReset();
		calls = captureConsole();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	/** The one line logged: a `console.error` of one JSON string. */
	function onlyLine(): string {
		expect(calls, "exactly one console call").toHaveLength(1);
		const [call] = calls;
		expect(call?.method).toBe("error");
		expect(call?.args).toHaveLength(1);
		expect(typeof call?.args[0]).toBe("string");
		return call?.args[0] as string;
	}

	it("returns 'connected' and logs nothing when the database answers", async () => {
		vi.mocked(getDb).mockReturnValue({
			execute: vi.fn().mockResolvedValue({ rows: [] }),
			// biome-ignore lint/suspicious/noExplicitAny: test stub
		} as any);

		await expect(checkDatabase({})).resolves.toBe("connected");
		expect(calls).toEqual([]);
	});

	/**
	 * Contract point 6 (2026-12-17, A7): one `health_check_failed` line, written
	 * by `logHealthCheckFailure`, `error` described as the `unhandled_error`
	 * record's, its cause included.
	 */
	it("returns 'disconnected' and logs one health_check_failed line with the cause", async () => {
		const cause = Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
		failWith(new Error("connection refused", { cause }));

		await expect(checkDatabase({})).resolves.toBe("disconnected");

		expect(JSON.parse(onlyLine())).toEqual({
			message: "health_check_failed",
			check: "database",
			error: {
				name: "Error",
				message: "connection refused",
				stack: expect.stringContaining("connection refused"),
				cause: { name: "Error", message: "ECONNREFUSED", code: "ECONNREFUSED" },
			},
		});
	});

	// A wrong DATABASE_PASSWORD makes Postgres answer "password authentication
	// failed for user <DATABASE_USERNAME>", and Drizzle's message carries the
	// query's parameters: both are redacted as the `unhandled_error` record is.
	it("redacts secret values, raw and percent-encoded, and a failed query's parameters", async () => {
		const username = "neon_owner_7f3a";
		const password = "pa ss/word#2026";
		const cause = Object.assign(
			new Error(
				`password authentication failed for user '${username}' (${encodeURIComponent(password)})`,
			),
			{ code: "28P01" },
		);
		failWith(
			Object.assign(
				new Error(`Failed query: select 1 /* ${username} */\nparams: ada@example.com,${password}`),
				{ name: "DrizzleQueryError", cause },
			),
		);

		await expect(
			checkDatabase({ DATABASE_USERNAME: username, DATABASE_PASSWORD: password }),
		).resolves.toBe("disconnected");

		const line = onlyLine();
		expect(JSON.parse(line)).toEqual({
			message: "health_check_failed",
			check: "database",
			error: {
				name: "DrizzleQueryError",
				message: "Failed query: select 1 /* [redacted] */\nparams: [redacted]",
				stack: expect.any(String),
				cause: {
					name: "Error",
					message: "password authentication failed for user '[redacted]' ([redacted])",
					code: "28P01",
				},
			},
		});
		for (const leak of [username, password, encodeURIComponent(password), "ada@example.com"]) {
			expect(line).not.toContain(leak);
		}
	});

	it("logs a thrown value that is not an Error as NonError", async () => {
		vi.mocked(getDb).mockImplementation(() => {
			throw "not initialised";
		});

		await expect(checkDatabase({})).resolves.toBe("disconnected");

		expect(JSON.parse(onlyLine())).toEqual({
			message: "health_check_failed",
			check: "database",
			error: { name: "NonError", message: "not initialised" },
		});
	});
});
