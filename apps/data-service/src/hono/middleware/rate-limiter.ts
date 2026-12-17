import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";

type RateLimitBindingKey = {
	[K in keyof Env]: Env[K] extends RateLimit ? K : never;
}[keyof Env];

type RateLimiterOptions = {
	windowSeconds: number;
};

/**
 * Bucket for callers the request carries no address for. Cloudflare stamps
 * `cf-connecting-ip` on everything that reaches a deployed Worker, so beyond dev
 * a missing address means the request bypassed the edge — traffic that deserves
 * to be throttled as one group rather than waved through.
 */
const SHARED_UNIDENTIFIED_KEY = "unidentified";

const resolveKey = (c: Context<{ Bindings: Env }>): string => {
	const address = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for");
	if (address) return address;

	// Nothing sits in front of the local runtime to stamp an address, so *every*
	// local caller is unidentifiable. Collapsing them into one bucket would make
	// unrelated concurrent requests — most visibly, concurrent tests — throttle
	// each other. Dev hands each unattributable caller its own bucket instead.
	if (c.env.CLOUDFLARE_ENV === "dev") return `${SHARED_UNIDENTIFIED_KEY}:${crypto.randomUUID()}`;

	return SHARED_UNIDENTIFIED_KEY;
};

/** What a throttled caller is told, saas-on-cf's shape; `onErrorHandler` adds `requestId`. */
interface ThrottledBody {
	error: string;
	code: "RATE_LIMITED";
	/** Seconds, the same number `Retry-After` carries. */
	retryAfter: number;
}

/** The prepared 429: `onErrorHandler` keeps its body's fields and its `Retry-After`. */
const throttledResponse = (windowSeconds: number): Response => {
	const body: ThrottledBody = {
		error: "Too many requests",
		code: "RATE_LIMITED",
		retryAfter: windowSeconds,
	};
	return Response.json(body, { status: 429, headers: { "Retry-After": String(windowSeconds) } });
};

export const rateLimiter = (
	bindingKey: RateLimitBindingKey,
	{ windowSeconds }: RateLimiterOptions,
): MiddlewareHandler<{ Bindings: Env }> => {
	return async (c, next) => {
		const binding = c.env[bindingKey] as RateLimit;
		const { success } = await binding.limit({ key: resolveKey(c) });
		if (!success) throw new HTTPException(429, { res: throttledResponse(windowSeconds) });
		return next();
	};
};
