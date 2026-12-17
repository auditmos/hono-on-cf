import { sql } from "drizzle-orm";
import { getDb } from "../database/setup";
import { logHealthCheckFailure } from "../errors";
import type { DatabaseStatus } from "./schema";

/**
 * Whether the database answers. A failure is logged, never thrown, as one
 * `health_check_failed` line (`logHealthCheckFailure`): the error and its
 * cause described and redacted with `env`'s secrets as the `unhandled_error`
 * record is. A wrong password's "password authentication failed for user …"
 * sits in the cause and carries `DATABASE_USERNAME`.
 */
export async function checkDatabase(env: unknown): Promise<DatabaseStatus> {
	try {
		const db = getDb();
		await db.execute(sql`SELECT 1`);
		return "connected";
	} catch (error) {
		logHealthCheckFailure({ check: "database", error, env });
		return "disconnected";
	}
}
