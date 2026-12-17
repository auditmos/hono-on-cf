import { logUnhandledError } from "./errors";

type LoggedError = { name: string; message: string; stack?: string };

let logged: unknown[] = [];

beforeEach(() => {
	logged = [];
	vi.spyOn(console, "error").mockImplementation((line: unknown) => {
		logged.push(line);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function logAndRead(env: Record<string, string>, error: unknown): LoggedError {
	logUnhandledError({ requestId: "req-1", method: "GET", route: "/clients/:id", env, error });
	expect(logged, "exactly one record").toHaveLength(1);
	return (JSON.parse(String(logged[0])) as { error: LoggedError }).error;
}

/**
 * The encoded form: `initDatabase` (`database/setup.ts`) puts the username and
 * password into the connection string percent-encoded, so a driver that echoes
 * that string carries `encodeURIComponent(value)`, not the value. Each secret is
 * redacted as written and, where it differs, encoded. The length bound is
 * checked on the value as written.
 */
describe("logUnhandledError redacts each secret's percent-encoded form", () => {
	/** The connection string `initDatabase` builds. */
	const connectionString = (username: string, password: string) =>
		`postgres://${encodeURIComponent(username)}:${encodeURIComponent(password)}@ep-x.neon.tech/db`;

	it("redacts an encoded password in an echoed connection string, in message and stack", () => {
		const password = "p@ss/w0rd:long";
		const error = new Error(`connect ${connectionString("app", password)} failed`);

		const logged = logAndRead({ DATABASE_PASSWORD: password }, error);

		expect(logged.message).toBe("connect postgres://app:[redacted]@ep-x.neon.tech/db failed");
		expect(logged.stack).toContain("postgres://app:[redacted]@ep-x.neon.tech/db");
		expect(JSON.stringify(logged)).not.toContain(encodeURIComponent(password));
	});

	it("redacts an encoded username", () => {
		const username = "app@corp.example";
		const error = new Error(`connect ${connectionString(username, "pw")} failed`);

		expect(logAndRead({ DATABASE_USERNAME: username }, error).message).toBe(
			"connect postgres://[redacted]:pw@ep-x.neon.tech/db failed",
		);
	});

	it("still redacts the value as written", () => {
		const password = "p@ss/w0rd:long";

		expect(logAndRead({ DATABASE_PASSWORD: password }, new Error(`bad ${password}`)).message).toBe(
			"bad [redacted]",
		);
	});

	it("redacts both forms in one text", () => {
		const password = "p@ss/w0rd:long";
		const error = new Error(`raw ${password} encoded ${encodeURIComponent(password)}`);

		expect(logAndRead({ DATABASE_PASSWORD: password }, error).message).toBe(
			"raw [redacted] encoded [redacted]",
		);
	});

	it("checks the length on the value as written: 7 characters stay in both forms", () => {
		const password = "p@ss/w0";
		const error = new Error(`raw ${password} encoded ${encodeURIComponent(password)}`);

		expect(logAndRead({ DATABASE_PASSWORD: password }, error).message).toBe(
			`raw ${password} encoded ${encodeURIComponent(password)}`,
		);
	});

	it("redacts the value as written when it has no encoded form (a lone surrogate)", () => {
		const password = "abcdefgh\uD800";

		expect(() => encodeURIComponent(password), "encoding throws").toThrow(URIError);
		expect(logAndRead({ DATABASE_PASSWORD: password }, new Error(`bad ${password}`)).message).toBe(
			"bad [redacted]",
		);
	});
});
