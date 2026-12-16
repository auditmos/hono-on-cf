---
paths:
  - "apps/data-service/**/*.ts"
---

# Hono Framework Rules

## App Setup

- Type bindings via `Hono<{ Bindings: Env }>` (`Env` is ambient — no import)
- Access env via `c.env`, not `process.env`
- `App` in `src/hono/app.ts` is not the Worker's default export: the `WorkerEntrypoint` class in `src/index.ts` forwards `fetch()` to `App.fetch`

## Middleware Chain

Global, in `app.ts`: Hono's built-in `requestId()` from `hono/request-id` → `App.onError(onErrorHandler)` → CORS → `rateLimiter("RATE_LIMIT_AUTH")` on `/api/auth/*` only. Everything else is per route, in this order: rate limit, `requireAuth()`, `zValidator`.

The request id: a caller's `X-Request-Id` is kept when it is ≤ 255 characters of `[A-Za-z0-9_=-]`, else the `cf-ray` header (the `generator` passed in `app.ts`), else a fresh UUID. The built-in sets the `X-Request-Id` response header before the route runs; `onErrorHandler` puts the same id in error bodies and the `unhandled_error` log record. Don't write a request-id middleware of your own; a test that builds its own small app uses the built-in with no options.

```ts
health.get("/ready", rateLimiter("RATE_LIMIT_HEALTH", { windowSeconds: 60 }), handler);
clients.post("/", requireAuth(), zValidator("json", ClientCreateRequestSchema), handler);
```

## Handlers and Services

- Handlers are thin: validate, call one service, map its `Result<T>` with the local `resultToResponse`
- Services hold the business logic and data-ops calls, and return `Result<T>` from `types/result.ts` — never throw
- `AppError` is `{ code, message, status, field? }`

## Request Validation

**ALWAYS** validate with `zValidator` from `@hono/zod-validator` and a named schema from `@repo/data-ops/{domain}` — never inline `z.object()`, raw `parse()`/`safeParse()`, or `c.req.json()` in a handler. Missing schema → add it to data-ops first.

```ts
clients.get("/:id", requireAuth(), zValidator("param", IdParamSchema), async (c) => {
  const { id } = c.req.valid("param");
  return resultToResponse(c, await clientService.getClientById(id));
});
```

## Errors

| Source | How | Body |
|---|---|---|
| Service | return `{ ok: false, error: AppError }` | `{ error, code }` with the `AppError` status |
| Middleware short-circuit (auth, rate limit) | `throw new HTTPException(status, { message })` from `hono/http-exception` | `{ error, requestId }`, written by `onErrorHandler` |
| Validation failure | `zValidator`'s own default | 400 with Zod's `safeParse` result |
| Anything unexpected | let it propagate | 500 `{ error: "Internal server error", code: "INTERNAL", requestId }`, from `onErrorHandler`, which logs one `unhandled_error` record with secret values redacted. `err.message` never reaches the client |

- Never `return c.json(...)` an error from middleware: it skips `onErrorHandler`, so the body loses `requestId`. The `no-middleware-json-response` Biome plugin fails lint on any `c.json` in `apps/data-service/src/hono/middleware/` except `error-handler.ts`. Headers set with `c.header()` before the throw (e.g. `Retry-After`) are kept
- An `HTTPException` of 5xx keeps its own body and is logged like an unexpected error; a 4xx is never logged
- Don't add an `ApiError` class: `HTTPException` and `Result<T>` cover every request
- A check that runs at Worker startup, outside any request (e.g. `assertCorsConfig`), throws its own typed error class — there is no Hono context, and the `no-raw-throw` Biome plugin bans `throw new Error(...)`
- `ErrorResponseSchema` in `@repo/data-ops/client` describes both error bodies — change it with them

### Postgres errors

Drizzle wraps them in `DrizzleQueryError`: the pg error is in `error.cause`, and `error.message` is only `"Failed query: <SQL>\nparams: …"`. Map constraint violations by `error.cause.code` (`23505` = unique violation), as `isUniqueViolation` in `services/client-service.ts` does.

## Success Responses

- The service's data as-is: `c.json(result.data, status)`; a delete returns `c.body(null, 204)`
- Lists: `{ data, pagination: { total, limit, offset, hasMore } }` (`ClientListResponseSchema`)
