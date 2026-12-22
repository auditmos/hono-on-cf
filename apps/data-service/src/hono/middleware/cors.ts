import { InvariantError } from "@repo/data-ops/errors";
import type { Context, Next } from "hono";
import { cors } from "hono/cors";

export const assertCorsConfig = (env: Env): void => {
	if (env.CLOUDFLARE_ENV === "dev") return;
	if (!env.ALLOWED_ORIGINS?.trim()) {
		throw new InvariantError(
			`ALLOWED_ORIGINS must be set when CLOUDFLARE_ENV is "${env.CLOUDFLARE_ENV}"`,
		);
	}
};

const getAllowedOrigins = (env: Env): string[] => {
	if (env.CLOUDFLARE_ENV === "dev") {
		return ["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"];
	}

	if (env.ALLOWED_ORIGINS) {
		return env.ALLOWED_ORIGINS.split(",").map((o) => o.trim());
	}

	return [];
};

/** `https://<labels>.localhost`, any port. Its characters leave out `*` and `?`, wildcards to Better Auth. */
const LOCALHOST_ORIGIN = /^https:\/\/([a-z0-9_-]+\.)+localhost(:\d+)?$/i;

/** True in dev for an origin portless serves, such as another project's frontend. */
const isPortlessOrigin = (env: Env, origin: string): boolean =>
	env.CLOUDFLARE_ENV === "dev" && LOCALHOST_ORIGIN.test(origin) && URL.canParse(origin);

/**
 * The origins Better Auth trusts besides its base URL's, for the request it is handling.
 * CORS accepting an origin does not make Better Auth trust it, so both ask `isPortlessOrigin`.
 */
export const getTrustedOrigins = (env: Env, request?: Request): string[] => {
	const origin = request?.headers.get("origin");
	return origin && isPortlessOrigin(env, origin) ? [new URL(origin).origin] : [];
};

export const createCorsMiddleware = () => {
	return async (c: Context<{ Bindings: Env }>, next: Next) => {
		const allowedOrigins = getAllowedOrigins(c.env);

		const corsMiddleware = cors({
			origin: (origin) => {
				const allowed = allowedOrigins.includes(origin) || isPortlessOrigin(c.env, origin);
				return allowed ? origin : undefined;
			},
			allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
			allowHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
			exposeHeaders: ["X-Total-Count", "X-Request-Id"],
			credentials: true,
			maxAge: 86400,
		});

		return corsMiddleware(c, next);
	};
};
