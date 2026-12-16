import {
	AppError,
	type ErrorCode,
	type ErrorResponse,
	ErrorResponseSchema,
} from "@repo/data-ops/errors";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";

function toContentfulStatusCode(code: number): ContentfulStatusCode {
	if (code >= 400 && code <= 599) return code as ContentfulStatusCode;
	return 500;
}

function getHttpStatusMessage(status: number): string {
	const messages: Record<number, string> = {
		400: "Bad Request",
		401: "Unauthorized",
		403: "Forbidden",
		404: "Not Found",
		409: "Conflict",
		429: "Too Many Requests",
		500: "Internal Server Error",
	};
	return messages[status] || "Error";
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

function parseJsonObject(text: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** The body of the response an `HTTPException` was built from (`{ res }`): its JSON object, else its text. */
interface PreparedBody {
	json?: Record<string, unknown>;
	text: string;
}

async function preparedBody(err: HTTPException): Promise<PreparedBody> {
	if (!err.res) return { text: "" };
	try {
		const text = await err.res.text();
		return { json: parseJsonObject(text), text };
	} catch {
		return { text: "" };
	}
}

/**
 * Its message; when that is empty, the prepared JSON body's `error`; else the
 * prepared text body; else the status text.
 */
function httpExceptionError(err: HTTPException, prepared: PreparedBody, status: number): string {
	if (err.message) return err.message;
	if (prepared.json) return nonEmptyString(prepared.json.error) ?? getHttpStatusMessage(status);
	return prepared.text || getHttpStatusMessage(status);
}

/** Headers this answer sets itself: the body is JSON, and the request id is the request's own. */
const ANSWER_OWN_HEADERS = new Set(["content-type", "content-length", "x-request-id"]);

/**
 * A prepared response's headers (e.g. `Retry-After`), but not those this answer
 * sets itself, written on the context: each `Set-Cookie` adds to those set
 * before the throw, any other name replaces the value set before it.
 */
function keepPreparedHeaders(c: Context, err: HTTPException): void {
	if (!err.res) return;
	for (const [name, value] of err.res.headers) {
		const key = name.toLowerCase();
		if (!ANSWER_OWN_HEADERS.has(key)) c.header(name, value, { append: key === "set-cookie" });
	}
}

interface UnhandledErrorRecord {
	message: "unhandled_error";
	requestId: string;
	method: string;
	route: string;
	error: { name: string; message: string; stack?: string };
}

/**
 * The keys of `.example.vars` ("Secrets only"). A driver can echo the credential
 * it was handed back inside an error message, so their values never reach the log.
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

/** Longest first, so a secret that contains another is replaced whole. */
function secretValues(env: unknown): string[] {
	if (typeof env !== "object" || env === null) return [];
	const record = env as Record<string, unknown>;
	const found: string[] = [];
	for (const key of SECRET_ENV_KEYS) {
		const value = record[key];
		if (typeof value === "string" && value.length >= MIN_REDACTABLE_LENGTH) found.push(value);
	}
	return found.sort((a, b) => b.length - a.length);
}

function redact(text: string, secrets: string[]): string {
	let out = text;
	for (const secret of secrets) out = out.replaceAll(secret, "[redacted]");
	return out;
}

function describeError(err: Error, secrets: string[]): UnhandledErrorRecord["error"] {
	return {
		// Hono's HTTPException leaves `name` as "Error".
		name: err instanceof HTTPException ? "HTTPException" : err.name,
		message: redact(err.message, secrets),
		...(err.stack ? { stack: redact(err.stack, secrets) } : {}),
	};
}

/**
 * `onError` catches the error, so the Worker never records it: this line is the
 * only trace an incident leaves. `route` is the matched pattern, not the URL, and
 * secret env values are redacted. The record still holds what the caller sent:
 * `requestId` can be their own `x-request-id`, and a Drizzle error's message and
 * stack carry the query's parameters (e.g. an email).
 */
function logUnexpectedFailure(c: Context, err: Error, requestId: string): void {
	const record: UnhandledErrorRecord = {
		message: "unhandled_error",
		requestId,
		method: c.req.method,
		route: routePath(c),
		error: describeError(err, secretValues(c.env)),
	};
	// biome-ignore lint/suspicious/noConsole: the one log line for an unexpected failure
	console.error(JSON.stringify(record));
}

/**
 * The one place an error body is written. A service's expected failure arrives
 * as the `AppError` that `unwrap` threw; middleware throws an `AppError` or an
 * `HTTPException`; anything else is unexpected. Hono hands `onError` only
 * `Error` instances; anything else thrown propagates past it.
 */
export async function onErrorHandler(err: Error, c: Context) {
	const requestId = c.get("requestId") || "unknown";
	c.header("x-request-id", requestId);

	// An expected failure the API chose to answer with: never logged.
	if (err instanceof AppError) {
		const body: ErrorResponse = {
			error: err.message,
			code: err.code,
			...(err.field === undefined ? {} : { field: err.field }),
			requestId,
		};
		return c.json(body, toContentfulStatusCode(err.status));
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
	// It goes to the log instead.
	logUnexpectedFailure(c, err, requestId);
	return c.json({ error: "Internal server error", code: "INTERNAL", requestId }, 500);
}
