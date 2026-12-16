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
