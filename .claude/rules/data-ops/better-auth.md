---
paths:
  - "packages/data-ops/src/auth/**/*.ts"
  - "packages/data-ops/config/auth.ts"
---

# Better Auth Rules

Session policy and the required `bearer()` plugin are in this package's `AGENTS.md`.

## Where Configuration Lives

- All options (plugins, session, user fields, model names) go in `createBetterAuth()` in `src/auth/setup.ts`
- The Worker gets its instance through `setAuth()` / `getAuth()` in `src/auth/server.ts`
- `config/auth.ts` builds an instance only for `better-auth:generate`; it needs the `DATABASE_*` env vars
- Which origins are trusted besides `baseURL`'s is one predicate, `trustsOrigin`, passed to `setAuth()`. `createBetterAuth()` applies it to the `Origin` or `Referer` header (`trustedOrigins`) and to every URL Better Auth may redirect to (`context.isTrustedOrigin`, through a small plugin): `trustedOrigins` alone covers only origins known before the request is read. Test: `apps/data-service/src/index-origins.test.ts`

## Logging and Errors

No log line may carry a failed query's parameters (an email, a session token). `createBetterAuth` keeps two options for that (`docs/decisions/error-handling.md`):

- `logger: { log: logAuthEvent }` from `src/errors.ts`: each event Better Auth publishes (default level `warn`) is one line `{ message: "auth_log", level, text, errorName?, errorCode? }` on `console.error` / `console.warn` / `console.log` by level. `text` is the message's first line cut before `Failed query:`, `errorName` the first `Error` argument named as `logUnhandledError` names it, `errorCode` its `cause.code` when a string; every other argument is dropped, and it never throws. Tests: `src/auth/setup-logger.test.ts`
- `onAPIError: { throw: true }`: without it better-call prints an error that is not an `APIError` whole (`# SERVER_ERROR:`). With it `handler()` still answers an `APIError` and throws anything else, for data-service's `onErrorHandler` to log once through `logUnhandledError`

## Changing the Schema

- Never edit `src/drizzle/auth-schema.ts`. Change `setup.ts`, then run `pnpm better-auth:generate`, then `db:generate:{env}` + `db:migrate:{env}`
- Tables are prefixed `auth_` via `modelName` (`auth_user`, `auth_session`, …) — keep that for new models
- Custom user fields go in `user.additionalFields`; mark server-assigned ones `input: false`, as `approved` is:

```ts
approved: { type: "boolean", required: true, defaultValue: false, input: false }
```

## Session Limits

- `session.expiresIn` (seconds) must be positive — there is no "never expires" option — and is capped at 400 days by the cookie serializer
- `session.updateAge` is the rolling threshold: once that long has passed since the session was created or last extended, the next `getSession` resets expiry to now + `expiresIn`
