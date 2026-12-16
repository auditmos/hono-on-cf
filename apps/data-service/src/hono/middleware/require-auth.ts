import { getAuth } from "@repo/data-ops/auth/server";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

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
			throw new HTTPException(401, { message: "Unauthorized" });
		}

		if (!session.user.approved) {
			throw new HTTPException(403, { message: "Account not approved" });
		}

		c.set("session", session);

		await next();
	};
};
