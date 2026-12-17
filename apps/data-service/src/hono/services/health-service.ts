import { checkDatabase as checkDatabaseQuery, type DatabaseStatus } from "@repo/data-ops/health";

/** `env` holds the secrets the failure's log line is redacted with. */
export async function checkDatabase(env: Env): Promise<DatabaseStatus> {
	return checkDatabaseQuery(env);
}
