import { InvariantError, logUnhandledError, SECRET_ENV_KEYS } from "./errors";

/**
 * Contract point 6: one record per unexpected error, written as a JSON string,
 * with the values of secret env vars (8+ characters) replaced.
 */
describe("logUnhandledError", () => {
	let logged: unknown[][] = [];

	beforeEach(() => {
		logged = [];
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			logged.push(args);
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const context = { requestId: "req-9", method: "GET", route: "/clients/:id", env: {} };

	/** The one record written, parsed back from the string it was logged as. */
	function onlyRecord(): Record<string, unknown> & { error: Record<string, unknown> } {
		expect(logged, "exactly one record").toHaveLength(1);
		const args = logged[0] ?? [];
		expect(args, "one argument").toHaveLength(1);
		expect(typeof args[0], "a JSON string").toBe("string");
		return JSON.parse(args[0] as string);
	}

	it("writes the contract's record as one JSON string", () => {
		const error = new Error("the database went away");

		logUnhandledError({ ...context, error });

		expect(onlyRecord()).toEqual({
			message: "unhandled_error",
			requestId: "req-9",
			method: "GET",
			route: "/clients/:id",
			error: { name: "Error", message: "the database went away", stack: error.stack },
		});
	});

	it.each([...SECRET_ENV_KEYS])("redacts the value of %s in the message and the stack", (key) => {
		const secret = "s3cret-value-1234";
		const error = new Error(`connect failed with ${secret}`);

		logUnhandledError({ ...context, env: { [key]: secret }, error });

		const record = onlyRecord();
		expect(record.error.message).toBe("connect failed with [redacted]");
		expect(record.error.stack).toContain("[redacted]");
		expect(JSON.stringify(record)).not.toContain(secret);
	});

	it("redacts a secret of exactly 8 characters", () => {
		logUnhandledError({
			...context,
			env: { DATABASE_PASSWORD: "abcd1234" },
			error: new Error("token abcd1234"),
		});

		expect(onlyRecord().error.message).toBe("token [redacted]");
	});

	it("leaves a 7-character value alone: it would match too much unrelated text", () => {
		logUnhandledError({
			...context,
			env: { DATABASE_PASSWORD: "abc1234" },
			error: new Error("abc1234"),
		});

		expect(onlyRecord().error.message).toBe("abc1234");
	});

	it("redacts no env var outside the secret list", () => {
		logUnhandledError({
			...context,
			env: { ALLOWED_ORIGINS: "https://app.example.com" },
			error: new Error("origin https://app.example.com refused"),
		});

		expect(onlyRecord().error.message).toBe("origin https://app.example.com refused");
	});

	it("redacts nothing when env is not an object", () => {
		logUnhandledError({ ...context, env: undefined, error: new Error("boom") });

		expect(onlyRecord().error.message).toBe("boom");
	});

	it.each([
		["a string", "boom", "boom"],
		["a number", 42, "42"],
		["null", null, "null"],
		["an object", { reason: "x" }, "[object Object]"],
	])("logs a thrown %s as NonError with String(value) as its message", (_kind, value, message) => {
		logUnhandledError({ ...context, error: value });

		expect(onlyRecord().error).toEqual({ name: "NonError", message });
	});

	it("redacts a secret inside a non-Error value too", () => {
		logUnhandledError({
			...context,
			env: { DATABASE_PASSWORD: "npg_secret_pw" },
			error: "auth failed for npg_secret_pw",
		});

		expect(onlyRecord().error.message).toBe("auth failed for [redacted]");
	});

	/**
	 * The name rule: the error's own `name`; its class's name when that is empty,
	 * not a string, or the inherited "Error" a subclass such as Hono's
	 * `HTTPException` leaves; "Error" when the class has no usable name either.
	 */
	describe("error.name", () => {
		/** Leaves `name` as the inherited "Error", as Hono's `HTTPException` does. */
		class UnnamedException extends Error {}

		function withName(error: Error, name: unknown): Error {
			Object.defineProperty(error, "name", { configurable: true, writable: true, value: name });
			return error;
		}

		function withThrowingName(error: Error): Error {
			Object.defineProperty(error, "name", {
				configurable: true,
				get() {
					throw new Error("no name");
				},
			});
			return error;
		}

		it.each<[string, () => Error, string]>([
			["a plain Error", () => new Error("x"), "Error"],
			["a subclass that sets its own name", () => new InvariantError("x"), "InvariantError"],
			[
				"a subclass that leaves the inherited Error",
				() => new UnnamedException("x"),
				"UnnamedException",
			],
			[
				"an own name other than Error",
				() => withName(new Error("x"), "DrizzleQueryError"),
				"DrizzleQueryError",
			],
			[
				"an own name over its class's name",
				() => withName(new UnnamedException("x"), "Own"),
				"Own",
			],
			["an empty name", () => withName(new UnnamedException("x"), ""), "UnnamedException"],
			[
				"a name that is not a string",
				() => withName(new UnnamedException("x"), 42),
				"UnnamedException",
			],
			["a name that is a symbol", () => withName(new Error("x"), Symbol("s")), "Error"],
			[
				"a name that cannot be read",
				() => withThrowingName(new UnnamedException("x")),
				"UnnamedException",
			],
			[
				"no usable class name",
				() => {
					const error = withName(new Error("x"), "");
					Object.defineProperty(error, "constructor", { value: undefined });
					return error;
				},
				"Error",
			],
			[
				"a class whose name is empty",
				() => {
					const error = new Error("x");
					Object.defineProperty(error, "constructor", { value: { name: "" } });
					return error;
				},
				"Error",
			],
			["a DOMException", () => new DOMException("aborted", "AbortError"), "AbortError"],
			["an AggregateError", () => new AggregateError([new Error("a")], "many"), "AggregateError"],
		])("logs %s as %s", (_case, makeError, name) => {
			logUnhandledError({ ...context, error: makeError() });

			expect(onlyRecord().error.name).toBe(name);
		});

		it("redacts a secret in the name", () => {
			logUnhandledError({
				...context,
				env: { DATABASE_PASSWORD: "npg_secret_pw" },
				error: withName(new Error("x"), "Error npg_secret_pw"),
			});

			expect(onlyRecord().error.name).toBe("Error [redacted]");
		});
	});

	/**
	 * Contract point 6 (2026-12-17, A6): `error.cause` is `{ name, message, code? }`,
	 * described and redacted as the error's own `name` and `message`, `code` only
	 * when it is a string. One level deep, no `stack`. A Drizzle query error keeps
	 * the database's reason there: its own message holds only the SQL.
	 */
	describe("error.cause", () => {
		const USERNAME = "neon_owner_7f3a";

		/** What Drizzle throws when Postgres refuses the login. */
		function failedLogin(): Error {
			const cause = Object.assign(
				new Error(`password authentication failed for user '${USERNAME}'`),
				{ code: "28P01" },
			);
			return Object.assign(new Error("Failed query: select 1\nparams: ada@example.com"), {
				name: "DrizzleQueryError",
				cause,
			});
		}

		it("logs a Drizzle query error's cause: the database's reason and its SQLSTATE", () => {
			const error = failedLogin();

			logUnhandledError({ ...context, env: { DATABASE_USERNAME: USERNAME }, error });

			const record = onlyRecord();
			expect(record.error).toEqual({
				name: "DrizzleQueryError",
				message: "Failed query: select 1\nparams: [redacted]",
				stack: expect.any(String),
				cause: {
					name: "Error",
					message: "password authentication failed for user '[redacted]'",
					code: "28P01",
				},
			});
			expect(JSON.stringify(record)).not.toContain(USERNAME);
		});

		it.each<[string, () => Error]>([
			["no cause", () => new Error("x")],
			["a cause of undefined", () => new Error("x", { cause: undefined })],
			[
				"a cause that cannot be read",
				() =>
					Object.defineProperty(new Error("x"), "cause", {
						get() {
							throw new Error("no cause");
						},
					}),
			],
		])("leaves out %s", (_case, makeError) => {
			logUnhandledError({ ...context, error: makeError() });

			expect(onlyRecord().error).not.toHaveProperty("cause");
		});

		it.each<[string, unknown, Record<string, unknown>]>([
			[
				"a string",
				"socket hang up 12345678",
				{ name: "NonError", message: "socket hang up [redacted]" },
			],
			["null", null, { name: "NonError", message: "null" }],
			[
				"an object with a code",
				{ code: "28P01" },
				{ name: "NonError", message: "[object Object]" },
			],
		])("logs a cause that is not an Error, %s, as NonError", (_case, cause, logged) => {
			logUnhandledError({
				...context,
				env: { DATABASE_PASSWORD: "12345678" },
				error: new Error("x", { cause }),
			});

			expect(onlyRecord().error.cause).toEqual(logged);
		});

		it.each<[string, unknown]>([
			["a number", 28],
			["undefined", undefined],
			[
				"a getter that throws",
				{
					get() {
						throw new Error("no code");
					},
				},
			],
		])("leaves out a code that is %s", (kind, code) => {
			const cause = new Error("refused");
			if (kind === "a getter that throws") Object.defineProperty(cause, "code", code as object);
			else Object.assign(cause, { code });

			logUnhandledError({ ...context, error: new Error("x", { cause }) });

			expect(onlyRecord().error.cause).toEqual({ name: "Error", message: "refused" });
		});

		it("names the cause as the error is named, and redacts its name and code", () => {
			class UnnamedCause extends Error {}
			const named = Object.assign(new UnnamedCause("refused"), { code: "E 12345678" });

			logUnhandledError({
				...context,
				env: { DATABASE_PASSWORD: "12345678" },
				error: new Error("x", { cause: named }),
			});

			expect(onlyRecord().error.cause).toEqual({
				name: "UnnamedCause",
				message: "refused",
				code: "E [redacted]",
			});
		});

		it("gives a thrown value that is not an Error no cause, even one with a cause property", () => {
			logUnhandledError({ ...context, error: { cause: new Error("refused") } });

			expect(onlyRecord().error).toEqual({ name: "NonError", message: "[object Object]" });
		});

		it("goes one level deep and leaves out the cause's stack", () => {
			const inner = new Error("the socket closed");
			const cause = new Error("connection lost", { cause: inner });

			logUnhandledError({ ...context, error: new Error("x", { cause }) });

			expect(onlyRecord().error.cause).toEqual({ name: "Error", message: "connection lost" });
		});

		it("logs a cause whose message cannot be read as [unreadable]", () => {
			const cause = Object.defineProperty(new Error("x"), "message", {
				get() {
					throw new Error("no message");
				},
			});

			logUnhandledError({ ...context, error: new Error("x", { cause }) });

			expect(onlyRecord().error.cause).toEqual({ name: "Error", message: "[unreadable]" });
		});
	});

	/**
	 * The rule: whatever is thrown, the logger writes exactly one record that
	 * parses, with `name` and `message` strings, `stack` a string or absent,
	 * `cause` absent or strings with no `stack`, and every secret redacted, and it
	 * never throws itself. A `message` that is not
	 * a string is logged as `String(value)`; one that cannot be read as
	 * `[unreadable]`, one that cannot be converted as `[unprintable]`; a `stack`
	 * that is not a string is left out.
	 */
	describe("whatever is thrown, writes one safe record and never throws", () => {
		const SECRET = "12345678";
		const UNREADABLE = Symbol("a getter that throws");

		/** Every value a field of a thrown `Error` can hold at runtime. */
		const FORMS: [string, unknown][] = [
			["undefined", undefined],
			["null", null],
			["a number", 42],
			["a bigint", 10n],
			["a symbol", Symbol("s")],
			["an object", { a: 1 }],
			["an array", [1, 2]],
			["an object String() cannot convert", Object.create(null)],
			["a string holding the secret", `leaked ${SECRET}`],
			["a getter that throws", UNREADABLE],
		];
		const FIELDS = ["name", "message", "stack", "cause"] as const;

		function errorWith(field: (typeof FIELDS)[number], form: unknown): Error {
			const error = new Error(`failed with ${SECRET}`);
			Object.defineProperty(
				error,
				field,
				form === UNREADABLE
					? {
							configurable: true,
							get() {
								throw new Error(`unreadable ${SECRET}`);
							},
						}
					: { configurable: true, writable: true, value: form },
			);
			return error;
		}

		function revokedProxy(): unknown {
			const { proxy, revoke } = Proxy.revocable(new Error(`revoked ${SECRET}`), {});
			revoke();
			return proxy;
		}

		/** Whole thrown values, `Error` or not. */
		const WHOLE: [string, () => unknown][] = [
			["a revoked Proxy (instanceof throws)", revokedProxy],
			[
				"a Proxy whose getPrototypeOf trap throws",
				() =>
					new Proxy(new Error(`x ${SECRET}`), {
						getPrototypeOf() {
							throw new Error("trap");
						},
					}),
			],
			[
				"a Proxy of an Error whose get trap throws",
				() =>
					new Proxy(new Error(`x ${SECRET}`), {
						get() {
							throw new Error("trap");
						},
					}),
			],
			["a DOMException", () => new DOMException(`aborted ${SECRET}`, "AbortError")],
			["an AggregateError", () => new AggregateError([new Error("a")], `many ${SECRET}`)],
			["an Error subclass", () => new InvariantError(`not initialised ${SECRET}`)],
			["undefined", () => undefined],
			["a bigint", () => 10n],
			["a symbol", () => Symbol(SECRET)],
			["a function", () => () => SECRET],
			["Object.create(null)", () => Object.create(null)],
			[
				"an object whose toString and valueOf throw",
				() => ({
					toString() {
						throw new Error("no");
					},
					valueOf() {
						throw new Error("no");
					},
				}),
			],
			[
				"an object whose Symbol.toPrimitive throws",
				() => ({
					[Symbol.toPrimitive]() {
						throw new Error("no");
					},
				}),
			],
			["a string holding the secret", () => `leaked ${SECRET}`],
			["an Error whose cause is a revoked Proxy", () => new Error("x", { cause: revokedProxy() })],
			[
				"an Error whose cause's get trap throws",
				() =>
					new Error("x", {
						cause: new Proxy(new Error(`x ${SECRET}`), {
							get() {
								throw new Error("trap");
							},
						}),
					}),
			],
		];

		const CASES: [string, () => unknown][] = [
			...FIELDS.flatMap((field) =>
				FORMS.map(([form, value]): [string, () => unknown] => [
					`an Error whose ${field} is ${form}`,
					() => errorWith(field, value),
				]),
			),
			...WHOLE,
		];

		function onlyRecordLine(): string {
			expect(logged, "exactly one record").toHaveLength(1);
			const args = logged[0] ?? [];
			expect(args, "one argument").toHaveLength(1);
			expect(typeof args[0], "a JSON string").toBe("string");
			return args[0] as string;
		}

		describe.each([
			["no secret set", {}],
			["a secret set", { BETTER_AUTH_SECRET: SECRET }],
		])("with %s", (envName, env) => {
			it.each(CASES)("%s", (_case, makeError) => {
				expect(() => logUnhandledError({ ...context, env, error: makeError() })).not.toThrow();

				const line = onlyRecordLine();
				const record = JSON.parse(line) as { error: Record<string, unknown> };
				expect(typeof record.error.name).toBe("string");
				expect(typeof record.error.message).toBe("string");
				expect(["string", "undefined"]).toContain(typeof record.error.stack);
				const cause = record.error.cause as Record<string, unknown> | undefined;
				if (cause !== undefined) {
					expect(typeof cause.name).toBe("string");
					expect(typeof cause.message).toBe("string");
					expect(["string", "undefined"]).toContain(typeof cause.code);
					expect(cause).not.toHaveProperty("stack");
				}
				if (envName === "a secret set") expect(line).not.toContain(SECRET);
			});
		});

		it.each([
			[{ a: 1 }, "[object Object]"],
			[undefined, "undefined"],
			[10n, "10"],
			[Symbol("s"), "Symbol(s)"],
			[Object.create(null), "[object Object]"],
			[UNREADABLE, "[unreadable]"],
		] as const)("logs a message of %o as %s", (form, expected) => {
			logUnhandledError({ ...context, error: errorWith("message", form) });

			expect(onlyRecord().error.message).toBe(expected);
		});

		it("leaves out a stack that is not a string", () => {
			logUnhandledError({ ...context, error: errorWith("stack", { frames: [] }) });

			expect(onlyRecord().error).not.toHaveProperty("stack");
		});

		it("leaves out a stack that is the empty string", () => {
			logUnhandledError({ ...context, error: errorWith("stack", "") });

			expect(onlyRecord().error).not.toHaveProperty("stack");
		});

		it("logs a value it can neither read nor convert as [unprintable]", () => {
			logUnhandledError({ ...context, error: revokedProxy() });

			expect(onlyRecord().error).toEqual({ name: "NonError", message: "[unprintable]" });
		});
	});
});
