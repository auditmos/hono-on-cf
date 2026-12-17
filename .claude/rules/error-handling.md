# Error Handling (Cross-Package)

data-service's errors follow the contract shared with tstack-on-cf, saas-on-cf and astro-on-cf. The contract, this template's adaptation and every decision: `docs/decisions/error-handling.md`. Each response, source by source: the Errors table in `.claude/rules/data-service/hono.md`.

## Layered Approach

| Layer | Pattern | Location |
|---|---|---|
| Errors module | `ErrorCode`, `AppError`, `InvariantError`, `Result<T>`, `unwrap`, `isUniqueViolation`, `ErrorResponseSchema`, `logUnhandledError`, `redactedErrorMessage`, `SECRET_ENV_KEYS`, `logAuthEvent` | `@repo/data-ops/errors` (`packages/data-ops/src/errors.ts`) |
| Queries | Return rows or throw; Drizzle wraps a pg error in `DrizzleQueryError`, the pg code in `error.cause.code` | data-ops domain folders |
| Services | Return `Result<T>` for a failure the caller should expect, never throw it; let anything else propagate | `apps/data-service/src/hono/services/` |
| Handlers | `validate(target, schema)`, then `c.json(unwrap(await service.x()), status)` | `apps/data-service/src/hono/handlers/` |
| Middleware | Throw `AppError` or `HTTPException`, never answer an error with `c.json` | `apps/data-service/src/hono/middleware/` |
| Renderer | `onErrorHandler`, the one function that writes an error body | `apps/data-service/src/hono/middleware/error-handler.ts` |

## Classes and Codes

- `AppError(message, code, status, field?)`: an expected failure; its message, code and field reach the client
- `InvariantError(message)`: the code or its wiring is wrong (not initialised, missing config, a failed startup check). Not an `AppError`, so it becomes a logged, generic 500
- No other class extends `Error`, and never `throw new Error(...)`. No `ApiError`: no frontend calls this API
- `ErrorCode`: `VALIDATION` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `RATE_LIMITED` 429, `BAD_REQUEST` any other 4xx, `INTERNAL` 5xx, plus the domain code `NOT_APPROVED` 403. Add a domain code when a client must branch on it; never rename a core one

## The Body

- `{ error, code, field?, requestId }`. Clients branch on `code`, never on `error`. `requestId` equals `X-Request-Id`, set by Hono's built-in `requestId()` in `app.ts`; never derive an id of your own
- `field` is in the body whenever it is a string, `""` included, for an `AppError` and an `HTTPException` alike: test it with `=== undefined`, never for truthiness
- Other fields only from an `HTTPException`'s prepared JSON response: the 429's `retryAfter`, the same number of seconds as `Retry-After`
- Validation answers the first issue's message, `field` its path joined by `.`; never Zod's `error.message` or `z.prettifyError()`
- An unknown route or a wrong method answers 404 `NOT_FOUND` in this body: `App.notFound` throws `HTTPException(404)`, never answers itself
- Anything unexpected answers 500 `{ error: "Internal server error", code: "INTERNAL", requestId }`. `err.message` never reaches a response: a Drizzle message carries the SQL and its parameters

## What Is Logged

- `onErrorHandler` logs an `HTTPException` of 500 or more and anything that is neither an `AppError` nor an `HTTPException`, `InvariantError` included. Never an `AppError`, whatever its status, a 5xx included; never a 4xx `HTTPException`
- One record per error, written by `logUnhandledError`: `console.error(JSON.stringify({ message: "unhandled_error", requestId, method, route, error: { name, message, stack } }))`. Never log an error another way (`console.error(err)`, a catch that logs and rethrows): let it propagate. The readiness check's own line (`checkDatabase(env)` in `packages/data-ops/src/health/queries.ts`) is the one other error log: its message and its cause's go through `redactedErrorMessage(error, env)`, the record's redaction (a wrong password's message names `DATABASE_USERNAME`)
- `route` is `routePath(c, -1)` from `hono/route`: the matched endpoint's pattern (`/clients/:id`) even when a `*` middleware threw, never the URL
- `error.name` is the error's own non-empty `name` unless it is `"Error"`; else its constructor's name (`HTTPException`); else `"Error"`. A thrown non-`Error` logs `{ name: "NonError", message }`. `stack` only when it is a non-empty string
- Redacted in `name`, `message` and `stack`: each `SECRET_ENV_KEYS` value of 8+ characters, as written and percent-encoded, overlapping matches merged into one `[redacted]`; and a failed Drizzle query's parameters (after `\nparams: `), the SQL kept. `SECRET_ENV_KEYS` equals the keys of `apps/data-service/.example.vars`, the `DATABASE_*` three among them: a new secret goes in both, or `error-handler.test.ts` fails
- Logging never throws, whatever was thrown
- Better Auth: `createBetterAuth` keeps `logger: { log: logAuthEvent }` (one `auth_log` line per event, every other argument dropped) and `onAPIError: { throw: true }` (an error its router doesn't answer reaches `onErrorHandler`: the 500 above, one record with `route: "/api/auth/*"`). An `APIError` keeps Better Auth's own status and `{ message, code }`. Details: `.claude/rules/data-ops/better-auth.md`

## Tests

`apps/data-service/src/hono/middleware/error-handler.test.ts` and `error-handler-http-exception.test.ts` (bodies, logging, headers), `apps/data-service/src/hono/app-not-found.test.ts`, `apps/data-service/src/hono/app-auth-logs.test.ts`, `apps/data-service/src/hono/middleware/rate-limiter.test.ts` (the 429), `packages/data-ops/src/errors-log-unhandled.test.ts`, `errors-redaction.test.ts` and `errors-query-params.test.ts` (the record), `packages/data-ops/src/auth/setup-logger.test.ts`, `scripts/biome-plugins.test.ts` (the lint plugins).
