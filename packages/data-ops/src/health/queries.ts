import { sql } from "drizzle-orm";
import { getDb } from "../database/setup";
import { redactedErrorMessage } from "../errors";
import type { DatabaseStatus } from "./schema";

type PgErrorCause = Error & { code?: string };

function extractCause(
	error: unknown,
	env: unknown,
): { message: string; code?: string } | undefined {
	if (!(error instanceof Error) || !error.cause) return undefined;
	const cause = error.cause;
	const message = redactedErrorMessage(cause, env);
	const code = cause instanceof Error ? (cause as PgErrorCause).code : undefined;
	return code === undefined ? { message } : { message, code };
}

/**
 * Whether the database answers. A failure is logged, never thrown, its message
 * and its cause's redacted with `env`'s secrets as the `unhandled_error` record
 * is: a wrong password's "password authentication failed for user …" carries
 * `DATABASE_USERNAME`.
 */
export async function checkDatabase(env: unknown): Promise<DatabaseStatus> {
	try {
		const db = getDb();
		await db.execute(sql`SELECT 1`);
		return "connected";
	} catch (error) {
		const cause = extractCause(error, env);
		// biome-ignore lint/suspicious/noConsole: structured observability log; see Cloudflare best practice #16
		console.error(
			JSON.stringify({
				event: "health.database.check_failed",
				message: redactedErrorMessage(error, env),
				...(cause ? { cause } : {}),
			}),
		);
		return "disconnected";
	}
}
