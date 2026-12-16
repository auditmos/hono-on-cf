# Error handling: the cross-template contract

2026-12-16

## Decision

hono-on-cf follows the error contract shared by the four Cloudflare templates (tstack-on-cf, saas-on-cf, hono-on-cf, astro-on-cf), defined in [#66](https://github.com/auditmos/hono-on-cf/issues/66), so a client written against one template's errors works against the others.

### The contract

1. **One error body.** Every error an API route answers is JSON `{ error, code, field?, requestId }`: `error` is safe to show a user, clients branch on `code` and never on `error`, `field` is the dot path of the input at fault, and `requestId` equals the `X-Request-Id` header and the log record's id. Other fields appear only when an `HTTPException` was built from a prepared JSON response (a 429's `retryAfter`).
2. **Codes.** `VALIDATION` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `RATE_LIMITED` 429, `BAD_REQUEST` any other 4xx, `INTERNAL` 5xx. A template may add domain codes; it never renames a core code. An `HTTPException` gets its code from its status unless its prepared JSON body carries one.
3. **Error classes** in one errors module: `AppError(message, code, status, field?)` for expected failures; `InvariantError(message)` for wiring mistakes, which is not an `AppError` and becomes a logged, generic 500; `Result<T>` and `unwrap`; `isUniqueViolation` (Postgres `23505` from `error.cause.code`); where a frontend calls the API, `ApiError` and `toApiError`.
4. **One renderer.** Services return `Result<T>` for failures their caller should expect. Handlers `unwrap`. Middleware throws (`AppError` or `HTTPException`). Exactly one function writes error bodies.
5. **Validation** answers 400 `VALIDATION` with the first issue's message and its path as `field`.
6. **Unexpected errors** are logged once as `console.error(JSON.stringify({ message: "unhandled_error", requestId, method, route, error: { name, message, stack } }))`, with `route` the matched pattern and secret env values (8+ characters) replaced by `[redacted]`. The answer is 500 `{ error: "Internal server error", code: "INTERNAL", requestId }`; `err.message` never reaches a response. An `HTTPException` with status ≥ 500 is logged the same way; a 4xx is not.
7. **Request id** runs first: a caller's `X-Request-Id` is kept when it is ≤ 255 characters of `[A-Za-z0-9_=-]`, else `cf-ray`, else a random UUID.
8. **Server functions** (TanStack Start) have one boundary that lets an `AppError` through and logs and replaces anything else.
9. **Lint** plugins enforce `no-raw-throw`, `no-then-chains` and `no-middleware-json-response`, and a test proves each reports.
10. **Record**: this file, and `.claude/rules/` agree with it.

### Where this template stands

| Points | State | Where |
|---|---|---|
| 1–4 for every thrown error | built (#69) | `packages/data-ops/src/errors.ts`, `apps/data-service/src/hono/middleware/error-handler.ts` |
| 5 | built (#70): `validate(target, schema)` | `apps/data-service/src/hono/validation.ts` |
| 6 | built (#67) | `apps/data-service/src/hono/middleware/error-handler.ts` |
| 7 | built (#68): Hono's built-in `requestId()` | `apps/data-service/src/hono/app.ts` |
| 3 (`InvariantError` at the wiring sites) | built (#71): `getDb()`, `getAuth()`, `createClient`, the `DATABASE_*` check (`missingDatabaseEnvError()`, shared by `config/auth.ts` and the seed script) and `assertCorsConfig` throw it | `packages/data-ops/src/database/setup.ts`, `packages/data-ops/src/auth/server.ts`, `packages/data-ops/src/client/queries.ts`, `apps/data-service/src/hono/middleware/cors.ts` |
| 8 | not applicable: this template has no server functions | |
| 9 | built; the `no-then-chains` probe added in #69 | `biome.json`, `scripts/biome-plugins.test.ts` |
| 10 | this file | `.claude/rules/data-service/hono.md`, `.claude/rules/general.md` |

## Context

`onErrorHandler` already had the generic 500, the redacted log record and `requestId` (#67). But each handler file mapped a failed `Result` itself with its own `resultToResponse`, and `DELETE /clients/:id` repeated that mapping inline: a second renderer, whose bodies `{ error, code }` lacked `requestId`. `AppError` was an interface, so it could not be thrown and recognised, and an `HTTPException`'s body had no `code`.

## This template's adaptation

- **The errors module is `@repo/data-ops/errors`** (`packages/data-ops/src/errors.ts`), the same place as in saas-on-cf. It holds `ErrorCode` (the eight core codes plus the domain code `NOT_APPROVED`, 403, an account awaiting approval), `AppError`, `InvariantError`, `Result<T>`, `unwrap`, `isUniqueViolation`, and `ErrorResponseSchema` / `ErrorResponse`.
- **data-service** renders every thrown error in `onErrorHandler`: an `AppError` as `{ error, code, field?, requestId }` under its status, never logged; an `HTTPException` with the code its status maps to, unless its prepared JSON body has a `code`, keeping that body's other fields and the prepared response's headers; anything else as the generic 500.
- `requireAuth` throws `AppError("Unauthorized", "UNAUTHORIZED", 401)` and `AppError("Account not approved", "NOT_APPROVED", 403)`. The rate limiter throws `HTTPException(429)`, which the status table makes `RATE_LIMITED`, and keeps `Retry-After`.
- **Validation:** `zValidator` stays, for its `c.req.valid()` typing in an API other machines call. Every handler calls `validate(target, schema)` (`apps/data-service/src/hono/validation.ts`, named as in tstack-on-cf), which passes `zValidator` a hook that throws `AppError(<first issue's message>, "VALIDATION", 400, <its path joined by ".">)`; `field` is omitted when the path is empty (an object-level refine), and each segment is joined with `String(segment)`, so an array index is `0`. A JSON body that doesn't parse never reaches the hook: Hono throws `HTTPException(400, "Malformed JSON in request body")`, which the status table answers as `VALIDATION`, without `field` (#70).
- **No `ApiError` / `toApiError`**: no frontend calls this API.

## Known deviations

Out of scope for the contract work (owner, 2026-12-16):

- **Better Auth's own error responses** on `/api/auth/*` are `{ message, code }`, written by Better Auth, with no `error` field and no `requestId`. saas-on-cf has the same gap; changing it is a decision for all four templates, so they are not wrapped.
- **A route that doesn't exist** answers Hono's plain-text `404 Not Found`, as in tstack-on-cf. There is no `App.notFound`.

Also outside the contract: `GET /health/ready`'s 503 readiness body, and the success body shape (a single resource is sent as-is; lists are `{ data, pagination }`).

## Decisions

- `ErrorResponseSchema` and `ErrorResponse` have one home, `@repo/data-ops/errors`. `@repo/data-ops/client` stops exporting them rather than re-exporting (`.claude/rules/deep-modules.md`: narrow interfaces).
- `ErrorResponseSchema.code` is a `string`, not `ErrorCode`: a prepared `HTTPException` body may carry its own code.
- The status table is internal to `error-handler.ts`: nothing else in this template turns a status into a code.
- An `HTTPException`'s `error` is its message; when that is empty, the prepared JSON body's `error`; else the prepared text body; else the status text ("Bad Request", "Not Found", "Error" for a status without its own text). A prepared body that is a JSON object never becomes `error` as raw text: without a non-empty string `error` it falls to the status text. A prepared `code` wins only when it is a non-empty string.
- `requestId` in a body is always the request's own, never a prepared body's. Of a prepared response's headers, `Content-Type`, `Content-Length` and `X-Request-Id` are not copied: the answer is JSON, and its id is the request's.
- The other prepared headers reach the caller: every `Set-Cookie` adds to those set on the context before the throw, and any other name replaces the context's value (a prepared `Retry-After` wins). They are written on the context with `c.header(name, value, { append: name === "set-cookie" })`, not handed to `c.json` as a `ResponseInit`. In `App`, CORS writes `c.res` before the route runs, and Hono's `c.res` setter then puts the context's headers back over the answer, so a `ResponseInit` would lose to them. The tests run each header case on a bare app and behind `createCorsMiddleware()`.
- A prepared body's `field` is kept only when `ErrorResponseSchema`'s own `field` accepts it (a string, `""` included), so every body `onErrorHandler` writes parses with that schema. Its other extra fields pass through as they are.
- An `AppError` is never logged, whatever its status: it is a failure the code chose to answer with.
- The 409 for a taken email is proven with `@repo/data-ops/client` mocked, not the service, so the test proves the service maps `23505`.
- `zod` is a direct dependency of data-service (#70): `validation.ts` types its schema parameter with it, its tests build schemas with it, and `@hono/zod-validator` peers on it.
- Commits are plain `feat` / `refactor`, with no `BREAKING CHANGE:` footer, as tstack-on-cf shipped the same change (2.1.0).
- One class for every wiring mistake, `InvariantError`, replaces the five per-site classes (#71). The two "not initialized" messages lost the class name that said what was missing, so they name the call to make: `Database not initialized: call initDatabase() first`, `Auth not initialized: call setAuth() first` (owner, 2026-12-16). The other three keep their words. The `DATABASE_*` message keeps one source, `missingDatabaseEnvError()` in `database/setup.ts`. A startup check still throws a typed class, as `no-raw-throw` (point 9) asks; the class is now shared. Review, not a Biome plugin, keeps `extends Error` inside the errors module for now.

## Alternatives considered

- Keep `ErrorResponseSchema` in `@repo/data-ops/client` and re-export it from `errors`: two import paths for one schema, and the error body is not a client-domain type.
- Export the status table from `@repo/data-ops/errors`, as saas-on-cf does for its frontend: this template has no second caller, so it would only widen the module's interface.
- Wrap Better Auth's responses and add an `App.notFound` JSON 404: both are recorded deviations, decided for all four templates at once.

## Trade-offs accepted

- A body without `code` or `requestId` (a gateway's error page, a fixture of the old shape) no longer parses as `ErrorResponse`.
- Callers that read the old 401/403/429 bodies `{ error, requestId }` now also get `code`; callers that read a service failure `{ error, code }` now also get `requestId` (and `field` on a 409). Nothing was removed from a body.
