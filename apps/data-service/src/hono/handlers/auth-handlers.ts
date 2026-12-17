import { getAuth } from "@repo/data-ops/auth/server";
import { Hono } from "hono";

const auth = new Hono<{ Bindings: Env }>();

// Better Auth answers its own `APIError`s; anything else `handler()` throws
// (`onAPIError.throw`, a failed query) reaches `onErrorHandler`: the contract's 500.
auth.all("/*", async (c) => {
	const betterAuth = getAuth();
	return betterAuth.handler(c.req.raw);
});

export default auth;
