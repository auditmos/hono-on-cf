---
paths:
  - "packages/data-ops/**/*.ts"
---

# Zod v4 Rules

Schema naming (`Schema` / `RequestSchema` / `ResponseSchema`) is in this package's `AGENTS.md`.

## Where Schemas Live

- In `src/{domain}/schema.ts`, exported through the domain's `index.ts`
- Derive every type with `z.infer<typeof X>` — never write a parallel interface
- Write Zod schemas by hand; don't derive them from Drizzle tables. Zod validates input, Drizzle types the DB rows
- Request validation happens in data-service through `validate(target, schema)` with these schemas (see the `hono.md` rule): a failure answers 400 `{ error, code: "VALIDATION", field?, requestId }` with the first issue's message and its path joined by "." as `field`, never Zod's `error.message` or `z.prettifyError()`, so give each request schema's checks a message a client can show. Elsewhere, at an I/O boundary, use `safeParse()` and return the failure instead of throwing

## Zod 4, not Zod 3

- String formats are top-level: `z.email()`, `z.uuid()`, `z.url()` — not `z.string().email()`
- Custom messages use `error`: `.refine(fn, { error: "…" })`; a string shorthand like `.min(1, "Required")` still works
- `z.flattenError(err)` / `z.treeifyError(err)` instead of `err.flatten()` / `err.format()`
- Query params arrive as strings: use `z.coerce.number()`, with `.int()` for a limit, offset or count, since Postgres refuses a fraction (see `PaginationRequestSchema`)
