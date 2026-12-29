---
paths:
  - "apps/*/cloudflare.config.ts"
  - "apps/*/deploy.ts"
  - "apps/*/package.json"
  - "apps/*/vite.config.mts"
  - "apps/*/.dev.vars*"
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
- First deploy: `cf deploy --mode <env> --secrets-file .dev.vars.<env>`. It fails when a declared secret is missing from the file, but uploads an empty one as an empty string. It also uploads undeclared keys, expands `$NAME` inside values (write `\$`) and lets shell variables override the file. `cf deploy --help` (1.4.0) says "Only declared file keys are uploaded"; for `cf deploy` that is wrong, so don't correct this rule to match it
- After that: `cf workers secrets update <NAME> --worker <worker> --type secret_text`, the value typed at the prompt or on standard input, never as `--text`. It is live at once
- A new secret goes to every deployed Worker before the code that declares it is deployed, or that deploy fails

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

## Deploy Scripts

```jsonc
// apps/data-service; the root has deploy:<env>:data-service for each
"deploy:staging": "node deploy.ts --mode staging",
"deploy:production": "node deploy.ts --mode production"
```

- `apps/data-service/deploy.ts` runs `cf deploy` with the arguments it was given, and refuses any that is exactly `--`, before anything is built: `cf` ignores what follows one, so `-- --dry-run` would deploy for real. Pass options without it: `pnpm run deploy:staging:data-service --dry-run`. Never turn a script back into a bare `cf deploy`
- Every deploy script names its environment with `--mode`; `scripts/worker-config.test.ts` checks both. No build step comes first: `cf deploy` builds, and `data-ops` resolves from source
- `cf deploy` moves all traffic to the new version at once. Nothing probes it or goes back to the previous one (`docs/decisions/deploy-scripts.md`)
- Order: `db:migrate:<env>`, then the deploy, then `GET /health/ready`. Never check `/health/live` instead: it answers 200 from a Worker whose database is unreachable
- No workflow deploys. `release.yml` tags a release and starts nothing

## Debugging "Too Many Redirects"

1. `curl -sI https://domain/path` — check if response is 301 to same URL
2. If `server: cloudflare` with no app headers → request never reached Worker
3. Check: Redirect Rules > Page Rules > SSL mode > Worker binding
4. Disable redirect rules first — most common culprit with Workers
