/**
 * The cross-template error contract (#66), the same module saas-on-cf has.
 * data-service's `onErrorHandler` is the one place these become a response.
 */

import { z } from "zod";

/**
 * Every error body data-service answers, all written by its `onErrorHandler`.
 * `code` is a string rather than `ErrorCode`: a prepared `HTTPException` body
 * may carry its own. Other fields (a 429's `retryAfter`) pass through unread.
 */
export const ErrorResponseSchema = z.object({
	error: z.string(),
	code: z.string(),
	field: z.string().optional(),
	requestId: z.string(),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** The contract's eight core codes, plus this template's domain code `NOT_APPROVED` (403). */
export type ErrorCode =
	| "VALIDATION"
	| "UNAUTHORIZED"
	| "FORBIDDEN"
	| "NOT_FOUND"
	| "CONFLICT"
	| "RATE_LIMITED"
	| "BAD_REQUEST"
	| "INTERNAL"
	| "NOT_APPROVED";

/** An expected failure: its message, code and field reach the client. */
export class AppError extends Error {
	constructor(
		message: string,
		public readonly code: ErrorCode,
		public readonly status: number,
		public readonly field?: string,
	) {
		super(message);
		this.name = "AppError";
	}
}

/**
 * The code or its wiring is wrong (not initialised, missing config, broken
 * contract), never something a caller could fix. Deliberately not an
 * `AppError`: the renderer logs it and answers a generic 500.
 */
export class InvariantError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvariantError";
	}
}

/**
 * What a service returns: its data, or the `AppError` for a failure its caller
 * is expected to handle. Anything unexpected still throws.
 */
export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

/**
 * The data of a successful `Result`, or its `AppError` thrown, so a handler
 * never writes error JSON itself and `onErrorHandler` stays the one renderer.
 */
export function unwrap<T>(result: Result<T>): T {
	if (!result.ok) throw result.error;
	return result.data;
}

/**
 * The keys of data-service's `.example.vars` ("Secrets only"), which its
 * `error-handler.test.ts` holds this list equal to. No caller passes a secret
 * into an error, but a driver can echo the credential it was handed back
 * inside its message, and that message is logged.
 */
export const SECRET_ENV_KEYS = [
	"DATABASE_HOST",
	"DATABASE_USERNAME",
	"DATABASE_PASSWORD",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
] as const;

/** Shorter values would match too much unrelated text to be worth substituting. */
const MIN_REDACTABLE_LENGTH = 8;

/**
 * Each secret value as written and percent-encoded, the form `initDatabase`
 * puts the username and password into the connection string in. The length
 * bound is on the value as written.
 */
function secretValues(env: unknown): string[] {
	if (typeof env !== "object" || env === null) return [];
	const record = env as Record<string, unknown>;
	const found: string[] = [];
	for (const key of SECRET_ENV_KEYS) {
		const value = record[key];
		if (typeof value === "string" && value.length >= MIN_REDACTABLE_LENGTH) {
			found.push(value, ...encodedForm(value));
		}
	}
	return found;
}

/** `encodeURIComponent(value)` where it differs; none for a lone surrogate, which has no encoded form. */
function encodedForm(value: string): string[] {
	try {
		const encoded = encodeURIComponent(value);
		return encoded === value ? [] : [encoded];
	} catch {
		return [];
	}
}

interface Span {
	start: number;
	end: number;
}

/** Drizzle's message for a failed query: `Failed query: <SQL>\nparams: <values>`. */
const FAILED_QUERY = "Failed query: ";
const QUERY_PARAMS = "\nparams: ";

/**
 * Where the parameters start: just past the first `\nparams: ` that follows a
 * `Failed query: `, or past the first `\nparams: ` at all when the text is
 * known to come after one. -1 when there is none.
 */
function paramsStart(text: string, afterFailedQuery = false): number {
	const query = afterFailedQuery ? 0 : text.indexOf(FAILED_QUERY);
	if (query === -1) return -1;
	const params = text.indexOf(QUERY_PARAMS, afterFailedQuery ? 0 : query + FAILED_QUERY.length);
	return params === -1 ? -1 : params + QUERY_PARAMS.length;
}

/** A failed query's parameters in a logged text: everything after its `params: `. The SQL stays. */
function paramSpans(text: string): Span[] {
	const start = paramsStart(text);
	return start === -1 ? [] : [{ start, end: text.length }];
}

/**
 * A stack keeps its frames: each verbatim occurrence of the message loses only
 * its own parameters, and a `\nparams: ` elsewhere after a failed query loses
 * everything after it. Without the message verbatim, everything after
 * `params: ` goes, frames included, since the end of the parameters is unknown.
 */
function stackParamSpans(stack: string, message: string): Span[] {
	const inMessage = paramsStart(message);
	if (inMessage === -1 || !stack.includes(message)) return paramSpans(stack);

	const spans: Span[] = [];
	let from = 0;
	for (let at = stack.indexOf(message); at !== -1; at = stack.indexOf(message, from)) {
		const stray = paramsStart(stack.slice(from, at), from > 0);
		if (stray !== -1) return [...spans, { start: from + stray, end: stack.length }];
		spans.push({ start: at + inMessage, end: at + message.length });
		from = at + message.length;
	}
	const stray = paramsStart(stack.slice(from), true);
	return stray === -1 ? spans : [...spans, { start: from + stray, end: stack.length }];
}

/**
 * Every character that belongs to a literal occurrence of a secret is redacted,
 * and so is every character of `withheld` (a failed query's parameters).
 * Occurrences are found on the original text, overlapping ones of one value
 * included: replacing one secret at a time would leave the tail of a second
 * that overlaps it. Spans that share a character become one `[redacted]`;
 * those that only touch stay separate.
 */
function redact(text: string, secrets: string[], withheld: Span[]): string {
	const spans: Span[] = [...withheld];
	for (const secret of secrets) {
		for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
			spans.push({ start: at, end: at + secret.length });
		}
	}
	spans.sort((a, b) => a.start - b.start);

	const merged: Span[] = [];
	for (const span of spans) {
		const last = merged.at(-1);
		if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
		else merged.push({ ...span });
	}

	let out = "";
	let from = 0;
	for (const { start, end } of merged) {
		out += `${text.slice(from, start)}[redacted]`;
		from = end;
	}
	return out + text.slice(from);
}

/**
 * `String(value)`; the tag of an object `String()` cannot convert
 * (`Object.create(null)`); `[unprintable]` when even that throws (a revoked Proxy).
 */
function toText(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return String(value);
	} catch {
		try {
			return Object.prototype.toString.call(value);
		} catch {
			return "[unprintable]";
		}
	}
}

/** `instanceof` itself throws for a revoked Proxy or a throwing `getPrototypeOf` trap. */
function isError(value: unknown): value is Error {
	try {
		return value instanceof Error;
	} catch {
		return false;
	}
}

const UNREADABLE = Symbol("unreadable");

/** `value[key]`, which may be a getter or a Proxy trap that throws. */
function readField(value: object, key: string): unknown {
	try {
		return Reflect.get(value, key);
	} catch {
		return UNREADABLE;
	}
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The error's own `name`; its class's name where `name` says nothing: not a
 * non-empty string, or the inherited "Error" that a subclass such as Hono's
 * `HTTPException` leaves; "Error" when the class has no usable name either.
 */
function errorName(error: Error): string {
	const own = nonEmptyString(readField(error, "name"));
	if (own !== undefined && own !== "Error") return own;
	const errorClass = readField(error, "constructor");
	const className =
		typeof errorClass === "function" ? nonEmptyString(readField(errorClass, "name")) : undefined;
	return className ?? "Error";
}

/** A cause as the record logs it (contract point 6, A6): one level deep, no `stack`. */
interface LoggedCause {
	name: string;
	message: string;
	code?: string;
}

/** The `error` of a log record: what was thrown, described and redacted. */
interface LoggedError {
	name: string;
	message: string;
	stack?: string;
	cause?: LoggedCause;
}

/** `message` as text: `String(value)` when it is not a string, `[unreadable]` when it cannot be read. */
function errorMessage(error: Error): string {
	const message = readField(error, "message");
	return message === UNREADABLE ? "[unreadable]" : toText(message);
}

/**
 * `error.cause`, its `name` and `message` described and redacted as the
 * error's own, its `code` only when that is a string (a Postgres SQLSTATE,
 * which Drizzle's own message lacks). A cause that is not an `Error` is
 * `NonError`; none, or one that cannot be read, is left out.
 */
function describeCause(error: Error, secrets: string[]): LoggedCause | undefined {
	const cause = readField(error, "cause");
	if (cause === undefined || cause === UNREADABLE) return undefined;
	if (!isError(cause)) return { name: "NonError", message: redactLogged(toText(cause), secrets) };

	const code = readField(cause, "code");
	return {
		name: redactLogged(errorName(cause), secrets),
		message: redactLogged(errorMessage(cause), secrets),
		...(typeof code === "string" ? { code: redactLogged(code, secrets) } : {}),
	};
}

/**
 * Never throws, whatever was thrown: a `message` that is not a string is
 * logged as `String(value)`, one that cannot be read as `[unreadable]`, a
 * `stack` that is not a string is left out, and so is a `cause` that cannot be
 * read. Redacted before `JSON.stringify`: a secret with a `"` or `\` would no
 * longer match once escaped.
 */
function describeError(error: unknown, secrets: string[]): LoggedError {
	if (!isError(error)) return { name: "NonError", message: redactLogged(toText(error), secrets) };

	const message = errorMessage(error);
	const stack = readField(error, "stack");
	const cause = describeCause(error, secrets);
	return {
		name: redactLogged(errorName(error), secrets),
		message: redactLogged(message, secrets),
		...(typeof stack === "string" && stack
			? { stack: redact(stack, secrets, stackParamSpans(stack, message)) }
			: {}),
		...(cause ? { cause } : {}),
	};
}

/** A logged text without its secrets and without a failed query's parameters. */
function redactLogged(text: string, secrets: string[]): string {
	return redact(text, secrets, paramSpans(text));
}

/**
 * The one log record of an unexpected error (#66, point 6), written as a JSON
 * string, the same function saas-on-cf exports. `onError` catches the error, so
 * the Worker never records it: this line is the only trace an incident leaves.
 * It carries the correlation id, the matched route pattern, the stack and the
 * cause's name, message and code, never the URL, headers, cookies or body. The
 * values of {@link SECRET_ENV_KEYS} of 8 or more characters (as written and
 * percent-encoded) and a failed Drizzle query's parameters become `[redacted]`;
 * the SQL stays. `requestId` can still be the caller's own `x-request-id`.
 */
export function logUnhandledError({
	error,
	requestId,
	method,
	route,
	env,
}: {
	error: unknown;
	requestId: string;
	method: string;
	route: string;
	env: unknown;
}): void {
	const record = {
		message: "unhandled_error",
		requestId,
		method,
		route,
		error: describeError(error, secretValues(env)),
	};
	// biome-ignore lint/suspicious/noConsole: this function is the log pipeline
	console.error(JSON.stringify(record));
}

/**
 * The record's `error` for `error`, described and redacted as
 * {@link logUnhandledError} describes it, for a line written outside the
 * Worker: the seed script's `seed_failed` line, with `process.env`. Never throws.
 */
export function describeLoggedError(error: unknown, env: unknown): LoggedError {
	return describeError(error, secretValues(env));
}

/**
 * The log line of a failed health check, which answers a fixed status rather
 * than `error`'s message (#66, point 6, as saas-on-cf exports it):
 * `{ message: "health_check_failed", check, error }`, `check` naming what
 * failed (`database`), `error` described and redacted as `logUnhandledError`
 * describes it, its cause included. Never throws.
 */
export function logHealthCheckFailure({
	check,
	error,
	env,
}: {
	check: string;
	error: unknown;
	env: unknown;
}): void {
	const line = {
		message: "health_check_failed",
		check,
		error: describeError(error, secretValues(env)),
	};
	// biome-ignore lint/suspicious/noConsole: this function is the health check's log pipeline
	console.error(JSON.stringify(line));
}

/** `error.cause.code` when it is a string; nothing when either cannot be read. */
function causeCode(error: Error): string | undefined {
	const cause = readField(error, "cause");
	if (typeof cause !== "object" || cause === null) return undefined;
	const code = readField(cause, "code");
	return typeof code === "string" ? code : undefined;
}

/**
 * Better Auth's `logger.log` (`createBetterAuth`), as in saas-on-cf: one JSON
 * line per event it publishes, `{ message: "auth_log", level, text, errorName?,
 * errorCode? }`. `text` is the first line of its message, cut before
 * `Failed query:`; `errorName` names the first `Error` among the other
 * arguments as `logUnhandledError` does (`errorName`), `errorCode` is that
 * error's `cause.code` when it is a string. Every other argument is dropped:
 * they carry a failed query's parameters (a session token, an email) and
 * whatever else Better Auth passed along. Never throws.
 */
export function logAuthEvent(level: string, message: unknown, ...args: unknown[]): void {
	const firstLine = toText(message).split(/[\r\n]/, 1)[0] ?? "";
	const cut = firstLine.indexOf(FAILED_QUERY.trimEnd());
	const error = args.find(isError);
	const code = error ? causeCode(error) : undefined;
	const line = JSON.stringify({
		message: "auth_log",
		level,
		text: cut === -1 ? firstLine : firstLine.slice(0, cut),
		...(error ? { errorName: redactLogged(errorName(error), []) } : {}),
		...(code === undefined ? {} : { errorCode: redactLogged(code, []) }),
	});
	switch (level) {
		case "error":
			// biome-ignore lint/suspicious/noConsole: this function is Better Auth's log pipeline
			console.error(line);
			return;
		case "warn":
			// biome-ignore lint/suspicious/noConsole: this function is Better Auth's log pipeline
			console.warn(line);
			return;
		default:
			// biome-ignore lint/suspicious/noConsole: this function is Better Auth's log pipeline
			console.log(line);
	}
}

/** Postgres `23505`. Drizzle keeps it in `error.cause.code`; `error.message` holds only the SQL. */
export function isUniqueViolation(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const cause = error.cause;
	if (cause instanceof Error) {
		const pgCode = (cause as Error & { code?: string }).code;
		if (pgCode === "23505") return true;
	}
	return false;
}
