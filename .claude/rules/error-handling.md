# Error Handling (Cross-Package)

data-service's errors follow the contract shared with tstack-on-cf, saas-on-cf and astro-on-cf. The contract, this template's adaptation and every decision: `docs/decisions/error-handling.md`. Each response, source by source: the Errors table in `.claude/rules/data-service/hono.md`.

## Layered Approach

| Layer | Pattern | Location |
|---|---|---|
| Errors module | `ErrorCode`, `AppError`, `InvariantError`, `Result<T>`, `unwrap`, `isUniqueViolation`, `ErrorResponseSchema`, `logUnhandledError`, `redactedErrorMessage`, `SECRET_ENV_KEYS`, `logAuthEvent` | `@repo/data-ops/errors` (`packages/data-ops/src/errors.ts`) |
| Queries | Return rows or throw; Drizzle wraps a pg error in `DrizzleQueryError`, the pg code in `error.cause.code` | data-ops domain folders |
| Services | Return `Result<T>` for a failure the caller should expect, never throw it; let anything else propagate | `apps/data-service/src/hono/services/` |
| Handlers | `validate(target, schema)`, then `c.json(unwrap(await service.x()), status)` | `apps/data-service/src/hono/handlers/` |
| Middleware | Throw `AppError` or `HTTPException`, never answer through the context (`c.json`, `c.text`, `c.body`, `c.html`, `c.newResponse`) | `apps/data-service/src/hono/middleware/` |
| Renderer | `onErrorHandler`, the one function that writes an error body; `catchNonError`, right after `requestId()`, hands it a thrown value that is not an `Error` | `apps/data-service/src/hono/middleware/error-handler.ts` |

## Classes and Codes

- `AppError(message, code, status, field?)`: an expected failure; its message, code and field reach the client
- `InvariantError(message)`: the code or its wiring is wrong (not initialised, missing config, a failed startup check). Not an `AppError`, so it becomes a logged, generic 500
- No other class extends `Error`, a built-in subclass, `AppError`, `InvariantError` or `HTTPException` (`no-error-subclass`), and never throw `Error` or a built-in subclass, with `new` or without, whatever the arguments (`no-raw-throw`). No `ApiError`: no frontend calls this API
- An `AppError`'s status is an integer from 400 to 599. Any other (600, 200, 302) is a wiring mistake: the logged generic 500, as for an `InvariantError`
- `ErrorCode`: `VALIDATION` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `RATE_LIMITED` 429, `BAD_REQUEST` any other 4xx, `INTERNAL` 5xx, plus the domain code `NOT_APPROVED` 403. Add a domain code when a client must branch on it; never rename a core one

## The Body

- `{ error, code, field?, requestId }`. Clients branch on `code`, never on `error`. `requestId` equals `X-Request-Id`, set by Hono's built-in `requestId()` in `app.ts`; never derive an id of your own
- `field` is in the body whenever it is a string, `""` included, for an `AppError` and an `HTTPException` alike: test it with `=== undefined`, never for truthiness
- Other fields only from an `HTTPException`'s prepared JSON response: the 429's `retryAfter`, the same number of seconds as `Retry-After`
- Validation answers the first issue's message, `field` its path joined by `.`; never Zod's `error.message` or `z.prettifyError()`
- An unknown route or a wrong method answers 404 `NOT_FOUND` in this body: `App.notFound` throws `HTTPException(404)`, never answers itself
- Anything unexpected answers 500 `{ error: "Internal server error", code: "INTERNAL", requestId }`. `err.message` never reaches a response: a Drizzle message carries the SQL and its parameters

## What Is Logged

- `onErrorHandler` logs an `HTTPException` of 500 or more and anything that is neither an `AppError` nor an `HTTPException`, `InvariantError` included. An `AppError` whose status is an integer from 400 to 599 is never logged, a 5xx included; never a 4xx `HTTPException`
- **(2026-12-17)** An `AppError` whose status is not an integer from 400 to 599 (e.g. 600, 200, 302) is a wiring mistake, like an `InvariantError`: the renderer logs the record and answers the generic 500 `INTERNAL`
- **(2026-12-17)** A thrown value that is not an `Error` is logged with `error: { name: "NonError", message }` (its text, redacted) and answered as the generic 500. Hono passes only an `Error` to `onError`, so `catchNonError` in `error-handler.ts`, registered right after `requestId()` in `app.ts`, hands such a value to the renderer. Don't register middleware ahead of it, or a non-`Error` thrown there escapes it
- One record per error, written by `logUnhandledError`: `console.error(JSON.stringify({ message: "unhandled_error", requestId, method, route, error: { name, message, stack } }))`. Never log an error another way (`console.error(err)`, a catch that logs and rethrows): let it propagate. `noConsole` is a lint error outside scripts and tests; the deliberate log pipelines carry its `biome-ignore`: `logUnhandledError` and `logAuthEvent` in `errors.ts`, the readiness check's line, and the seed CLI's stderr (`packages/data-ops/src/database/seed/seed.ts`, a script). The readiness check's own line (`checkDatabase(env)` in `packages/data-ops/src/health/queries.ts`) is the one other error log: its message and its cause's go through `redactedErrorMessage(error, env)`, the record's redaction (a wrong password's message names `DATABASE_USERNAME`)
- `route` is `routePath(c, -1)` from `hono/route`: the matched endpoint's pattern (`/clients/:id`) even when a `*` middleware threw, never the URL
- `error.name` is the error's own non-empty `name` unless it is `"Error"`; else its constructor's name (`HTTPException`); else `"Error"`. A thrown non-`Error` logs `{ name: "NonError", message }`, `message` its text (`String(value)`). `stack` only when it is a non-empty string
- Redacted in `name`, `message` and `stack`: each `SECRET_ENV_KEYS` value of 8+ characters, as written and percent-encoded, overlapping matches merged into one `[redacted]`; and a failed Drizzle query's parameters (after `\nparams: `), the SQL kept. `SECRET_ENV_KEYS` equals the keys of `apps/data-service/.example.vars`, the `DATABASE_*` three among them: a new secret goes in both, or `error-handler.test.ts` fails
- Logging never throws, whatever was thrown
- Better Auth: `createBetterAuth` keeps `logger: { log: logAuthEvent }` (one `auth_log` line per event, every other argument dropped) and `onAPIError: { throw: true }` (an error its router doesn't answer reaches `onErrorHandler`: the 500 above, one record with `route: "/api/auth/*"`). An `APIError` keeps Better Auth's own status and `{ message, code }`. Details: `.claude/rules/data-ops/better-auth.md`

## Lint

**(2026-12-17)** `no-raw-throw` (app source, tests exempt) reports `throw new Error(…)` and `throw Error(…)` with any arguments, and the same for the built-in subclasses (`TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError`). `no-error-subclass` (app source except the errors module, `packages/data-ops/src/errors.ts`; tests exempt) reports a class that extends `Error`, a built-in subclass, or one of the template's own error classes (`AppError`, `InvariantError`, `ApiError`, `HTTPException`). `no-then-chains` (everywhere). `no-middleware-json-response` (`apps/data-service/src/hono/middleware/` except `error-handler.ts`) reports any response a middleware writes through its context (`c.json`, `c.text`, `c.body`, `c.html`, `c.newResponse`); a `Response` built as an `HTTPException`'s `res` stays allowed (`rate-limiter.ts`'s `throttledResponse`). Biome's `noConsole` is an error in app source; only the log pipelines named above carry a `biome-ignore`. Each plugin calls `register_diagnostic`, and a test proves it reports on a probe of every form it covers and stays silent on the allowed forms.

The plugins match syntax, not types: a class whose base is reached another way (`extends Errors.Base`, an alias of `Error`), a context not named `c`, or a `new Response(…)` returned from middleware passes them. Review still owns those.

## Tests

`apps/data-service/src/hono/middleware/error-handler.test.ts` and `error-handler-http-exception.test.ts` (bodies, logging, headers, an `AppError`'s status bound), `apps/data-service/src/hono/app-not-found.test.ts`, `apps/data-service/src/hono/app-non-error.test.ts` (a thrown non-`Error`), `apps/data-service/src/hono/app-auth-logs.test.ts`, `apps/data-service/src/hono/middleware/rate-limiter.test.ts` (the 429), `packages/data-ops/src/errors-log-unhandled.test.ts`, `errors-redaction.test.ts` and `errors-query-params.test.ts` (the record), `packages/data-ops/src/auth/setup-logger.test.ts`, `packages/data-ops/src/health/queries.test.ts` (the readiness line's redaction), `scripts/biome-plugins.test.ts` (the lint plugins and `noConsole`, a probe per form).
