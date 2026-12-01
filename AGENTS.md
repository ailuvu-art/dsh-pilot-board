# Agent workflow for dsh-roadmap-board

## Definition of done for a roadmap task

Never call `roadmap_submit` straight after writing code. Every claimed task goes through this gate:

```mermaid
flowchart LR
  C[Code done, tests green] --> CR[Code review]
  CR -->|Critical/Important| C
  CR -->|clean| QA[QA loop]
  QA -->|REJECT| C
  QA -->|APPROVE| S[roadmap_submit → human review]
```

1. **Code done.** `npm run check` and `npm test` pass on the task branch.
2. **Code review.** Use the `requesting-code-review` skill to review the whole branch (`git merge-base main HEAD`..`HEAD`).
   - Fix every Critical and Important finding, then review again.
   - Record Minor findings and either fix them or defer them explicitly.
3. **QA loop.** Dispatch a separate QA subagent. It verifies every `Done when` item of the task as a user and agent would experience it: real service and tools, HTTP API, client rendering, and the live GUI when the task needs it.
   - The QA subagent returns **APPROVE** or **REJECT**. A REJECT must name a concrete failing criterion and give reproduction steps.
   - On REJECT: fix the problem, rerun the code review on the fix, then rerun QA. Repeat until QA approves.
   - QA is read-only on the branch. Scratch files go under `/tmp/`.
4. **Human review.** Only after QA approves, call `roadmap_submit`. The summary must contain:
   - what changed, with the branch and commits
   - the test count
   - the code-review verdict and any deferred minors
   - the QA verdict with its evidence report path
   - any cutover steps the human must take

Record each gate result with `roadmap_note` as it happens.

## Repo rules

- Work on a task branch in its own worktree (`../dsh-roadmap-board-worktrees/<id>`), never directly on `main`. The installed plugin is linked to this checkout.
- Do not delete records, worktrees, or branches, and do not change the installed plugin or profile, without explicit human approval. Approving or merging a task on the board is that approval for exactly the worktree and branch its confirmation names; the board then merges and cleans up. Agents never merge to main or delete them themselves.

## Architecture rules (strict — read ARCHITECTURE.md before writing code)

Every change follows [ARCHITECTURE.md](ARCHITECTURE.md). `tests/unit/architecture.test.mjs` enforces most of it, and code review rejects the rest. A feature **adds files**; it does not grow shared ones.

- **New feature = new folder** `src/features/<id>/` with an `index.mjs` descriptor (`id`, optional `routes`, `tools`, `extendService`, `errors`), plus one sorted entry in `src/features/index.mjs`.
- **Layers:** `src/core/**` imports only core. A feature imports only core and its own folder; it never imports another feature. Wiring happens only in the composition roots (`index.mjs`, `src/api.mjs`, `src/tools.mjs`, `src/service.mjs`, `src/domain.mjs`, `src/features/index.mjs`).
- **HTTP:** register routes with `router.get/post/put` in the feature's `routes.mjs`. Never add a branch to a dispatch chain.
- **Tools:** in the feature's `tools.mjs`, built with the `ToolKit`.
- **Service logic:** in the feature's `service.mjs` via `extendService(kernel, deps)`. Use only the `Kernel` port, and write inside `kernel.serialize`. Do not add feature methods to `src/core/service.mjs`.
- **Error codes:** in the feature's `errors.mjs` with `defineErrors`. Add a code to core `STATUS_BY_CODE` only when the kernel throws it or more than one feature shares it.
- **Client:** never edit `client.js`; it is generated. Edit `client/NNN-*.js` (new UI goes in a new fragment) and put English copy in `client/100-copy.js` (`COPY` + `t(key, params)`), then run `npm run build` to regenerate `client.js`.
- **Docs:** feature specs go in `docs/features/<id>.md`. Add at most one link line to SPEC.md, CONTRACTS.md, or README.md.
- **Tests:** new test files per feature (`tests/unit/<id>*.test.mjs`, `tests/host/<id>*.test.mjs`); do not append to the giant shared test files.
- **Size:** no source file over 600 lines. Legacy caps may only go down.
- **Before `roadmap_submit`:** merge `main` into the task branch, run `npm run build`, then make sure `npm run check` and `npm test` pass on the merged result. Use `git config rerere.enabled true`.
- Code review (definition of done, step 2) checks these rules explicitly. Any violation is an **Important** finding.
