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

Global, in `app.ts`: Hono's built-in `requestId()` from `hono/request-id` → CORS → `catchNonError` from `middleware/error-handler.ts` (Hono passes only an `Error` to `onError`; this hands a thrown string or object to `onErrorHandler`) → `App.onError(onErrorHandler)` → `App.notFound`, which throws `HTTPException(404)` → `rateLimiter("RATE_LIMIT_AUTH", { windowSeconds: 60 })` on `/api/auth/*` only. A middleware that only adds headers goes before `catchNonError`, so its 500 carries them as any other error answer does; any other middleware goes after it. Everything else is per route, in this order: rate limit, `requireAuth()`, `validate`.

The request id: a caller's `X-Request-Id` is kept when it is ≤ 255 characters of `[A-Za-z0-9_=-]`, else the `cf-ray` header (the `generator` passed in `app.ts`), else a fresh UUID. The built-in sets the `X-Request-Id` response header before the route runs; `onErrorHandler` puts the same id in error bodies and the `unhandled_error` log record. Don't write a request-id middleware of your own; a test that builds its own small app uses the built-in with no options.

```ts
health.get("/ready", rateLimiter("RATE_LIMIT_HEALTH", { windowSeconds: 60 }), handler);
clients.post("/", requireAuth(), validate("json", ClientCreateRequestSchema), handler);
```

## Handlers and Services

- Handlers are thin: validate, call one service, answer `c.json(unwrap(await service.x()), status)`. `unwrap` returns the data or throws the failed result's `AppError`, so a handler never writes error JSON
- Services hold the business logic and data-ops calls, and return `Result<T>` for failures their caller should expect: `{ ok: false, error: new AppError(message, code, status, field?) }`. They never throw those; anything unexpected propagates
- `AppError`, `Result`, `unwrap`, `ErrorCode` and `isUniqueViolation` are imported only from `@repo/data-ops/errors`. The contract and this template's adaptation: `docs/decisions/error-handling.md`; the rules across both packages: `.claude/rules/error-handling.md`

## Request Validation

**ALWAYS** validate with `validate(target, schema)` from `apps/data-service/src/hono/validation.ts` and a named schema from `@repo/data-ops/{domain}` — never `zValidator` directly, inline `z.object()`, raw `parse()`/`safeParse()`, or `c.req.json()` in a handler. Missing schema → add it to data-ops first.

`validate` is `zValidator` (kept for its `c.req.valid()` typing) with a hook that throws `AppError(<first issue's message>, "VALIDATION", 400, <its path joined by ".">)`, so a failure answers 400 `{ error, code: "VALIDATION", field?, requestId }`: only the first issue, `field` like `email`, `address.zip` or `items.0.name`, and no `field` when the path is empty (an object-level refine). A body sent as `application/json` that doesn't parse never reaches the hook: Hono throws `HTTPException(400, "Malformed JSON in request body")`, which the status table also answers as `VALIDATION`, without `field`.

```ts
clients.get("/:id", requireAuth(), validate("param", IdParamSchema), async (c) => {
  const { id } = c.req.valid("param");
  return c.json(unwrap(await clientService.getClientById(id)), 200);
});
```

## Errors

`onErrorHandler` is the one function that writes an error body. Every body is `{ error, code, field?, requestId }`:

| Source | How | Body |
|---|---|---|
| Service failure | return `{ ok: false, error: new AppError(…) }`; the handler's `unwrap` throws it | `{ error, code, field?, requestId }` with the `AppError` status, `field` present whenever it is a string (`""` included); never logged when the status is an integer from 400 to 599, a 5xx included. Any other status (600, 200, 302) is a wiring mistake: the logged generic 500 below |
| Middleware short-circuit, auth | `throw new AppError("Unauthorized", "UNAUTHORIZED", 401)` / `AppError("Account not approved", "NOT_APPROVED", 403)` | as above |
| Middleware short-circuit, rate limit | `throw new HTTPException(429, { res })` from `hono/http-exception`, `res` a prepared JSON response `{ error: "Too many requests", code: "RATE_LIMITED", retryAfter }` with `Retry-After`, both `windowSeconds` (saas-on-cf's shape) | 429 `{ error: "Too many requests", code: "RATE_LIMITED", retryAfter, requestId }`, `retryAfter` a number, with `Retry-After` |
| Any `HTTPException` | thrown | `code` from its status: 400 `VALIDATION`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT`, 429 `RATE_LIMITED`, other 4xx `BAD_REQUEST`, 5xx `INTERNAL`. `error` is the prepared JSON body's non-empty string `error`, else the non-empty message, else the prepared body's text when it is not JSON (`bearerAuth`'s `Unauthorized`), else the status text (`Bad Request`, `Unauthorized`, `Forbidden`, `Not Found`, `Conflict`, `Too Many Requests`, any other 4xx `Request failed`, any 5xx `Internal server error`). Built from a prepared JSON response, its body's own `code` wins, its other fields are kept (`field` only as a string), and its headers are written on the context, as in tstack-on-cf: never `X-Request-Id` nor a header of the old body (`Content-Type`, `Content-Length`, `Content-Encoding`, `Content-Language`, `Content-Location`, `Content-Disposition`, `Content-Range`, `Transfer-Encoding`, `ETag`, `Last-Modified`), each `Set-Cookie` appended beside the context's, `Vary` merged with the context's (each value once, compared case-insensitively, first spelling and order kept), and any other name replacing the context's value (not passed to `c.json`: behind CORS, Hono's `c.res` setter would put the context's back); `requestId` is always the request's |
| Validation failure | `validate(target, schema)`'s hook throws `AppError(<first issue's message>, "VALIDATION", 400, <path joined by ".">)`; malformed JSON is Hono's `HTTPException(400)` | 400 `{ error, code: "VALIDATION", field?, requestId }`, `field` omitted for an empty path and for malformed JSON |
| No route matches (a wrong method on a known path too) | `App.notFound` throws `HTTPException(404)`; never on `/api/auth/*`, where Better Auth answers every path | 404 `{ error: "Not Found", code: "NOT_FOUND", requestId }`; not logged |
| Anything unexpected, a thrown non-`Error` included | let it propagate | 500 `{ error: "Internal server error", code: "INTERNAL", requestId }`, and one `unhandled_error` log record (a non-`Error` as `{ name: "NonError", message }`), written by `logUnhandledError` from `@repo/data-ops/errors`: `route` is the endpoint's pattern (`routePath(c, -1)`, so a throwing `*` middleware logs `/clients/:id`), the error's `cause` is `{ name, message, code? }` (Drizzle's Postgres reason and SQLSTATE), and secret values (as written and percent-encoded) and a failed query's parameters are `[redacted]`. `err.message` never reaches the client |

- Never `return c.json(...)` an error from middleware or a handler: it skips `onErrorHandler`, so the body loses `requestId`. The `no-middleware-json-response` Biome plugin fails lint, in `apps/data-service/src/hono/middleware/` except `error-handler.ts`, on `c.json`, `c.text`, `c.body`, `c.html` or `c.newResponse` in any function (a one-parameter middleware or a helper handed the context included), on the same calls on the context of any other name in a middleware (a function of two parameters, the context first), and on a middleware that returns `new Response(…)` or `Response.json(…)` itself; a prepared `Response` for an `HTTPException`'s `res` (`rate-limiter.ts`'s one-parameter `throttledResponse`) stays allowed. A destructured context passes the plugin: review owns it. Headers set with `c.header()` before the throw are kept, unless a prepared response's header of the same name replaces them (its `Set-Cookie` adds, its `Vary` merges)
- An `HTTPException` of 5xx is logged like an unexpected error; a 4xx `HTTPException` is not, and an `AppError` whose status is an integer from 400 to 599 never is (a 5xx included)
- Don't add an `ApiError` class: no frontend calls this API, and `AppError`, `HTTPException` and `Result<T>` cover every request
- A check that runs at Worker startup, outside any request (e.g. `assertCorsConfig`), throws `InvariantError(message)` from `@repo/data-ops/errors`: there is no Hono context, a wiring mistake is no `AppError`, and the `no-raw-throw` Biome plugin bans throwing `Error` or a built-in subclass, with or without `new`. Don't add an error class of your own; only `@repo/data-ops/errors` extends `Error` (`no-error-subclass` fails lint on any other)
- `ErrorResponseSchema` in `@repo/data-ops/errors` describes every error body — change it with them
- Known deviation, by decision: Better Auth's own `/api/auth/*` errors (its `APIError`s) are `{ message, code }`
- Under `/api/auth/*`, `createBetterAuth`'s `onAPIError: { throw: true }` makes `getAuth().handler()` answer an `APIError` itself (its status and body, never an `unhandled_error`) and throw anything else (a failed query), which reaches `onErrorHandler` as any unexpected error does: the contract's 500 and one record with `route: "/api/auth/*"`. Don't catch it in `auth-handlers.ts`. Better Auth's own log lines are `auth_log` records (`.claude/rules/data-ops/better-auth.md`). Tests: `apps/data-service/src/hono/app-auth-logs.test.ts`
- Don't answer an unknown route with `c.json` in `App.notFound`: throw, so `onErrorHandler` stays the one writer

### Postgres errors

Drizzle wraps them in `DrizzleQueryError`: the pg error is in `error.cause`, and `error.message` is only `"Failed query: <SQL>\nparams: …"`; the log keeps the SQL and redacts the parameters, and logs the pg error as the record's `error.cause` (its message redacted, its SQLSTATE as `code`). Map constraint violations by `error.cause.code` (`23505` = unique violation) with `isUniqueViolation` from `@repo/data-ops/errors`, as `services/client-service.ts` does.

## Success Responses

- The service's data as-is: `c.json(unwrap(result), status)`; a delete calls `unwrap(result)` and returns `c.body(null, 204)`
- Lists: `{ data, pagination: { total, limit, offset, hasMore } }` (`ClientListResponseSchema`)
