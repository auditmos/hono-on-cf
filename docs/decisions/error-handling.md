# Error handling: the cross-template contract

2026-12-16, updated 2026-12-17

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
| 1–2 for a request no route matches | built (2026-12-17): `App.notFound` throws `HTTPException(404)` | `apps/data-service/src/hono/app.ts` |
| 5 | built (#70): `validate(target, schema)` | `apps/data-service/src/hono/validation.ts` |
| 6 | built (#67); the record moved to `logUnhandledError` and its redaction widened (2026-12-17) | `packages/data-ops/src/errors.ts`, `apps/data-service/src/hono/middleware/error-handler.ts` |
| 7 | built (#68): Hono's built-in `requestId()` | `apps/data-service/src/hono/app.ts` |
| 3 (`InvariantError` at the wiring sites) | built (#71): `getDb()`, `getAuth()`, `createClient`, the `DATABASE_*` check (`missingDatabaseEnvError()`, shared by `config/auth.ts` and the seed script) and `assertCorsConfig` throw it | `packages/data-ops/src/database/setup.ts`, `packages/data-ops/src/auth/server.ts`, `packages/data-ops/src/client/queries.ts`, `apps/data-service/src/hono/middleware/cors.ts` |
| 8 | not applicable: this template has no server functions | |
| 9 | built; the `no-then-chains` probe added in #69 | `biome.json`, `scripts/biome-plugins.test.ts` |
| 10 | this file | `.claude/rules/data-service/hono.md`, `.claude/rules/general.md` |

## Context

`onErrorHandler` already had the generic 500, the redacted log record and `requestId` (#67). But each handler file mapped a failed `Result` itself with its own `resultToResponse`, and `DELETE /clients/:id` repeated that mapping inline: a second renderer, whose bodies `{ error, code }` lacked `requestId`. `AppError` was an interface, so it could not be thrown and recognised, and an `HTTPException`'s body had no `code`.

On 2026-12-17 an audit across the four templates found where this one still differed. An unknown route answered Hono's plain-text 404. A `*` middleware that threw logged `route: "/*"`. The log carried a failed query's parameters, and the password in its percent-encoded form, the form `initDatabase` (`packages/data-ops/src/database/setup.ts`) puts it into the connection string in. Two overlapping secrets left the tail of the second in the log. An `HTTPException`'s `error` put its message before a prepared JSON `error`, and its fallback texts differed from the other Hono templates' (`Error`, `Internal Server Error`). A prepared response passed on the headers that describe its old body (`ETag`, `Content-Encoding` and the like), and its `Vary` replaced the context's. A 429's body had no `retryAfter`.

## This template's adaptation

- **The errors module is `@repo/data-ops/errors`** (`packages/data-ops/src/errors.ts`), the same place as in saas-on-cf. It holds `ErrorCode` (the eight core codes plus the domain code `NOT_APPROVED`, 403, an account awaiting approval), `AppError`, `InvariantError`, `Result<T>`, `unwrap`, `isUniqueViolation`, `ErrorResponseSchema` / `ErrorResponse`, and the log record's writer `logUnhandledError` with the secret list it redacts, `SECRET_ENV_KEYS`.
- **data-service** renders every thrown error in `onErrorHandler`: an `AppError` as `{ error, code, field?, requestId }` under its status, never logged; an `HTTPException` with the code its status maps to, unless its prepared JSON body has a `code`, keeping that body's other fields and the prepared response's headers; anything else as the generic 500. A request no route matches is thrown as `HTTPException(404)` from `App.notFound`, so it is rendered the same way.
- `requireAuth` throws `AppError("Unauthorized", "UNAUTHORIZED", 401)` and `AppError("Account not approved", "NOT_APPROVED", 403)`. The rate limiter throws `HTTPException(429, { res })` with a prepared JSON response `{ error: "Too many requests", code: "RATE_LIMITED", retryAfter }` and a `Retry-After` header, both its `windowSeconds`, as saas-on-cf does; `onErrorHandler` adds `requestId`.
- **Validation:** `zValidator` stays, for its `c.req.valid()` typing in an API other machines call. Every handler calls `validate(target, schema)` (`apps/data-service/src/hono/validation.ts`, named as in tstack-on-cf), which passes `zValidator` a hook that throws `AppError(<first issue's message>, "VALIDATION", 400, <its path joined by ".">)`; `field` is omitted when the path is empty (an object-level refine), and each segment is joined with `String(segment)`, so an array index is `0`. A JSON body that doesn't parse never reaches the hook: Hono throws `HTTPException(400, "Malformed JSON in request body")`, which the status table answers as `VALIDATION`, without `field` (#70).
- **No `ApiError` / `toApiError`**: no frontend calls this API.

## Known deviations

Out of scope for the contract work (owner, 2026-12-16):

- **Better Auth's own error responses** on `/api/auth/*` are `{ message, code }`, written by Better Auth, with no `error` field and no `requestId`. saas-on-cf has the same gap; changing it is a decision for all four templates, so they are not wrapped. That includes Better Auth's 404 for a path under `/api/auth/` it doesn't know: `auth.all("/*")` hands it every method and path there, so `App.notFound` never sees one.

Also outside the contract: `GET /health/ready`'s 503 readiness body, and the success body shape (a single resource is sent as-is; lists are `{ data, pagination }`).

## Decisions

- `ErrorResponseSchema` and `ErrorResponse` have one home, `@repo/data-ops/errors`. `@repo/data-ops/client` stops exporting them rather than re-exporting (`.claude/rules/deep-modules.md`: narrow interfaces).
- `ErrorResponseSchema.code` is a `string`, not `ErrorCode`: a prepared `HTTPException` body may carry its own code.
- The status table is internal to `error-handler.ts`: nothing else in this template turns a status into a code.
- An `HTTPException`'s `error`, in the same order as tstack-on-cf and saas-on-cf (2026-12-17): the prepared JSON object's non-empty string `error`; else the exception's non-empty message; else the prepared body's text, when it does not parse as JSON and is not empty (`bearerAuth`'s `Unauthorized`); else the status text: 400 `Bad Request`, 401 `Unauthorized`, 403 `Forbidden`, 404 `Not Found`, 409 `Conflict`, 429 `Too Many Requests`, any other 4xx `Request failed`, any 5xx `Internal server error`. A prepared body that parses as JSON (an object without a usable `error`, an array, a string) never becomes `error` as text. A prepared `code` wins only when it is a non-empty string. Until then the message came first, and the fallbacks were `Error` and `Internal Server Error`.
- `requestId` in a body is always the request's own, never a prepared body's. A prepared response's headers follow tstack-on-cf's rule (owner, 2026-12-17, D3). Never copied: `X-Request-Id`, whose value is the request's, and the headers that describe the old body, not the JSON one sent instead: `Content-Type`, `Content-Length`, `Content-Encoding`, `Content-Language`, `Content-Location`, `Content-Disposition`, `Content-Range`, `Transfer-Encoding`, `ETag`, `Last-Modified`. A context value of one of these, set before the throw, stays. Until then only the first three were left out.
- The other prepared headers reach the caller. Every `Set-Cookie` is appended beside those set on the context before the throw (read with `getSetCookie()`). `Vary` is merged with the context's: the union of both lists, each value once compared case-insensitively, in the spelling and order first seen; an empty result sets nothing. Until then a prepared `Vary` replaced the context's. Any other name replaces the context's value (a prepared `Retry-After` wins). They are written on the context with `c.header`, not handed to `c.json` as a `ResponseInit`. In `App`, CORS writes `c.res` before the route runs, and Hono's `c.res` setter then puts the context's headers back over the answer, so a `ResponseInit` would lose to them. Hono's `cors` also appends its own `Vary: Origin` after the answer is written. The tests run each header case on a bare app and behind `createCorsMiddleware()`.
- A throttled request answers 429 `{ error: "Too many requests", code: "RATE_LIMITED", retryAfter, requestId }`, `retryAfter` a number of seconds, with `Retry-After` carrying the same number (owner, 2026-12-17, D5). The limiter builds both into a prepared response, as saas-on-cf's `throttledResponse` does, so `onErrorHandler` passes `retryAfter` through as one of the body's other fields. saas-on-cf's `X-RateLimit-*` headers are not added. Until then the limiter set `Retry-After` on the context and threw `HTTPException(429, { message })`, and the body had no `retryAfter`.
- A prepared body's `field` is kept only when `ErrorResponseSchema`'s own `field` accepts it (a string, `""` included), so every body `onErrorHandler` writes parses with that schema. Its other extra fields pass through as they are.
- An `AppError` is never logged, whatever its status: it is a failure the code chose to answer with (owner, confirmed for all four templates 2026-12-17).
- A request no route matches answers the contract body (owner, 2026-12-17, reversing the 2026-12-16 deviation): `App.notFound(() => { throw new HTTPException(404); })`, so `onErrorHandler` stays the only writer and the answer is 404 `{ error: "Not Found", code: "NOT_FOUND", requestId }` with the CORS headers, as in tstack-on-cf (#53) and saas-on-cf (#82). A wrong method on a known path gets the same 404, not a 405. It is a 4xx, so it is not logged.
- The log record (point 6) is written by `logUnhandledError({ error, requestId, method, route, env })` in `@repo/data-ops/errors`, the signature saas-on-cf exports, so the two monorepo templates share one shape and `error-handler.ts` stays small. `route` is `routePath(c, -1)`, the last matched route: a `*` middleware that throws logs the endpoint's pattern (`/clients/:id`), not `/*`. `error.name` is the error's own `name`; its class's name when that is empty, not a string, or `"Error"` (Hono's `HTTPException` logs `HTTPException`); else `"Error"`. A thrown value that is not an `Error` logs `{ name: "NonError", message: String(value) }`. Logging never throws: a field that cannot be read logs `[unreadable]`, a value `String()` cannot convert logs `[unprintable]`, and a `stack` that is not a string is left out.
- Redaction (2026-12-17) applies to `name`, `message`, `stack` and a non-`Error`'s text, with saas-on-cf's rule (#81, #88):
  1. **Secrets:** the value of each `SECRET_ENV_KEYS` entry (the keys of `apps/data-service/.example.vars`) of 8 or more characters, counted on the value as written, in two forms: as written, and `encodeURIComponent(value)` where that differs, which is how `initDatabase` puts the username and password into the connection string. A value that cannot be encoded (a lone surrogate) is matched as written only.
  2. **Overlaps:** every occurrence of every form is found on the original text, overlapping occurrences of one value included. Spans that share a character merge into one `[redacted]`; spans that only touch stay separate. Replacing one secret at a time would leave the tail of a second that overlaps it.
  3. **Query parameters:** in each text, everything after the first `\nparams: ` that follows a `Failed query: ` becomes `[redacted]`; the SQL stays. In `stack`, each verbatim occurrence of the message loses only its own parameters and the frames stay; without the message verbatim, everything after `params: ` goes. Parameter spans merge with secret spans in the same pass.
- The 409 for a taken email is proven with `@repo/data-ops/client` mocked, not the service, so the test proves the service maps `23505`.
- `zod` is a direct dependency of data-service (#70): `validation.ts` types its schema parameter with it, its tests build schemas with it, and `@hono/zod-validator` peers on it.
- Commits are plain `feat` / `refactor`, with no `BREAKING CHANGE:` footer, as tstack-on-cf shipped the same change (2.1.0).
- One class for every wiring mistake, `InvariantError`, replaces the five per-site classes (#71). The two "not initialized" messages lost the class name that said what was missing, so they name the call to make: `Database not initialized: call initDatabase() first`, `Auth not initialized: call setAuth() first` (owner, 2026-12-16). The other three keep their words. The `DATABASE_*` message keeps one source, `missingDatabaseEnvError()` in `database/setup.ts`. A startup check still throws a typed class, as `no-raw-throw` (point 9) asks; the class is now shared. Review, not a Biome plugin, keeps `extends Error` inside the errors module for now.

## Alternatives considered

- Keep `ErrorResponseSchema` in `@repo/data-ops/client` and re-export it from `errors`: two import paths for one schema, and the error body is not a client-domain type.
- Export the status table from `@repo/data-ops/errors`, as saas-on-cf does for its frontend: this template has no second caller, so it would only widen the module's interface.
- Wrap Better Auth's responses: a recorded deviation, decided for all four templates at once.
- Keep Hono's plain-text 404 (the 2026-12-16 deviation): a client would get a different body for an unknown route here than from tstack-on-cf and saas-on-cf. Answering it with `c.json` inside `App.notFound` instead of throwing: a second writer of error bodies (point 4).
- Keep the log record in `error-handler.ts`: saas-on-cf has the same function in the same module, and two copies of the redaction would drift.
- Redact with `replaceAll`, longest secret first: once one secret is replaced, an overlapping second no longer matches, and its tail leaks.
- Keep the 429 as `HTTPException(429, { message })` with `Retry-After` on the context, and have `onErrorHandler` add `retryAfter`: a second place that knows a 429's shape. The prepared response keeps it in the limiter, as in saas-on-cf.

## Trade-offs accepted

- A body without `code` or `requestId` (a gateway's error page, a fixture of the old shape) no longer parses as `ErrorResponse`.
- Callers that read the old 401/403/429 bodies `{ error, requestId }` now also get `code`; callers that read a service failure `{ error, code }` now also get `requestId` (and `field` on a 409). Nothing was removed from a body.
- A caller that read an unknown route's plain-text 404 now gets JSON. A caller that showed an `HTTPException`'s `error` may see other words: a prepared JSON `error` over the message, `Request failed` and `Internal server error` for a bare status. Clients branch on `code`, which did not change.
- The log no longer holds a failed query's parameters, which helped to debug one; the SQL, the route and the request id stay.
- A prepared response's `ETag`, `Last-Modified` or `Content-*` header no longer reaches the caller, even where the caller wanted it; it described a body the caller never gets. A 429's body gained `retryAfter`; nothing was removed from it.
