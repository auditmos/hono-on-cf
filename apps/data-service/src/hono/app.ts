import { Hono } from "hono";
import { requestId } from "hono/request-id";
import auth from "./handlers/auth-handlers";
import clients from "./handlers/client-handlers";
import health from "./handlers/health-handlers";
import { createCorsMiddleware } from "./middleware/cors";
import { onErrorHandler } from "./middleware/error-handler";
import { rateLimiter } from "./middleware/rate-limiter";

export const App = new Hono<{ Bindings: Env }>();

// A caller's X-Request-Id is kept only when it is at most 255 characters of
// [A-Za-z0-9_=-]; otherwise Cloudflare's ray id, so one id finds the request in
// both this Worker's logs and the edge's; otherwise a fresh UUID.
App.use("*", requestId({ generator: (c) => c.req.header("cf-ray") ?? crypto.randomUUID() }));
App.onError(onErrorHandler);
App.use("*", createCorsMiddleware());
App.use("/api/auth/*", rateLimiter("RATE_LIMIT_AUTH", { windowSeconds: 60 }));

App.route("/api/auth", auth);
App.route("/health", health);
App.route("/clients", clients);
