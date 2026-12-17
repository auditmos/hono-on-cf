import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import auth from "./handlers/auth-handlers";
import clients from "./handlers/client-handlers";
import health from "./handlers/health-handlers";
import { createCorsMiddleware } from "./middleware/cors";
import { catchNonError, onErrorHandler } from "./middleware/error-handler";
import { rateLimiter } from "./middleware/rate-limiter";

export const App = new Hono<{ Bindings: Env }>();

// A caller's X-Request-Id is kept only when it is at most 255 characters of
// [A-Za-z0-9_=-]; otherwise Cloudflare's ray id, so one id finds the request in
// both this Worker's logs and the edge's; otherwise a fresh UUID.
App.use("*", requestId({ generator: (c) => c.req.header("cf-ray") ?? crypto.randomUUID() }));
App.use("*", createCorsMiddleware());
// `onError` gets only an `Error`; a thrown string or object comes through here instead.
// A middleware that only adds headers goes before it, so its 500 carries them as every
// other error answer does; any other middleware or route goes after it.
App.use("*", catchNonError);
App.onError(onErrorHandler);
// Thrown, not answered: `onErrorHandler` stays the only writer of error bodies,
// so an unknown route gets `{ error, code: "NOT_FOUND", requestId }` too. A wrong
// method on a known path lands here as well: 404, not 405. `/api/auth/*` never
// does: Better Auth answers every method and path under it.
App.notFound(() => {
	throw new HTTPException(404);
});
App.use("/api/auth/*", rateLimiter("RATE_LIMIT_AUTH", { windowSeconds: 60 }));

App.route("/api/auth", auth);
App.route("/health", health);
App.route("/clients", clients);
