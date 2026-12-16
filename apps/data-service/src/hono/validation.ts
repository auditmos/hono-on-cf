import { zValidator } from "@hono/zod-validator";
import { AppError } from "@repo/data-ops/errors";
import type { Env as HonoEnv, ValidationTargets } from "hono";
import type { z } from "zod";

/** What `zValidator` hands its hook, as far as the hook reads it. */
type ParseResult =
	| { success: true }
	| {
			success: false;
			error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] };
	  };

/**
 * A failed parse becomes a VALIDATION `AppError` a client can act on: the first
 * issue's message, and its path joined by "." as `field` (none when the path is
 * empty, as for an object-level refine). Zod's own `error.message` is a JSON dump
 * of every issue.
 */
function throwFirstIssue(result: ParseResult): void {
	if (result.success) return;
	const [issue] = result.error.issues;
	const field = issue?.path.length ? issue.path.map(String).join(".") : undefined;
	throw new AppError(issue?.message ?? "Invalid request", "VALIDATION", 400, field);
}

/**
 * `zValidator` with a hook that throws, so a failure is answered by
 * `onErrorHandler` as `{ error, code: "VALIDATION", field?, requestId }` and
 * `c.req.valid(target)` stays typed by the schema.
 */
export function validate<Target extends keyof ValidationTargets, Schema extends z.ZodType>(
	target: Target,
	schema: Schema,
): Validator<Target, Schema> {
	return zValidator(target, schema, throwFirstIssue);
}

/** `zValidator`'s own middleware type for this target and schema (its hook answers nothing). */
type Validator<Target extends keyof ValidationTargets, Schema extends z.ZodType> = ReturnType<
	typeof zValidator<Schema, Target, HonoEnv, string>
>;
