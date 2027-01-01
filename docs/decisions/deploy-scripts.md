# Deploy with scripts, not a pipeline

2026-12-29

## Decision

A project made from this template deploys with `deploy:staging` and `deploy:production` in `apps/data-service`, and `deploy:staging:data-service` and `deploy:production:data-service` in the root. Each runs `cf deploy --mode <env>`. No GitHub Actions workflow deploys anything ([#86](https://github.com/auditmos/hono-on-cf/issues/86)).

This reverses the earlier rule "never add a `deploy` script to a package".

## Context

hono-on-cf was the only one of the five Cloudflare templates with a deploy workflow (`deploy.yml`) and without deploy scripts. tstack-on-cf and astro-on-cf have `deploy:staging` and `deploy:production`; saas-on-cf and effect-on-cf have the same per app. The workflow uploaded a version, sent it 10% of the traffic as a canary, put it behind a readiness gate on `GET /health/ready`, and promoted it or rolled back. `scripts/deploy-target.ts` told it the Worker's name and the address to probe, and `release.yml` started it after every merge to `main`.

## Alternatives considered

- Keep the pipeline.
- Keep the pipeline and add the scripts beside it.

## Reasoning

One way to deploy across the templates means that what someone learns in one works in the others, and `release.yml` is again the file they share. The pipeline needed repository secrets, GitHub environments, a reviewer and a first deploy by hand before it did anything. Two ways to deploy side by side would leave a script that skips the pipeline's checks.

## Trade-offs accepted

- `cf deploy` moves all traffic at once. The 10% canary, the readiness gate and the automatic rollback are gone: whoever deploys checks `GET /health/ready` and, if it fails, deploys the last commit that worked.
- Nothing makes a deploy wait for the checks or for a reviewer. A release still needs the checks to have passed, on the merge or on its pull request ([ci-speed.md](./ci-speed.md)), but a deploy takes whatever is checked out.
- An environment without a custom domain is no longer refused.

## The scripts refuse `--`

2026-12-29, [#88](https://github.com/auditmos/hono-on-cf/issues/88)

A deploy script given an argument that is exactly `--`, wherever it stands, exits non-zero before anything is built, and says that nothing was deployed. Each script runs `node deploy.ts --mode <env>` (`apps/data-service/deploy.ts`), which checks the arguments and then runs `cf deploy` with them unchanged.

pnpm passes a `--` on to the script, and `cf` ignores everything after it. With a bare `cf deploy --mode <env>`, `pnpm run deploy:staging:data-service -- --dry-run` therefore deployed for real, and `-- --secrets-file <file>` deployed without the file.

Alternatives considered:

- Pass the options after `--` on to `cf`. Refused instead: the scripts would then guess what was meant, on a command that moves all traffic.
- Only document it. Whoever types the `--` learns of it after the deploy.
- Check in `vite.config.mts`, beside the guard against a build without a mode. It runs only once the build has started, and `cf` does not hand it what follows the `--`.

This is where the scripts differ from the other templates', which call `cf deploy` directly. The names and the options are the same, so what someone learns in one still works in the others. Only a `--` behaves differently: refused here, ignored there.
