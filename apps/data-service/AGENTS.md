# data-service

Cloudflare Worker API exposing data-ops queries via Hono REST endpoints.

## Stack

- Hono (Cloudflare Workers adapter)
- WorkerEntrypoint class pattern
- Consumes `@repo/data-ops` for DB queries and Zod schemas

## Structure

```
src/
├── index.ts              # Worker entrypoint, initializes DB
└── hono/
    ├── app.ts            # Hono app, middleware chain, routes
    ├── handlers/         # Route handlers (thin, delegate to services)
    ├── services/         # Business logic, calls data-ops queries
    └── middleware/       # cors, auth, rate-limiter, error-handler; the request id is
                          # Hono's built-in requestId (hono/request-id), wired in app.ts
```

## Patterns

See the `hono.md` rule for the handler/service split, `Result`/`AppError` and every error response shape, and the `error-handling.md` rule for what is logged and redacted.

**Middleware order** (in app.ts):
1. `requestId()` - Hono's built-in from `hono/request-id`: keeps the caller's `X-Request-Id` when it is ≤ 255 characters of `[A-Za-z0-9_=-]`, else `cf-ray`, else a UUID
2. `cors` - CORS headers
3. `catchNonError` - from `middleware/error-handler.ts`: Hono passes only an `Error` to `onError`, so this hands a thrown string or object to `onErrorHandler` (the generic 500, a `NonError` record). It sits after the middlewares that only add headers, so its 500 carries them; anything else goes after it
4. `onError` - global error handler
5. `notFound` - throws `HTTPException(404)`, so a request no route matches (a wrong method on a known path too) answers 404 `{ error: "Not Found", code: "NOT_FOUND", requestId }`; `/api/auth/*` never reaches it
6. `rateLimiter("RATE_LIMIT_AUTH", { windowSeconds: 60 })` on `/api/auth/*`: a throttled request answers 429 `{ error: "Too many requests", code: "RATE_LIMITED", retryAfter, requestId }` with `Retry-After`, both the limiter's `windowSeconds`
7. Route-specific, in this order: `rateLimiter`, `requireAuth()`, `validate` (`src/hono/validation.ts`: `zValidator` with a hook that throws, so a schema failure answers 400 `{ error, code: "VALIDATION", field?, requestId }` with the first issue)

## Endpoints

- `GET /health/live` - liveness (instant 200)
- `GET /health/ready` - readiness (checks DB)
- `GET /clients` - public list
- `GET|POST|PUT|DELETE /clients/*` - CRUD (GET /:id + mutations require auth)
- `POST /api/auth/*` - Better Auth routes (sign-up, sign-in, sign-out, get-session). Better Auth answers its own errors (`{ message, code }`); anything else it throws (a failed query) is the contract's 500 from `onErrorHandler`, logged once as `unhandled_error`

<important if="you are adding or modifying routes, handlers, or middleware">

## Auth Patterns

`requireAuth()` from `middleware/require-auth.ts` — checks session validity + `approved` flag:
- `401` — no valid session
- `403` — valid session but `approved === false`
- On success, `c.get("session")` → `{ session, user }` typed

```ts
// Public — no auth middleware
clients.get("/", validate("query", PaginationRequestSchema), handler)

// Protected — requireAuth() before validate, so a request without a session gets 401, not 400
clients.post("/", requireAuth(), validate("json", ClientCreateRequestSchema), handler)
```

**Service Bindings:** RPC methods on `WorkerEntrypoint` bypass HTTP entirely — no `requireAuth()` needed on them. Only `fetch()` goes through Hono middleware.

**Auth routes** (`/api/auth/*`) already have `rateLimiter("RATE_LIMIT_AUTH", { windowSeconds: 60 })` applied in `app.ts` — don't add again. The middleware names a binding; the actual limit lives in `cloudflare.config.ts` as a `bindings.rateLimit()`, per environment.

</important>

## Dev

```bash
pnpm run dev                # local dev server (port 8788, or PORT when set)
```

The port is `server.port` in `vite.config.mts`; a taken one fails the start. Never pass `--port` in the script: it would win over the `PORT` that portless (`pnpm dev:portless` in the root) hands over.

## Deploy

```bash
pnpm run deploy:staging     # node deploy.ts --mode staging
pnpm run deploy:production  # node deploy.ts --mode production
```

`deploy.ts` runs `cf deploy` with the options given, and refuses a `--`: `cf` ignores what follows one, so `-- --dry-run` would deploy for real. Write `pnpm run deploy:staging --dry-run`.

Only in a project made from this template: see the root `AGENTS.md`, which also has the order of a deploy. Both build first and replace the running Worker at once.

## Testing

```bash
pnpm run test               # vitest run, inside workerd
```

This suite runs in the Workers runtime (`vitest.config.mts` wires `cloudflareTest()` from `@cloudflare/vitest-plugin`), not Node. Bindings are the real ones from the `dev` configuration in `cloudflare.config.ts` (Vitest evaluates it as mode `test`) — `import { env } from "cloudflare:workers"` and use them directly rather than stubbing. Rate-limit assertions therefore track whatever `bindings.rateLimit()` says there, so changing a limit there changes what the tests enforce.

The local limiter counts from zero again at every full minute, so a test that sends exactly `limit + 1` requests fails when it crosses one. Reach a 429 with `burstUntilThrottled` (`src/hono/rate-limit-burst.ts`).

Everything runs locally: no credentials, no network, no container runtime. `.dev.vars` is loaded when present but nothing in the suite depends on it.

## Env vars

Split by sensitivity, not by convenience.

**Versioned config** — `bindings.text()` in `cloudflare.config.ts`, per environment, so a change is reviewable in the pull request that makes it:
- `CLOUDFLARE_ENV` - dev | staging | production
- `SERVICE_NAME` - the project's name, reported by `/health/ready`; every environment takes it from `projectName`, which `init-project` sets
- `ALLOWED_ORIGINS` - comma-separated origins (staging/production). Dev leaves it empty: `middleware/cors.ts` accepts three fixed localhost origins and any `https://*.localhost`, and only the latter are also trusted by Better Auth, as a request's origin and as a URL to redirect to (`isPortlessOrigin` decides for both)

**Secrets** — `.dev.vars` locally, `.dev.vars.staging` and `.dev.vars.production` for a first deploy, and on each deployed Worker, never committed. The `db:*` scripts read the same files:
- `DATABASE_HOST`, `DATABASE_USERNAME`, `DATABASE_PASSWORD`
- `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` - Better Auth config. Under `pnpm dev:portless` the `dev` config declares `BETTER_AUTH_URL` as text instead, with the URL from `PORTLESS_URL`

`cloudflare.config.ts` names each of them with `bindings.secret()`, never a value. An upload fails while one is not set on the Worker, so a forgotten secret stops the deploy instead of surfacing as a 500. An empty one uploads, so `src/index.ts` refuses to start on it outside `dev`; locally the dev server only warns.

An environment's first deploy uploads them from `.dev.vars.<env>` with `--secrets-file`; after that, change one with `pnpm exec cf workers secrets update <NAME> --worker <worker> --type secret_text`. Both are in the root `README.md`, under First deploy and Changing a secret. Give a new secret to every deployed Worker before deploying the code that declares it.

The error log redacts the values of `SECRET_ENV_KEYS` (`packages/data-ops/src/errors.ts`), which must equal the keys of every `.dev.vars*.example`: a new secret goes there and in `cloudflare.config.ts`, or `scripts/worker-config.test.ts` or `src/hono/middleware/error-handler.test.ts` fails.

`Env` is inferred from `cloudflare.config.ts`, so a new binding is typed as soon as it is declared. Declare text as `bindings.text<string>(…)`: without the type argument it is typed as the literal value of one environment, while the same code runs in every one.

`compatibilityDate` and `compatibilityFlags` decide which runtime types get generated. `pnpm run cf-typegen` writes them to `.cloudflare/types`, which is gitignored; `pnpm install` runs it, and `pnpm run types` runs it first, so the Worker never compiles against a runtime it no longer targets. The weekly `compat-date` workflow bumps the date (`scripts/compat-date.ts`); a test keeps it within what the installed workerd supports.

## Placement

`staging` and `production` run with `placement: { mode: "smart" }` so the Worker runs near the single-region Postgres rather than near an arbitrary visitor. `dev` is excluded — the local runtime has no placement decision to make.

## Don't

- Put DB queries here - add to `@repo/data-ops/{domain}`
- Edit `.cloudflare/` (generated types and build output): change `cloudflare.config.ts`, then `pnpm run cf-typegen`
