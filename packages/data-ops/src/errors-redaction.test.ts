import { logUnhandledError } from "./errors";

type LoggedError = {
	name: string;
	message: string;
	stack?: string;
	cause?: { name: string; message: string; code?: string };
};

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

/**
 * The redaction rule: every character of a logged text that belongs to a
 * literal occurrence of a secret value (in either form) is redacted.
 * Occurrences are found on the original text, overlapping occurrences of one
 * value included; those that share at least one character become one
 * `[redacted]`, those that only touch stay separate.
 */
describe("logUnhandledError redacts every character of every secret", () => {
	/** The keys `undefined` leaves unset are left out of `env`. */
	function envOf(values: [string, string | undefined][]): Record<string, string> {
		const env: Record<string, string> = {};
		for (const [key, value] of values) if (value !== undefined) env[key] = value;
		return env;
	}

	/** Case, A, B, input, logged text; `undefined` is unset. */
	const ROWS: [string, string | undefined, string | undefined, string, string][] = [
		["prefix", "abcdefgh", "abcdefgh-tail", "tok abcdefgh-tail", "tok [redacted]"],
		["middle", "cdefghij", "abcdefghijkl", "tok abcdefghijkl", "tok [redacted]"],
		["suffix", "efghijkl", "abcdefghijkl", "tok abcdefghijkl", "tok [redacted]"],
		["partial overlap", "abcdefgh", "efghIJKL", "tok abcdefghIJKL", "tok [redacted]"],
		["overlaps itself", undefined, "abababab", "tok ababababab", "tok [redacted]"],
		["same value twice", "abcdefgh", "abcdefgh", "tok abcdefgh", "tok [redacted]"],
		["touching", "abcdefgh", "IJKLMNOP", "tok abcdefghIJKLMNOP", "tok [redacted][redacted]"],
		[
			"one value repeated",
			"abcdefgh",
			undefined,
			"abcdefgh abcdefghabcdefgh",
			"[redacted] [redacted][redacted]",
		],
		["no occurrence", "abcdefgh", "efghIJKL", "tok abcdefgIJKL", "tok abcdefgIJKL"],
		["the whole text", "abcdefgh", "efghIJKL", "abcdefghIJKL", "[redacted]"],
		["at the start", "abcdefgh", "efghIJKL", "abcdefghIJKL tok", "[redacted] tok"],
		[
			"contained and also alone",
			"cdefghij",
			"abcdefghijkl",
			"abcdefghijkl cdefghij",
			"[redacted] [redacted]",
		],
		[
			"an overlap, then a touching occurrence",
			"abcdefgh",
			"efghIJKL",
			"abcdefghIJKLabcdefgh",
			"[redacted][redacted]",
		],
		[
			"overlapping a value that overlaps itself",
			"babIJKLM",
			"abababab",
			"tok abababababIJKLM tok",
			"tok [redacted] tok",
		],
		["matched on the original text only", "abcdefgh", "redacted", "tok abcdefgh", "tok [redacted]"],
		[
			"an encoded form overlapping another secret",
			"ab@cdefgh",
			"defghIJKL",
			"tok ab%40cdefghIJKL",
			"tok [redacted]",
		],
	];

	it.each([
		["abcdefgh", "IJKLMNOP", "efghIJKL"],
		["abcdefgh", "efghIJKL", "IJKLMNOP"],
		["IJKLMNOP", "abcdefgh", "efghIJKL"],
		["IJKLMNOP", "efghIJKL", "abcdefgh"],
		["efghIJKL", "abcdefgh", "IJKLMNOP"],
		["efghIJKL", "IJKLMNOP", "abcdefgh"],
	])("joins two touching occurrences that a third overlaps: %s, %s, %s", (a, b, c) => {
		const env = { DATABASE_PASSWORD: a, BETTER_AUTH_SECRET: b, BETTER_AUTH_URL: c };

		expect(logAndRead(env, new Error("tok abcdefghIJKLMNOP")).message).toBe("tok [redacted]");
	});

	/** Every place a logged text comes from: what is thrown, and where its text lands. */
	const FIELDS: [string, (input: string) => unknown, (logged: LoggedError) => unknown][] = [
		["error.message", (input) => new Error(input), (e) => e.message],
		["error.name", (input) => Object.assign(new Error("x"), { name: input }), (e) => e.name],
		["error.stack", (input) => Object.assign(new Error("x"), { stack: input }), (e) => e.stack],
		["a thrown string", (input) => input, (e) => (e.name === "NonError" ? e.message : e)],
		// A6: Postgres names the login's user in the cause ("password authentication failed for user …").
		[
			"error.cause.message",
			(input) => new Error("x", { cause: new Error(input) }),
			(e) => e.cause?.message,
		],
		[
			"error.cause.name",
			(input) => new Error("x", { cause: Object.assign(new Error("y"), { name: input }) }),
			(e) => e.cause?.name,
		],
		[
			"a cause that is a string",
			(input) => new Error("x", { cause: input }),
			(e) => e.cause?.message,
		],
	];

	/** `DATABASE_PASSWORD` comes before `BETTER_AUTH_SECRET` in the secret list. */
	describe.each([
		["A in DATABASE_PASSWORD, B in BETTER_AUTH_SECRET", "DATABASE_PASSWORD", "BETTER_AUTH_SECRET"],
		["A in BETTER_AUTH_SECRET, B in DATABASE_PASSWORD", "BETTER_AUTH_SECRET", "DATABASE_PASSWORD"],
	])("%s", (_order, keyA, keyB) => {
		describe.each(FIELDS)("in %s", (_field, thrown, text) => {
			it.each(ROWS)("%s", (_case, a, b, input, expected) => {
				const env = envOf([
					[keyA, a],
					[keyB, b],
				]);

				expect(text(logAndRead(env, thrown(input)))).toBe(expected);
			});
		});
	});
});
