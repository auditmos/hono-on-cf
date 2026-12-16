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
 * `onError` catches the error, so the Worker never records it: this line is the
 * only trace an incident leaves. It carries the matched route pattern, never the
 * URL, headers or body, so nothing the caller sent is read back out of the log.
 */
function logUnexpectedFailure(c: Context, err: Error, requestId: string): void {
	const record: UnhandledErrorRecord = {
		message: "unhandled_error",
		requestId,
		method: c.req.method,
		route: routePath(c),
		error: { name: err.name, message: err.message, stack: err.stack },
	};
	// biome-ignore lint/suspicious/noConsole: the one log line for an unexpected failure
	console.error(JSON.stringify(record));
}

/**
 * The one place an error body is written. Hono hands `onError` only `Error`
 * instances; anything else thrown propagates past it.
 */
export async function onErrorHandler(err: Error, c: Context) {
	const requestId = c.get("requestId") || "unknown";
	c.header("x-request-id", requestId);

	if (err instanceof HTTPException) {
		const msg = await getHttpExceptionMessage(err);
		return c.json({ error: msg, requestId }, toContentfulStatusCode(err.status));
	}

	// Never `err.message`: a Drizzle error's message is the SQL and its parameters.
	// It goes to the log instead.
	logUnexpectedFailure(c, err, requestId);
	return c.json({ error: "Internal server error", code: "INTERNAL", requestId }, 500);
}
