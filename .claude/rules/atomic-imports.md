# Atomic Symbol Edits

After every Edit/Write, the PostToolUse hook runs `biome check --write --unsafe --no-errors-on-unmatched --skip=correctness/noUnusedImports` on the file. Imports survive, but the unsafe fixes for `noUnusedVariables` and `noUnusedFunctionParameters` rename anything unused at that moment with a `_` prefix — and the next edit that uses the real name points at nothing.

- Add a new function, variable or parameter in the same Edit as its first use
- If that's too large for one Edit: write the usage first, then the definition
- After a multi-edit change, grep the file for `_`-prefixed names you didn't write. `pnpm run types` won't catch one in `scripts/`, which it doesn't type-check
