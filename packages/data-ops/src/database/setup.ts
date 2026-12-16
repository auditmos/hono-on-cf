// packages/data-ops/database/setup.ts
import { drizzle } from "drizzle-orm/neon-http";
import * as authSchema from "../drizzle/auth-schema";
import * as authRelations from "../drizzle/relations";
import { InvariantError } from "../errors";

const schema = { ...authSchema, ...authRelations };

/** The one source of this message, for `config/auth.ts` and the seed script. */
export function missingDatabaseEnvError(): InvariantError {
	return new InvariantError("Missing required DATABASE_* environment variables");
}

let db: ReturnType<typeof drizzle<typeof schema>>;

export function initDatabase(connection: { host: string; username: string; password: string }) {
	if (db) {
		return db;
	}
	const username = encodeURIComponent(connection.username);
	const password = encodeURIComponent(connection.password);
	const connectionString = `postgres://${username}:${password}@${connection.host}`;
	db = drizzle(connectionString, { schema });
	return db;
}

export function getDb() {
	if (!db) {
		throw new InvariantError("Database not initialized: call initDatabase() first");
	}
	return db;
}
