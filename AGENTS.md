# hono-on-cf

Monorepo: Hono API on Cloudflare Workers.

## This repository is a template

auditmos/hono-on-cf is a GitHub template that new projects start from. It is not an application. While `origin` points to it:

- **Never deploy it, and never recommend, offer or plan a deployment**, to staging or production, not even as a next step or as an untested item. The deploy scripts and environments are for the projects made from it.
- Keep the placeholder names, domains and resource IDs. Never ask for real ones, or for secrets.
- Never run `init-project` in this checkout, because it renames the template. Test it in a temporary copy.
- Judge a change by what every new project will inherit, and verify it with the local checks and CI.

In a project made from the template, `origin` is another repository: ignore this section, or delete it.

## Packages

| Package | Purpose |
|---------|---------|
| `packages/data-ops` | Shared DB layer (Drizzle, Zod, Better Auth) |
| `apps/data-service` | REST API (Hono on CF Workers) |

Each has its own `AGENTS.md` with package-specific patterns. Every coding agent reads these files; never add a `CLAUDE.md`, because Claude Code then reads that instead.

## Architecture

`apps/data-service` depends on `packages/data-ops` for DB queries, Zod schemas, and auth — never the reverse. `data-ops` has no compile step: its package exports point straight at TypeScript source, so a schema or query change is visible to `data-service` immediately, in both type-checks and tests.

## Commands

```bash
pnpm run setup                    # install dependencies
pnpm run dev:data-service         # API dev (port 8788)
pnpm dev:portless                 # API dev at https://<name>.localhost (opt-in)
pnpm run init-project             # bootstrap: name, custom domain, env files
pnpm run db:seed:dev / db:seed:staging / db:seed:production
pnpm run lint                     # check all (formatting + linting)
pnpm run lint:fix                 # auto-fix all
pnpm run test                     # run all tests
pnpm run test:watch               # watch mode
pnpm run test:coverage            # with coverage report
```

`pnpm dev:portless` serves the dev server through portless, under the name in `portless.json`. Its first run asks for `sudo` (port 443) and adds a local certificate authority to the system trust store, so leave that run to a person. `PORTLESS=0` bypasses the proxy; `pnpm exec portless clean` undoes the setup. CI, builds and deploys never use it.

## Verification

Lint auto-runs via PostToolUse hook on Edit/Write (biome check --write).

After completing changes, run manually:
1. `pnpm run types` — type-check all packages
2. `pnpm run test` — run all tests
3. `pnpm run check:docs` — fail if any doc names a directory, file, endpoint, script, scoped package or link that does not exist
4. `pnpm run knip` — fail on unused files, exports and dependencies; also runs before every push

All four run on every pull request, along with `pnpm run lint:ci` and a peer-dependency check, so documentation drift blocks a merge the same way a failing test does. The Worker's types are gitignored, in `apps/data-service/.cloudflare/types`: `pnpm install` generates them, and `pnpm run types` regenerates them before it checks them.

- Max 500 lines per source file — split if exceeding
- Biome config: `biome.json` (root), plugins: `.biome-plugins/*.grit`
- Node is pinned in `.node-version`, an exact release that every workflow reads. Bump it on purpose, in a commit of its own

## Commits and releases

A pull request runs `.github/workflows/ci.yml`: the peer-dependency check, lint, types, tests, the documentation check and knip, plus, in the template's own repository, lint and tests on a freshly initialised project. The two bots that open pull requests start the same workflow on their branch.

Commits follow Conventional Commits. A push to `main` runs `.github/workflows/release.yml`: the same checks, then semantic-release (`.releaserc.json`), which cuts a release for a `feat:`, `fix:`, `perf:`, `revert:` or `refactor:` commit and none for `docs:`, `chore:`, `build:` or `test:`, then the deploys below. Never push a version tag by hand: semantic-release creates it. The git hooks run `lint:ci` before a commit and `types` and `knip` before a push.

## Deployment

Deploys run in CI (`.github/workflows/deploy.yml`), never from a local command — there is no `deploy` script in any package, deliberately.

- Only a dispatch starts `deploy.yml`, and it names the environment; no push or tag does. `release.yml` sends one once the checks and the release succeeded: staging from `main` on every run, production from the new tag when that run cut a release. In the template's own repository it sends none. A manual run picks either.
- One deploy runs per environment at a time. Production waits for the reviewer its GitHub environment requires.
- The Worker's name and its readiness URL come from `scripts/deploy-target.ts`, which reads them from `cloudflare.config.ts`, not from workflow YAML, so they are unit-tested.
- Every deploy uploads a version, canaries 10% of traffic, gates on `GET /health/ready` pinned to that version, then promotes to 100%. A failed gate halts and rolls back.
- Absent `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` the job skips with a notice and stays green.
- An environment binding no custom domain cannot be probed, so the pipeline refuses it rather than deploying blind.
- An environment that was never deployed has no version to share traffic with or roll back to: deploy it once by hand, with its secrets (see Enabling deploys in `README.md`).
- Workers are configured in `cloudflare.config.ts` and run with the `cf` CLI. There is no Wrangler config, and a test fails if one appears.

## Rules

Cross-cutting rules in `.claude/rules/` (always loaded unless a path scope is noted):
- [General TypeScript & Cloudflare](.claude/rules/general.md) — what lint enforces, types, errors, naming, bug-fix workflow
- [Error Handling](.claude/rules/error-handling.md) — the error contract across both packages: classes, the one renderer, what is logged and redacted
- [Deep Modules](.claude/rules/deep-modules.md) — module boundaries, where new files belong
- [Atomic Imports](.claude/rules/atomic-imports.md) — add a symbol in the same edit as its first use, to survive the lint auto-fix
- [Cloudflare Deployment](.claude/rules/cloudflare-deployment.md) — hostname separation, custom domains, SSL/TLS, CI deploys; loads with `cloudflare.config.ts`, workflows and deploy scripts

Package-specific rules live under `.claude/rules/data-ops/` and `.claude/rules/data-service/` — see [llms.txt](./llms.txt) for the full index.

## Docs Server

`.mcp.json` wires the official Cloudflare documentation MCP server (`docs.mcp.cloudflare.com`) so agents can consult current platform docs instead of relying on training data.

## Design Docs

- `/docs` is the single source of truth for business requirements
- Apply review notes/status updates directly in the corresponding design doc
- Never create separate md files for reviews/audits/analyses unless explicitly asked
- Flag implementation deviations inline in the doc

## Don't

- Edit `apps/data-service/.cloudflare/` (generated types and build output) by hand — change `cloudflare.config.ts`, then `pnpm --filter data-service cf-typegen`
- Edit `packages/data-ops/src/drizzle/auth-schema.ts` by hand — regenerate with `pnpm --filter data-ops better-auth:generate`
- Reference or scaffold webhooks, queues, Durable Objects, or Workflows — none are wired in this template; document them only once actually built
