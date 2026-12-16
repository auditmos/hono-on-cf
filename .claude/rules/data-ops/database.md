---
paths:
  - "packages/data-ops/**/*.ts"
---

# Database Rules (Drizzle + Neon)

## Connection

- `initDatabase({ host, username, password })` once, in the data-service Worker constructor; `getDb()` everywhere else. `getDb()` before init throws `InvariantError("Database not initialized: call initDatabase() first")` from `src/errors.ts`
- Driver is `drizzle-orm/neon-http`: one HTTP request per query, no pool to configure
- **`db.transaction()` throws on neon-http.** For several writes that must commit together use `db.batch([...])`
- `DATABASE_HOST` carries host, database name and SSL params (`ep-xxx.region.aws.neon.tech/neondb?sslmode=require`); credentials are separate, URL-encoded by `initDatabase`

## Tables and Queries

- One table per domain in `src/{domain}/table.ts`, built with `pgTable()`; relations go in `src/drizzle/relations.ts`
- Queries live in `src/{domain}/queries.ts`, call `getDb()` themselves and never take a `db` parameter
- The `db` instance only registers the auth tables and their relations, so `db.query.*` works for those alone. Domain tables use the query builder: `select` / `insert` / `update` / `delete` with `eq()`, `and()`, `count()`
- `.returning()` on every insert/update/delete instead of a second read; `Promise.all()` for independent queries; `.onConflictDoNothing()` for idempotent inserts (seeds)

## Migrations

- One config per environment: `drizzle-{dev,staging,production}.config.ts`, writing to `src/drizzle/migrations/{env}`
- Each config's `schema` array lists every source file explicitly. **A new domain's `table.ts` must be added to all three**, or `db:generate:*` won't see it
- Run `db:generate:{env}` then `db:migrate:{env}`; dev and staging before production
- Never edit a generated migration or `src/drizzle/auth-schema.ts` (regenerate it with `better-auth:generate`)
