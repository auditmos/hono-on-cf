# Hono-on-CF

*AI agent index: [llms.txt](./llms.txt)*

Modular API template on Cloudflare Workers.

## Using this Template

1. Click **Use this template** on GitHub (or `gh repo create --template`).
2. `pnpm install`.
3. `pnpm run init-project` — prompts for a kebab-case project name and a custom domain, then:
   - names the project in root `package.json`, in `apps/data-service/cloudflare.config.ts`, where the name becomes part of each Worker's name and the `service` that `/health/ready` reports, and in `portless.json`, where it becomes the [local URL](#named-local-urls)
   - binds `api-staging.<domain>` and `api.<domain>` as **custom domains** (which create their own DNS records and certificates, unlike route patterns) and points `ALLOWED_ORIGINS` at the same domain
   - creates each environment's secrets file, `apps/data-service/.dev.vars{,.staging,.production}`, and `apps/data-service/.env`, from the `.example` beside it

   Idempotent — re-runnable, never overwrites filled-in files. Leave the domain blank to decide later; deploys stay blocked until one is bound. The script's "Next steps" output lists every field that still needs a value.
4. Provision a Neon database and fill in the `.dev.vars*` files created above, one per environment: `DATABASE_HOST/USERNAME/PASSWORD`, `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and `BETTER_AUTH_URL`. `DATABASE_HOST` is more than the host: it includes the database name and SSL mode, as in `ep-xxx.region.aws.neon.tech/neondb?sslmode=require`.
5. Run `pnpm run setup && pnpm run db:generate:dev && pnpm run db:migrate:dev`.
6. Start dev: `pnpm run dev:data-service` (port 8788), or `pnpm dev:portless` for a [named URL](#named-local-urls).
7. *(Optional, when you're done with the demo)* delete the example `client` domain: `packages/data-ops/src/client/`, `apps/data-service/src/hono/handlers/client-handlers.ts` + matching service/test. Then start modelling your own domain.

See [Setup](#setup) and [Deployment](#deployment) below for the full dev/deploy loop.

## Architecture

Monorepo using [pnpm workspace](https://pnpm.io/workspaces):

- [apps/data-service](./apps/data-service/) - REST API (Hono on Cloudflare Workers)
- [packages/data-ops](./packages/data-ops/) - Shared DB layer (schemas, queries, auth)

Stack: [Hono](https://hono.dev), [Better Auth](https://www.better-auth.com/docs/introduction), [Drizzle ORM](https://orm.drizzle.team/docs/overview), [Cloudflare Workers](https://developers.cloudflare.com/workers/), [Neon Postgres](https://neon.tech).

## Setup

Requires Node 24 or later (`.node-version` pins the release CI runs) and pnpm.

```bash
pnpm run setup
```

Installs all dependencies. `packages/data-ops` has no compile step — it is consumed directly from TypeScript source.

## Development

```bash
pnpm run dev:data-service      # Hono API (port 8788)
pnpm dev:portless              # the same, at https://<name>.localhost
```

### Named local URLs

`pnpm dev:portless` is optional. It starts the same dev server behind [portless](https://portless.sh), at `https://<name>.localhost`, where `<name>` is the project name `init-project` set in `portless.json`. Several projects can then run at once, and a linked git worktree gets a URL of its own, `https://<branch>.<name>.localhost`.

- **The first run asks for `sudo`**, to listen on port 443, and adds a local certificate authority to your system's trust store, which may show a prompt too.
- **Better Auth's base URL** is the URL in use, whatever `BETTER_AUTH_URL` in `.dev.vars` says.
- **A frontend at any `https://*.localhost`** can call the API and sign in: in dev, CORS accepts it and Better Auth trusts it.
- **`PORTLESS=0 pnpm dev:portless`** bypasses the proxy: the API is on port 8788 again.
- **`pnpm exec portless clean`** undoes the setup: it removes portless's state and its certificate authority.

### Database Migrations

From the repo root (proxies to `packages/data-ops`):

```bash
pnpm run db:generate:dev   # Generate migration
pnpm run db:migrate:dev    # Apply to database
pnpm run db:pull:dev       # Pull schema from DB
pnpm run db:seed:dev       # Seed sample data
pnpm run db:studio         # Open Drizzle Studio (dev only)
```

Replace `dev` with `staging` or `production` (except `db:studio`, which is dev-only). Each script connects with that environment's [secrets file](#secrets-files), which it reads with [dotenvx](https://dotenvx.com): install it once on your machine.

Each environment has its own migrations, in `packages/data-ops/src/drizzle/migrations/<env>/`. The template ships only `dev`'s, so generate the others before their first deploy, and commit them.

A deploy never runs migrations, and `GET /health/ready` does not notice a missing table: it only checks that the database answers. Migrate an environment before you deploy code that needs the change.

### Secrets files

One file per environment, in `apps/data-service/`. The Worker and the `db:*` scripts read the same one, git ignores all three, and each has a committed `.example` beside it:

| File | Used by |
|------|---------|
| `.dev.vars` | `pnpm run dev:data-service`, `db:*:dev` |
| `.dev.vars.staging` | staging's [first deploy](#enabling-deploys), `db:*:staging` |
| `.dev.vars.production` | production's [first deploy](#enabling-deploys), `db:*:production` |

Each file lists every secret, because they are never merged. The dev server and every build name the secrets left empty and the keys `cloudflare.config.ts` does not declare. A deployed Worker refuses to start while a secret is empty.

`apps/data-service/.env` is separate and optional: it holds credentials for the `cf` CLI, never the Worker's secrets. See [Enabling deploys](#enabling-deploys).

## Authentication

```bash
# Sign up
curl -X POST http://localhost:8788/api/auth/sign-up/email \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"...","name":"User"}'

# Sign in — returns session token
curl -X POST http://localhost:8788/api/auth/sign-in/email \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"..."}'
# → { "token": "abc123...", "user": { ... }, ... }

# Use token on protected endpoints
curl http://localhost:8788/clients/123 \
  -H "Authorization: Bearer abc123..."
```

New accounts have `approved = false`. An admin must approve before protected endpoints are accessible:

```sql
UPDATE auth_user SET approved = true WHERE email = 'user@example.com';
```

A session expires after 400 days without use; using it renews it, at most once a day. Revoke one by deleting it from `auth_session`.

## Testing

```bash
pnpm run test              # run all tests
pnpm run test:watch        # watch mode
pnpm run test:coverage     # with coverage report
```

Uses [Vitest](https://vitest.dev) with workspace projects. Each package can also run tests independently via `pnpm --filter <package> test`.

## Deployment

Deploys run in CI ([.github/workflows/deploy.yml](./.github/workflows/deploy.yml)), not from a laptop. No push starts that workflow: [.github/workflows/release.yml](./.github/workflows/release.yml) does, once a merge to `main` has passed its checks. In the template's own repository it starts none.

| What starts it | Deploys to |
|---------|-----------|
| Every merge to `main` | staging, from `main` |
| A merge that cuts a release | production, from the release's tag |
| Manual run (**Actions → Deploy → Run workflow**) | whichever you pick, from the branch or tag you pick |

Commits follow [Conventional Commits](https://www.conventionalcommits.org), and semantic-release ([.releaserc.json](./.releaserc.json)) reads them to decide whether a merge is a release: a `feat:`, `fix:`, `perf:`, `revert:` or `refactor:` commit cuts one, a `docs:`, `chore:`, `build:` or `test:` commit does not. It tags the release itself, so nobody pushes a version tag by hand. A merge that cuts no release never reaches production, and one that does waits there for the reviewer the `production` environment requires.

Each deploy uploads a version, sends 10% of traffic to it, then runs a readiness gate: it probes `GET /health/ready` — the endpoint that opens a real database connection, unlike `/health/live` — with the request pinned to the new version. Only a passing gate promotes it to 100%; a failing one halts the rollout and returns all traffic to the previous version.

### Enabling deploys

Until it is configured the deploy job **skips with a notice and the workflow stays green** — a fresh clone is never handed a red build it did not ask for. To turn it on:

1. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
2. Create GitHub environments `staging` and `production`, and give `production` a required reviewer. Without one, every release goes to production the moment it is cut.
3. Bind a custom domain in `apps/data-service/cloudflare.config.ts` — `pnpm run init-project` prompts for one. Without it there is nothing to probe, so the pipeline refuses to deploy rather than promote a version nobody is watching.
4. Deploy each environment once from your machine: the pipeline shares traffic with the version already serving and rolls back to it, so it needs a first one. Fill in `.dev.vars.staging` and `.dev.vars.production`, then create the tables from the repository root:

   ```bash
   pnpm run db:generate:staging && pnpm run db:migrate:staging
   pnpm run db:generate:production && pnpm run db:migrate:production
   ```

   Then deploy from `apps/data-service`:

   ```bash
   pnpm exec cf auth login
   pnpm exec cf deploy --mode staging --secrets-file .dev.vars.staging
   pnpm exec cf deploy --mode production --secrets-file .dev.vars.production
   ```

   Instead of signing in, you can set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `apps/data-service/.env`. A token there takes precedence over the login. `cf` does not read a `.env` in the repository root.

   Stop if the build warns about a secret left empty: the deploy uploads it anyway, and that Worker answers every request with an error. Then check that `GET /health/ready` answers `"database":"connected"`. A new custom domain can take a few minutes to get its certificate, so an HTTPS error right after the first deploy usually clears by itself.

   Never run it for an environment that is already live: `cf deploy` moves all traffic at once, without the canary and the readiness gate.

No code change is needed at any point.

### Changing a secret

Run this in `apps/data-service`. It asks for the value, and the change is live at once:

```bash
pnpm exec cf workers secrets update DATABASE_PASSWORD --worker <project>-ds-staging --type secret_text
```

Change a `DATABASE_*` value in `.dev.vars.<env>` too, because the `db:*` scripts read it there.

Give a new secret to every deployed Worker before you merge the code that declares it: the pipeline's upload fails while one is missing.

## Package Docs

Each package has its own `AGENTS.md` with detailed structure, patterns, and workflows. Every coding agent reads the same files. Claude Code does so from version 2.1.277 on, as long as no `CLAUDE.md` or `CLAUDE.local.md` sits beside or above them.

## Brainstormer

Planning skills ([brainstormer](https://github.com/auditmos/brainstormer)) are opt-in: `.claude/settings.json` shares only hooks and permissions, so a clone enables no plugin on its own. To use them, add the marketplace once and install the skills you want:

```bash
/plugin marketplace add auditmos/brainstormer
/plugin install tdd@brainstormer
```

To update to the latest brainstormer skills:

```bash
/plugin marketplace update brainstormer
```
