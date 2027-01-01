# CI: two halves, and no second run of the same tree

2027-01-01

## Decision

- The checks run in two parallel jobs, `Suite (packages)` and `Suite (tooling)`. In the template, `New project` is split the same way.
- A push to `main` skips them when CI has already passed on exactly the same git tree in the merged pull request.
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

The job `Plan` in `release.yml` decides, with `scripts/tested-tree.ts`. `ci.yml` holds no skip logic. `release.yml` and the script are the same files in all five templates, and so is its test, but for the test runner that effect-on-cf imports: change one, change the others.

- A CI run names the tree it tested. The last step of `Checks` is called `Tested tree <sha>`. On a pull request the checkout is the merge with `main`, so that is the tree of the merge, not of the branch. The step runs only after every job did what it had to.
- After a merge, `Plan` takes the pushed commit, finds the pull request merged into `main` as that commit, and reads the CI runs of its last commit. One has to be green and name the pushed tree, and none may be red, cancelled or still going. A run without jobs, such as a bot's run that waits for an approval, says nothing.
- A run names its tree itself, by the `ci.yml` of its own merge. So it counts only when it can be no other pull request's: one into a branch with a weaker `ci.yml` could vouch for any tree.
- Anything else runs every check: a push without a pull request, a fork's pull request, one whose base changed or was force-pushed, one whose branch has another pull request that is open, has the same commit or changed after this one opened, a run of another branch or older than the pull request, a red, cancelled or unfinished run, no run that names the tree, a tree that differs by one byte, a request to GitHub that fails, `Plan` itself failing.

`Checks` accepts a skipped job only when it is `New project` outside the template. `release` accepts a skipped CI only when `Plan` asked for the skip.

`Plan` needs `actions: read` and `pull-requests: read`. `ci.yml` only reads the repository.

## Trade-offs accepted

- Every job sets itself up again (about 20 s), and GitHub bills a private repository per started minute of each job. A project made from the template may therefore use more minutes per pull request while it waits less. In a public repository the minutes are free. To go back, run `pnpm run test` in one job.
- A push straight to `main` waits about 10 s for `Plan` before its checks start.
- What can differ between two runs of one tree, such as a newer runner image, is no longer seen on the merge. The next pull request sees it.

## Not changed

- Deploys. No workflow deploys anything ([deploy-scripts.md](./deploy-scripts.md)), so there is no production commit to compare with, no health check to shorten and no rollback to keep.
- Waits. No workflow or script has a fixed one.
- The pnpm cache. It hits in every job.
