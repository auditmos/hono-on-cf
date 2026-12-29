---
paths:
  - "apps/*/cloudflare.config.ts"
  - "apps/*/vite.config.mts"
  - "apps/*/.dev.vars*"
  - ".github/workflows/**"
  - "scripts/deploy-target.ts"
  - "scripts/init-project.ts"
  - "scripts/worker-config.ts"
---

# Cloudflare Deployment Rules

## One Config File, One CLI

- `cloudflare.config.ts` is the only Worker configuration, and `cf` the only CLI that reads it. Never add a Wrangler config (`wrangler.jsonc`, `wrangler.toml`): `cf` ignores it, so an edit there does nothing. `scripts/worker-config.test.ts` fails when one exists
- An environment is a `--mode`: `dev`, `staging`, `production`. Each case in the file is complete; spread `shared` for what they have in common
- `production` is also the mode of a build that names none, so `vite.config.mts` refuses it unless `--mode production` is on the command line. Never loosen that guard: it is all that stops a bare `cf deploy` from shipping to production
- A script that needs a setting evaluates the file with `loadWorker` from `scripts/worker-config.ts`, never with a regular expression

## Secrets

- Declare every secret in `secrets` in the config, and add its name to the three `.dev.vars*.example` files and `SECRET_ENV_KEYS`; tests check both. Never put one in `bindings.text()`: that is committed, and readable in the dashboard
- `.dev.vars.<mode>` replaces `.dev.vars`; the two are never merged, so keep each file complete. The `db:*` scripts read the same files; never add a second one for them
- `apps/data-service/.env` holds only the optional `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for `cf`, which reads the `.env` of the folder it runs in. One in the repository root does nothing
- The staging and production examples hold no value: a placeholder there would be deployed
- Three guards name a problem, never a value: `vite.config.mts` warns about an empty secret and an undeclared key in dev and in a build, `src/index.ts` keeps a deployed Worker from starting on an empty secret (Better Auth would sign with its published default), and `scripts/secret-files.test.ts` checks what git and agents may read
- First deploy: `cf deploy --mode <env> --secrets-file .dev.vars.<env>`. It fails when a declared secret is missing from the file, but uploads an empty one as an empty string. It also uploads undeclared keys, expands `$NAME` inside values (write `\$`) and lets shell variables override the file
- After that: `cf workers secrets update <NAME> --worker <worker> --type secret_text`, the value typed at the prompt or on standard input, never as `--text`. It is live at once, outside the canary
- A new secret goes to every deployed Worker before the code that declares it is merged, or the pipeline's upload fails

## Hostname Separation

- Each Worker MUST have its own subdomain. Never put two Workers on the same hostname via a `fetch` trigger + `domains`
- API: `api-staging.example.com` (staging) / `api.example.com` (production), each in its environment's `domains`

## Custom Domains vs Routes

- Prefer `domains` over a `fetch` trigger — custom domains auto-create DNS records and SSL certs; routes require manual DNS setup
- A `fetch` trigger's route needs a pre-existing proxied DNS record, or requests fail with `ERR_NAME_NOT_RESOLVED`

```ts
// Good: auto-creates DNS + SSL
domains: ["api.example.com"],

// Fragile: requires manual DNS record
triggers: [triggers.fetch({ pattern: "api.example.com/*", zone: "example.com" })],
```

## HTTP→HTTPS Enforcement

- NEVER use Cloudflare "Redirect from HTTP to HTTPS" redirect rule template — it intercepts requests before Workers and causes 301 self-redirect loops on Worker custom domains
- USE "Always Use HTTPS" toggle in SSL/TLS → Edge Certificates instead — operates at TLS layer, doesn't conflict with Workers

## SSL/TLS Mode

- Zone SSL/TLS encryption mode MUST be **Full** or **Full (strict)**, never Flexible
- Flexible + any HTTPS redirect = infinite redirect loop

## Deploys Go Through CI

Never add a `deploy` script to a package. `cf deploy` replaces the running Worker in place, which skips the versioned upload, the canary and the readiness gate.

The pipeline in `.github/workflows/deploy.yml` is the only supported path:

```
cf build --mode <env>
cf workers versions create --prebuilt      # uploads, no traffic
cf workers deployments create              # new 10%, previous 90%
gate on /health/ready
cf workers deployments create              # new 100%, or previous 100% when the gate fails
```

- Only `workflow_dispatch` starts `deploy.yml`, and its `environment` input names the target. Never give it a `push` trigger: a deploy would no longer wait for the checks, and a tag pushed with `GITHUB_TOKEN`, as semantic-release's is, starts no workflow at all
- `.github/workflows/release.yml` sends the dispatches after its `Release` step: staging from `main` on every run, production from the new tag only when the run cut a release, and neither in the template's own repository. That is why it holds `actions: write`
- The concurrency group is the environment, not the ref: one rollout per environment at a time, never cancelled midway
- The Worker's name and readiness URL come from `scripts/deploy-target.ts`, which reads `cloudflare.config.ts`, so they are unit-tested and never restated in workflow YAML
- Gate on the readiness probe, never liveness — liveness answers 200 from a Worker whose database is unreachable
- Pin gate requests to the version under test with `Cloudflare-Workers-Version-Overrides`; at a 10% split an unpinned probe usually reaches the old version
- A traffic split must add up to 100, so the canary names the previous version too. With no previous version the job stops before it uploads anything
- The one exception is an environment that was never deployed: run `cf deploy` for it once by hand, with `--secrets-file`. Nothing refuses a second run, which would replace the live version without a canary
- A version carries code, bindings and compatibility settings. It does not carry `domains`, `triggers` or `observability`, which only that first deploy applies. After changing `domains` or `triggers` run `cf workers triggers deploy --mode <env>`; `cf` has no command for `observability` alone, so change it in the dashboard as well
- Any capability needing credentials degrades to a skip with a notice, never a failure

## Debugging "Too Many Redirects"

1. `curl -sI https://domain/path` — check if response is 301 to same URL
2. If `server: cloudflare` with no app headers → request never reached Worker
3. Check: Redirect Rules > Page Rules > SSL mode > Worker binding
4. Disable redirect rules first — most common culprit with Workers
