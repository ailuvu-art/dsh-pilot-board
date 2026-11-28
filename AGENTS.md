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
