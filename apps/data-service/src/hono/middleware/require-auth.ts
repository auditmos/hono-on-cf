import { getAuth } from "@repo/data-ops/auth/server";
import { AppError } from "@repo/data-ops/errors";
import type { MiddlewareHandler } from "hono";

type AuthSession = Awaited<ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>>;

type SessionData = NonNullable<AuthSession>;

declare module "hono" {
	interface ContextVariableMap {
		session: SessionData;
	}
}

export const requireAuth = (): MiddlewareHandler => {
	return async (c, next) => {
		const auth = getAuth();
		const session = await auth.api.getSession({
			headers: c.req.raw.headers,
		});

		if (!session) {
			throw new AppError("Unauthorized", "UNAUTHORIZED", 401);
		}

		if (!session.user.approved) {
			throw new AppError("Account not approved", "NOT_APPROVED", 403);
		}

		c.set("session", session);

		await next();
	};
};
