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

   Idempotent — re-runnable, never overwrites filled-in files. Leave the domain blank to decide later, but bind one before the [first deploy](#first-deploy). The script's "Next steps" output lists every field that still needs a value.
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
| `.dev.vars.staging` | staging's [first deploy](#first-deploy), `db:*:staging` |
| `.dev.vars.production` | production's [first deploy](#first-deploy), `db:*:production` |

Each file lists every secret, because they are never merged. The dev server and every build name the secrets left empty and the keys `cloudflare.config.ts` does not declare. A deployed Worker refuses to start while a secret is empty.

`apps/data-service/.env` is separate and optional: it holds credentials for the `cf` CLI, never the Worker's secrets. See [First deploy](#first-deploy).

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
pnpm run test:packages     # one half of CI: the two packages
pnpm run test:tooling      # the other half: everything else
```

Uses [Vitest](https://vitest.dev) with workspace projects. Each package can also run tests independently via `pnpm --filter <package> test`.

## Deployment

You deploy from your machine, from the repository root:

```bash
pnpm run deploy:staging:data-service
pnpm run deploy:production:data-service
```

Each script builds the Worker for its environment and runs Cloudflare's `cf deploy`, which moves all traffic to the new version at once. Nothing checks that version or goes back to the previous one for you, so deploy to staging first and check [each deploy](#later-deploys) yourself. No push, merge or release deploys anything.

Options go straight after the script's name, without a `--`. This one builds and checks everything but uploads nothing:

```bash
pnpm run deploy:staging:data-service --dry-run
```

The scripts refuse a `--` anywhere among the options and deploy nothing: `cf` ignores whatever follows one, so `-- --dry-run` would deploy for real.

### First deploy

1. Bind a custom domain in `apps/data-service/cloudflare.config.ts`: `pnpm run init-project` prompts for one. The deploy creates its DNS record and certificate. Set `ALLOWED_ORIGINS` there too if `init-project` did not: until then it holds a placeholder, and browsers on your own domain are refused.
2. Fill in `.dev.vars.staging` and `.dev.vars.production` in `apps/data-service/` ([Secrets files](#secrets-files)).
3. Create the tables, and commit the generated migrations:

   ```bash
   pnpm run db:generate:staging && pnpm run db:migrate:staging
   pnpm run db:generate:production && pnpm run db:migrate:production
   ```

4. Sign in to Cloudflare:

   ```bash
   pnpm --filter data-service exec cf auth login
   ```

   Instead of signing in, you can set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `apps/data-service/.env`. A token there takes precedence over the login. `cf` does not read a `.env` in the repository root.
5. Deploy with the environment's secrets file. Its path is relative to `apps/data-service/`:

   ```bash
   pnpm run deploy:staging:data-service --secrets-file .dev.vars.staging
   pnpm run deploy:production:data-service --secrets-file .dev.vars.production
   ```

   If the build warned about a secret left empty, the deploy uploaded it anyway, and that Worker answers every request with an error: fill it in and deploy again.
6. Check that `GET /health/ready` answers `"database":"connected"`. A new custom domain can take a few minutes to get its certificate, so an HTTPS error right after the first deploy usually clears by itself.

### Later deploys

The Worker keeps its secrets, so leave out `--secrets-file`. For staging:

```bash
pnpm run db:generate:staging && pnpm run db:migrate:staging   # only when the schema changed
pnpm run deploy:staging:data-service
```

Then production, once staging works:

```bash
pnpm run db:generate:production && pnpm run db:migrate:production   # only when the schema changed
pnpm run deploy:production:data-service
```

After each deploy, check that `GET /health/ready` answers `"database":"connected"`. It opens a real database connection, unlike `/health/live`. If it does not, check out the last commit that worked and deploy that.

### Releases

Commits follow [Conventional Commits](https://www.conventionalcommits.org), and semantic-release ([.releaserc.json](./.releaserc.json)) reads them on every merge to `main` to decide whether it is a release: a `feat:`, `fix:`, `perf:`, `revert:` or `refactor:` commit cuts one, a `docs:`, `chore:`, `build:` or `test:` commit does not. It tags the release itself, so nobody pushes a version tag by hand. A release is a tag and a changelog entry; it deploys nothing.

### Changing a secret

Run this in `apps/data-service`. It asks for the value, and the change is live at once:

```bash
pnpm exec cf workers secrets update DATABASE_PASSWORD --worker <project>-ds-staging --type secret_text
```

Change a `DATABASE_*` value in `.dev.vars.<env>` too, because the `db:*` scripts read it there.

Give a new secret to every deployed Worker before you deploy the code that declares it: the deploy fails while one is missing.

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
