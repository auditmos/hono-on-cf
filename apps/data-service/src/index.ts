import { WorkerEntrypoint } from "cloudflare:workers";
import { setAuth } from "@repo/data-ops/auth/server";
import { getDb, initDatabase } from "@repo/data-ops/database/setup";
import { InvariantError, SECRET_ENV_KEYS } from "@repo/data-ops/errors";
import { App } from "@/hono/app";
import { assertCorsConfig, getTrustedOrigins } from "@/hono/middleware/cors";

/**
 * An empty secret uploads without an error, and Better Auth replaces an empty one with
 * the default published in its source code. Local development only gets the dev server's
 * warning (`vite.config.mts`), so a clone starts before it has a database.
 */
const assertSecrets = (env: Env): void => {
	if (env.CLOUDFLARE_ENV === "dev") return;
	const empty = SECRET_ENV_KEYS.filter((key) => !env[key]?.trim());
	if (empty.length > 0) {
		throw new InvariantError(
			`Secrets without a value on "${env.CLOUDFLARE_ENV}": ${empty.join(", ")}`,
		);
	}
};

export default class DataService extends WorkerEntrypoint<Env> {
	constructor(ctx: ExecutionContext, env: Env) {
		super(ctx, env);
		assertCorsConfig(env);
		assertSecrets(env);
		initDatabase({
			host: env.DATABASE_HOST,
			username: env.DATABASE_USERNAME,
			password: env.DATABASE_PASSWORD,
		});
		setAuth({
			secret: env.BETTER_AUTH_SECRET,
			baseURL: env.BETTER_AUTH_URL,
			trustedOrigins: (request) => getTrustedOrigins(env, request),
			adapter: {
				drizzleDb: getDb(),
				provider: "pg",
			},
		});
	}
	fetch(request: Request) {
		return App.fetch(request, this.env, this.ctx);
	}
}
