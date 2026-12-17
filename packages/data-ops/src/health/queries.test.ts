import { getDb } from "../database/setup";

vi.mock("../database/setup", () => ({
	getDb: vi.fn(),
}));

describe("checkDatabase", () => {
	beforeEach(() => {
		vi.mocked(getDb).mockReset();
	});

	it("returns 'disconnected' when db.execute rejects", async () => {
		const cause = Object.assign(new Error("ECONNREFUSED"), {
			code: "ECONNREFUSED",
		});
		const dbError = Object.assign(new Error("connection refused"), { cause });
		vi.mocked(getDb).mockReturnValue({
			execute: vi.fn().mockRejectedValue(dbError),
			// biome-ignore lint/suspicious/noExplicitAny: test stub
		} as any);

		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { checkDatabase } = await import("./queries");
			await expect(checkDatabase({})).resolves.toBe("disconnected");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("logs structured JSON containing error message and cause.code on failure", async () => {
		const cause = Object.assign(new Error("ECONNREFUSED"), {
			code: "ECONNREFUSED",
		});
		const dbError = Object.assign(new Error("connection refused"), { cause });
		vi.mocked(getDb).mockReturnValue({
			execute: vi.fn().mockRejectedValue(dbError),
			// biome-ignore lint/suspicious/noExplicitAny: test stub
		} as any);

		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { checkDatabase } = await import("./queries");
			await checkDatabase({});

			expect(errorSpy).toHaveBeenCalledTimes(1);
			const firstCall = errorSpy.mock.calls[0];
			expect(firstCall).toBeDefined();
			const payload = firstCall?.[0];
			expect(typeof payload).toBe("string");
			const parsed = JSON.parse(payload as string) as {
				message?: string;
				cause?: { code?: string };
			};
			expect(parsed.message).toBe("connection refused");
			expect(parsed.cause?.code).toBe("ECONNREFUSED");
		} finally {
			errorSpy.mockRestore();
		}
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
		const dbError = Object.assign(
			new Error(`Failed query: select 1 /* ${username} */\nparams: ada@example.com,${password}`),
			{ cause },
		);
		vi.mocked(getDb).mockReturnValue({
			execute: vi.fn().mockRejectedValue(dbError),
			// biome-ignore lint/suspicious/noExplicitAny: test stub
		} as any);

		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { checkDatabase } = await import("./queries");
			await expect(
				checkDatabase({ DATABASE_USERNAME: username, DATABASE_PASSWORD: password }),
			).resolves.toBe("disconnected");

			expect(errorSpy).toHaveBeenCalledTimes(1);
			const line = String(errorSpy.mock.calls[0]?.[0]);
			expect(JSON.parse(line)).toEqual({
				event: "health.database.check_failed",
				message: "Failed query: select 1 /* [redacted] */\nparams: [redacted]",
				cause: {
					message: "password authentication failed for user '[redacted]' ([redacted])",
					code: "28P01",
				},
			});
			for (const leak of [username, password, encodeURIComponent(password), "ada@example.com"]) {
				expect(line).not.toContain(leak);
			}
		} finally {
			errorSpy.mockRestore();
		}
	});
});
