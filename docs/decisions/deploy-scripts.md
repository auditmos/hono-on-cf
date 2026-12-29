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
- Nothing makes a deploy wait for the checks or for a reviewer. A merge to `main` still runs the checks and cuts the release, but a deploy takes whatever is checked out.
- An environment without a custom domain is no longer refused.
