# CI: two halves, and no second run of the same tree

2027-01-01

## Decision

- The checks run in two parallel jobs, `Suite (packages)` and `Suite (tooling)`. In the template, `New project` is split the same way.
- A push to `main` skips them when CI has already passed on exactly the same git tree in a pull request.
- The job `Checks` runs last, always, and is the one result to require before a merge.

## Context

Measured on the runs of 2026-12-29 (`ubuntu-latest`, 4 cores, Vitest's default of 3 workers):

| Step | Time |
|---|---|
| `Test`, in each of two jobs | 43 to 71 s |
| `Setup Node.js`, which restores the pnpm cache | 7 to 9 s |
| `Type check` | 4 to 7 s |
| `Setup pnpm` | 4 to 8 s |
| `Install dependencies` | 2 to 4 s |
| `Release` (semantic-release) | 2 to 9 s |
| Every other step | 0 to 2 s |

A merge ran all of it a second time before the release. In the five merges compared, the tree of the merge was the tree of the pull request.

## The two halves

`test:packages` runs the Vitest projects `@repo/data-ops` and `data-service`; `test:tooling` runs every project that is not one of them. So a project added to `vitest.config.ts` lands in `tooling` rather than in neither, and `scripts/ci-workflows.test.ts` lists the files of both halves and compares them with those of `pnpm run test`.

The cut follows the measured times: about 36 s for `packages`, 31 s for `tooling`, which also takes the checks that are not tests (about 10 s). If they drift apart, move a project, and keep `tooling` the one that excludes.

Vitest runs three workers on the runner's four cores, beside its own process that transforms the files, and the workers had no idle gap before the last file. So the work went to a second machine; more workers were not measured. `lint-probes` stays after the rest of `tooling`: it writes files into the tree the other tests read.

## When the checks are skipped

`scripts/checked-tree.mts` decides, in the job `Plan`, and only on a push.

- A pull request's run that passes ends with an artifact named `checks-passed-<tree>`. Its checkout is the merge with `main`, so that is the tree that was tested.
- After a merge, `Plan` takes the pushed commit, finds the pull request merged into `main` as that commit, and reads every CI run of its last commit. All of them have to have passed, and one of them has to be a pull request's run whose branch had the pushed tree and whose artifact names it.
- It starts from the merged pull request, and not from the artifact, because a run names its artifact itself: a branch with a rewritten `ci.yml` could vouch for any tree. Every run has to have passed because a pull request of the same commit into another branch runs that branch's `ci.yml`, and the API does not tell the two apart. A pull request that was ever moved to another base does not count either: the move starts no run, so the only one may be by the old base's `ci.yml`.
- Anything else runs the full checks: a push without a pull request, a fork's pull request, one whose base changed, no artifact, an expired one (14 days), a tree that differs by one byte, a branch that was behind `main`, a bot's pull request (its own run waits for an approval), a request to GitHub that fails, `Plan` itself failing.

`Checks` accepts a skipped job only when `Plan` named a run, or when it is `New project` outside the template.

The branch's tree alone is not enough: `main` may have moved, and then CI tested the merge, not the branch. The two together cover merge, squash and rebase alike, and need `actions: read` and `pull-requests: read`. `release.yml` grants them, and it is the file the five templates share.

## Trade-offs accepted

- Every job sets itself up again (about 20 s), and GitHub bills a private repository per started minute of each job. A project made from the template may therefore use more minutes per pull request while it waits less. In a public repository the minutes are free. To go back, run `pnpm run test` in one job.
- What can differ between two runs of one tree, such as a newer runner image, is no longer seen on the merge. The next pull request sees it.

## Not changed

- Deploys. No workflow deploys anything ([deploy-scripts.md](./deploy-scripts.md)), so there is no production commit to compare with, no health check to shorten and no rollback to keep.
- Waits. No workflow or script has a fixed one.
- The pnpm cache. It hits in every job.
