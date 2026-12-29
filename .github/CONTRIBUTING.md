# Contributing to Hono-on-CF

Thanks for your interest in contributing to Hono-on-CF!
This guide will help you get started.

## Code Style

- Use TypeScript
- Follow existing code patterns

## Feature Implementation Workflow (with Claude Code)

```
┌─────────────────────────────────────────────────────────────┐
│  1. DESIGN                                                  │
│     User: "I need a feature for X"                          │
│     → Claude Code writes a design doc in /docs/NNN-*.md     │
│     → User reviews, iterates if needed                      │
├─────────────────────────────────────────────────────────────┤
│  2. IMPLEMENT                                               │
│     User: "Implement doc NNN"                               │
│     → Claude Code reads doc, implements across codebase     │
│     → Rules auto-apply based on files being edited          │
├─────────────────────────────────────────────────────────────┤
│  3. DEPLOY                                                  │
│     pnpm run deploy:staging:data-service                    │
│     pnpm run deploy:production:data-service                 │
└─────────────────────────────────────────────────────────────┘
```

### Claude Code Primitives

| Primitive | Role |
|-----------|------|
| `.claude/rules/*` | Auto-load per file path, enforce patterns |
| `*/AGENTS.md` | Package-specific context |

### Example

```bash
# 1. Design
"Create a design doc for adding a rate-limit override endpoint"

# 2. Review & iterate
"Add an audit log to the design"

# 3. Implement
"Implement doc 003"

# 4. Deploy — only in a project made from this template, by hand, after the merge
#    (README, Deployment). A `feat:` or `fix:` commit also cuts a release, which
#    deploys nothing. Never push a tag.
```

## Commits and Releases

Commits follow [Conventional Commits](https://www.conventionalcommits.org). On every merge to `main`, semantic-release reads them to decide whether to cut a release, and tags it itself:

| Commit type | Release |
|-------------|---------|
| `feat:` | minor |
| `fix:`, `perf:`, `revert:`, `refactor:` | patch |
| Any type with a `BREAKING CHANGE:` footer (a `!` after the type is not read) | major |
| `docs:`, `chore:`, `ci:`, `style:`, `test:`, `build:` | none |

## Pull Requests

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Make your changes
4. Test your changes locally
5. Commit with a [Conventional Commits](#commits-and-releases) message
6. Push and open a PR. Add a detailed description of your changes and attach a screenshot if you made UI changes.
