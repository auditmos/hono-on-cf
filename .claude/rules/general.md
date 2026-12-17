# Universal TypeScript Rules

Biome and `tsc` already enforce: no explicit `any` (`noExplicitAny`), no `@ts-ignore` (`noTsIgnore`), guarded index access (`noUncheckedIndexedAccess`), no `throw new Error(...)` in `src` (`no-raw-throw` plugin), no `.then()` chains (`no-then-chains` plugin). Fix the cause; never silence them.

## Types

- Prefer `unknown` over `any`, narrowed with type guards
- Prefer discriminated unions over boolean flags: `{ ok: true; data: T } | { ok: false; error: E }`
- `satisfies` for checked object literals, `as const` for readonly literals
- Explicit return types on exported functions
- `for...of` when the index isn't needed

## Errors

- The error classes live in `@repo/data-ops/errors` (`docs/decisions/error-handling.md`): `AppError(message, code, status, field?)` for an expected failure whose message reaches the client, `InvariantError(message)` for a wiring mistake, which becomes a logged, generic 500
- Return `Result<T>` (from `@repo/data-ops/errors`) for errors a caller should handle, and `unwrap` it in the handler; let unexpected ones propagate to be logged, never log them yourself
- A check outside any request (a startup check, a missing env var, an uninitialised singleton) throws `InvariantError` too. No class outside `@repo/data-ops/errors` extends `Error`; review enforces it, as no lint rule does yet
- The body, what is logged and what is redacted: `.claude/rules/error-handling.md`

## Naming

- `PascalCase` types and interfaces (no `I` prefix), `camelCase` functions and variables, `UPPER_SNAKE_CASE` true constants, `kebab-case.ts` files

## Cloudflare

- Configure Workers in `wrangler.jsonc`, never `wrangler.toml`

## Bug Fix Workflow

1. Write a failing test that reproduces the bug — don't touch the implementation yet
2. Show the failing test and propose a fix — wait for approval
3. Implement the fix — the test now passes
4. Run the full suite to confirm no regressions
