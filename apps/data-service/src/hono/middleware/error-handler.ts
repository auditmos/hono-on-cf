import { AppError, type ErrorResponse } from "@repo/data-ops/errors";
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

async function getHttpExceptionMessage(e: HTTPException): Promise<string> {
	if (e.message) return e.message;
	try {
		const res = e.getResponse();
		return (await res.text()) || getHttpStatusMessage(e.status);
	} catch {
		return getHttpStatusMessage(e.status);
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
		// A 4xx is an answer the API chose to give; only a 5xx is a failure.
		if (err.status >= 500) logUnexpectedFailure(c, err, requestId);
		const msg = await getHttpExceptionMessage(err);
		return c.json({ error: msg, requestId }, toContentfulStatusCode(err.status));
	}

	// Never `err.message`: a Drizzle error's message is the SQL and its parameters.
	// It goes to the log instead.
	logUnexpectedFailure(c, err, requestId);
	return c.json({ error: "Internal server error", code: "INTERNAL", requestId }, 500);
}
