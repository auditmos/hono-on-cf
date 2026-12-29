# Hono-on-CF — Data Service

REST API package (backend package) — Hono on Cloudflare Workers.

## Architecture

Backend service for long-running tasks and API endpoints also place to utilize Cloudflare primitives.

- **`cloudflare.config.ts`** - The Worker's configuration and its Cloudflare primitives, one complete case per environment. Read by the `cf` CLI.

### Directory Structure

#### [`src/hono/`](./src/hono/)
Hono Framework.

- **`app.ts`** - Main entrypoint

##### [`src/hono/handlers/`](./src/hono/handlers)
Route definitions with validation.

##### [`src/hono/middleware/`](./src/hono/middleware)
Session auth (`requireAuth()`) and rate limiting.

##### [`src/hono/services/`](./src/hono/services)
Business logic layer.

##### Endpoints

**Clients** `/clients`
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/clients` | - | List (paginated) |
| GET | `/clients/:id` | 🔒 | Get |
| POST | `/clients` | 🔒 | Create |
| PUT | `/clients/:id` | 🔒 | Update |
| DELETE | `/clients/:id` | 🔒 | Delete |

🔒 = `Authorization: Bearer <session_token>` (via `requireAuth()` — session-based)

### Environment Variables

Secrets live in one file per environment, `.dev.vars`, `.dev.vars.staging` and `.dev.vars.production`: see [Secrets files](../../README.md#secrets-files).

`.env` is for the `cf` CLI only: an optional `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, used instead of `pnpm --filter data-service exec cf auth login`.

### Types

`Env` is inferred from `cloudflare.config.ts`: a binding declared there is typed straight away, in `WorkerEntrypoint<Env>`, `Hono<{ Bindings: Env }>` and everywhere else.

To add an environment variable:
- **Plain value**: add `bindings.text<string>("…")` to every environment in `cloudflare.config.ts`
- **Secret**: add `bindings.secret()` to `secrets` in `cloudflare.config.ts`, the name to the three `.dev.vars*.example` files and `SECRET_ENV_KEYS` (`packages/data-ops/src/errors.ts`), and the value to each `.dev.vars*` file and [every deployed Worker](../../README.md#changing-a-secret)

`.cloudflare/types` holds the Workers runtime types. It is generated and gitignored: never edit it by hand. `pnpm install` generates it and `pnpm run types` regenerates it before type-checking; to regenerate it alone, for the editor, after changing the compatibility date or flags:

```bash
pnpm run cf-typegen
```

### Secrets on deployed Workers

The [first deploy](../../README.md#first-deploy) uploads them from a file; after that, [change them one at a time](../../README.md#changing-a-secret).
