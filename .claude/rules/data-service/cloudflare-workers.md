---
paths:
  - "apps/data-service/**/*.ts"
---

# Cloudflare Workers Rules

Env vars, secrets, testing and deployment are in this package's `AGENTS.md`; this file covers the runtime.

## Worker Entry

- `src/index.ts` default-exports a class extending `WorkerEntrypoint<Env>`
- Initialize resources (CORS config check, DB, auth) once in its constructor, never per request in `fetch()`
- RPC methods on the class bypass Hono, so they get no middleware

## Request Handling

- Module-level state lives as long as the isolate, not the request: keep it to the DB and auth singletons, and never store per-request data there
- Use `ctx.waitUntil()` for work that may finish after the response
- CPU time: Workers Paid defaults to 30 s per request, raisable to 5 min with `limits.cpuMs`

## Tests and Deploys

- Don't hand-roll a stub for a binding the runtime provides — use the real one via `import { env } from "cloudflare:workers"`. A stub returns whatever you chose, which proves nothing about the platform
- Deploy with `deploy:staging` or `deploy:production` (see the root `AGENTS.md`), never with a bare `cf deploy`
