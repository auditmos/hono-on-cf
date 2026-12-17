import {
	AppError,
	type ErrorCode,
	type ErrorResponse,
	ErrorResponseSchema,
	logUnhandledError,
} from "@repo/data-ops/errors";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";

function toContentfulStatusCode(code: number): ContentfulStatusCode {
	if (code >= 400 && code <= 599) return code as ContentfulStatusCode;
	return 500;
}

/** An integer from 400 to 599, the only status an `AppError` answers with. */
function isAppErrorStatus(status: number): status is ContentfulStatusCode {
	return Number.isInteger(status) && status >= 400 && status <= 599;
}

/** An `HTTPException`'s `error` when nothing it carries says more, by status. */
const STATUS_TEXT: Partial<Record<number, string>> = {
	400: "Bad Request",
	401: "Unauthorized",
	403: "Forbidden",
	404: "Not Found",
	409: "Conflict",
	429: "Too Many Requests",
};

/** Any other 4xx is "Request failed"; a 5xx is "Internal server error", as the generic 500 says. */
function statusText(status: number): string {
	return STATUS_TEXT[status] ?? (status >= 500 ? "Internal server error" : "Request failed");
}

/** An `HTTPException`'s code when its prepared body names none (contract point 2). */
const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
	400: "VALIDATION",
	401: "UNAUTHORIZED",
	403: "FORBIDDEN",
	404: "NOT_FOUND",
	409: "CONFLICT",
	429: "RATE_LIMITED",
};

/** Any other 4xx is `BAD_REQUEST`; a 5xx is `INTERNAL`. */
function codeForStatus(status: ContentfulStatusCode): ErrorCode {
	if (status >= 500) return "INTERNAL";
	return CODE_BY_STATUS[status] ?? "BAD_REQUEST";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** `text` parsed as JSON, or `undefined` when it is not JSON (`JSON.parse` never returns `undefined`). */
function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** The body of the response an `HTTPException` was built from (`{ res }`). */
interface PreparedBody {
	/** Its fields, when it is a JSON object. */
	json?: Record<string, unknown>;
	/** The body itself when it is not JSON (`bearerAuth`'s `Unauthorized`); else empty. */
	text: string;
}

async function preparedBody(err: HTTPException): Promise<PreparedBody> {
	if (!err.res) return { text: "" };
	try {
		const text = await err.res.text();
		const parsed = parseJson(text);
		if (parsed === undefined) return { text };
		return { json: isRecord(parsed) ? parsed : undefined, text: "" };
	} catch {
		return { text: "" };
	}
}

/**
 * The prepared JSON object's non-empty string `error`; else the non-empty
 * message; else the prepared body's text when it is not JSON; else the status
 * text. The same order in the three Hono templates.
 */
function httpExceptionError(err: HTTPException, prepared: PreparedBody, status: number): string {
	return (
		nonEmptyString(prepared.json?.error) ?? (err.message || prepared.text || statusText(status))
	);
}

/**
 * Prepared headers the answer never takes: the request id, which stays this
 * request's, and the headers that describe the old body, not the JSON one sent
 * instead. A closed list, as in tstack-on-cf: any other header is taken.
 */
const IGNORED_HEADERS = new Set([
	"x-request-id",
	"content-type",
	"content-length",
	"content-encoding",
	"content-language",
	"content-location",
	"content-disposition",
	"content-range",
	"transfer-encoding",
	"etag",
	"last-modified",
]);

/** The values of `Vary` lists, each once whatever its case, in the order they first appear. */
function varyValues(...lists: (string | null)[]): string[] {
	const values = new Map<string, string>();
	for (const list of lists) {
		for (const item of list?.split(",") ?? []) {
			const value = item.trim();
			if (value && !values.has(value.toLowerCase())) values.set(value.toLowerCase(), value);
		}
	}
	return [...values.values()];
}

/**
 * A prepared response's headers (e.g. `Retry-After`) written on the context:
 * every `Set-Cookie` beside those set before the throw, `Vary` values merged
 * into its `Vary`, `IGNORED_HEADERS` left out, and any other name replacing
 * the value set before it. `Headers` gives every name in lower case.
 */
function keepPreparedHeaders(c: Context, err: HTTPException): void {
	if (!err.res) return;
	const prepared = err.res.headers;
	// Iterating yields each cookie on its own, and `c.header` would keep only the last.
	for (const cookie of prepared.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
	for (const [name, value] of prepared) {
		if (name === "set-cookie" || IGNORED_HEADERS.has(name)) continue;
		if (name !== "vary") {
			c.header(name, value);
			continue;
		}
		// `c.res` holds every header set before the throw, by `c.header` or on `c.res.headers`.
		const vary = varyValues(c.res.headers.get("vary"), value);
		if (vary.length) c.header("Vary", vary.join(", "));
	}
}

/**
 * The one `unhandled_error` record (`logUnhandledError`). `route` is the
 * matched endpoint's pattern, not the URL: the last matched route (`-1`), so a
 * `*` middleware that throws logs `/clients/:id`, not its own `/*`.
 */
function logUnexpectedFailure(c: Context, err: unknown, requestId: string): void {
	logUnhandledError({
		error: err,
		requestId,
		method: c.req.method,
		route: routePath(c, -1),
		env: c.env,
	});
}

/**
 * The one place an error body is written. A service's expected failure arrives
 * as the `AppError` that `unwrap` threw; middleware throws an `AppError` or an
 * `HTTPException`; anything else is unexpected. Hono hands `onError` only
 * `Error` instances; a thrown value that is not one reaches this through
 * `catchNonError`.
 */
export async function onErrorHandler(err: unknown, c: Context) {
	const requestId = c.get("requestId") || "unknown";
	c.header("x-request-id", requestId);

	// An expected failure the API chose to answer with: never logged. Any other
	// status (600, 200, 302) is a wiring mistake: the logged generic 500 below.
	if (err instanceof AppError && isAppErrorStatus(err.status)) {
		const body: ErrorResponse = {
			error: err.message,
			code: err.code,
			...(err.field === undefined ? {} : { field: err.field }),
			requestId,
		};
		return c.json(body, err.status);
	}

	if (err instanceof HTTPException) {
		const status = toContentfulStatusCode(err.status);
		// A 4xx is an answer the API chose to give; only a 5xx is a failure.
		if (status >= 500) logUnexpectedFailure(c, err, requestId);
		const prepared = await preparedBody(err);
		const { field: sentField, ...sent } = prepared.json ?? {};
		// The contract's own `field` decides, so every body written here parses with it.
		const field = ErrorResponseSchema.shape.field.safeParse(sentField);
		const body: ErrorResponse & Record<string, unknown> = {
			...sent,
			error: httpExceptionError(err, prepared, status),
			code: nonEmptyString(prepared.json?.code) ?? codeForStatus(status),
			...(field.success && field.data !== undefined ? { field: field.data } : {}),
			requestId,
		};
		// Onto the context, not the answer's init: once `c.res` exists (CORS writes it
		// before the route runs), Hono's `c.res` setter puts the context's headers
		// back over whatever this returns.
		keepPreparedHeaders(c, err);
		return c.json(body, status);
	}

	// Never `err.message`: a Drizzle error's message is the SQL and its parameters.
	// It goes to the log, its parameters redacted (`logUnhandledError`).
	logUnexpectedFailure(c, err, requestId);
	return c.json({ error: "Internal server error", code: "INTERNAL", requestId }, 500);
}

/**
 * Hono's `compose` passes `onError` only an `Error`, so anything else thrown
 * (a string, a plain object) would skip `onErrorHandler` and reach Cloudflare's
 * own 500, with no record. This hands such a value to `onErrorHandler`: the
 * generic 500 and a `NonError` record. Registered after the middlewares that only
 * add headers (`requestId()`, CORS), so they finish on that 500 as on any other,
 * and ahead of every other middleware and route. An `Error` is rethrown
 * untouched: `onError` answers it where it was thrown.
 */
export const catchNonError: MiddlewareHandler = async (c, next) => {
	try {
		await next();
	} catch (thrown) {
		if (thrown instanceof Error) throw thrown;
		c.res = await onErrorHandler(thrown, c);
	}
};
