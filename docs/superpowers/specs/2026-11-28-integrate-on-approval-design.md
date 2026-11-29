# Merge a task's branch on approval and clean up

When a human approves a task on the board, the board rebases the task branch onto the base branch, runs the project's check, merges it with `--no-ff`, and then removes the task's worktree and branch. A **Merge** button does the same for a done task whose branch never reached the base branch (for example M1.2).

Roadmap: milestone **M8** (§8). Every task follows AGENTS.md: code → code review → QA loop → human review.

## 1. Decisions

| Topic | Decision |
|---|---|
| Who integrates | The board, with fixed git commands. No agent, no remote, no push. |
| When | **Approve** on a task in review whose claim has its own branch; **Merge** on a done task whose branch is not in the base branch. |
| Approve means merged | The `approve` event is recorded only after the merge succeeded. On any stop the task stays in review. |
| Order | preflight → rebase → check (if verification is owed by a changed rebase) → compute `merge --no-ff` in isolation → publish to the confirmed base ref → record the verified merge → cleanup → approve. |
| Conflict | Abort the rebase or merge, change nothing else, show the conflicting files on the card. The human decides (usually feedback to the agent). |
| Check | A project setting `verifyCommand` (for example `npm run check && npm test`), run with `/bin/sh -c` in the task worktree, timeout `verifyTimeoutMs` (default 600000). Empty: skipped. |
| Cleanup | `git worktree remove <path>` (never `--force`) and a guarded ref deletion (exact task tip, exact base tip, proven ancestry, not checked out). A refusal is kept and reported; the session is kept. |
| Consent | Approve and Merge open a confirmation that names the branch, the base branch, the check, the worktree to remove and the branch to delete. Confirming sends the displayed task’s `integrationToken`, the human's explicit approval to delete exactly those two (AGENTS.md). |

A task claimed without its own branch (Claim here on the base branch, or no recorded branch) is approved as before, without merging.

## 2. Flow

```mermaid
flowchart LR
  A[Approve / Merge] --> P{Main tree on base, clean, no merge/rebase?<br/>Branch exists? Task tree clean, on its branch?}
  P -->|no| B[blocked: reason on card]
  P -->|yes| K{Branch already in base?}
  K -->|yes| S
  K -->|no| R[rebase onto base in the task worktree]
  R -->|conflict| C[rebase --abort<br/>conflict: files on card]
  R -->|clean| V{Commits changed<br/>and verifyCommand set?}
  V -->|yes| T[run the check]
  T -->|fails| F[check-failed: output on card<br/>branch keeps the rebase]
  V -->|no| M
  T -->|passes| M[compute detached merge and publish to pinned base]
  M -->|conflict| C2[merge --abort<br/>conflict on card]
  M -->|ok| S[Durably record verified merge]
  S --> X[cleanup: worktree remove and guarded ref deletion]
  X --> D[Record cleanup details; approve and tell the agent]
```

**Preflight** (nothing changes when it fails, outcome `blocked`):

- The repository has a main working tree (`mainWorktreeRoot`), on the base branch, with no tracked changes and no merge, rebase or cherry-pick in progress. Untracked files are allowed; git itself refuses a merge that would overwrite one.
- The task branch exists.
- If the task worktree still exists, it must be the registered checkout in the same canonical Git common directory, on the full task branch ref, with no tracked changes or Git operation. An occupied path failing those checks blocks integration. A missing checkout skips rebase, but blocks if verification is owed and a check is configured.

**Already merged:** when the branch is already an ancestor of the base branch (a merge done by hand, or an earlier run that stopped after merging), the board skips the merge itself (any owed check still runs) and records `merged` with the base head as the commit. A retry is therefore safe.

**Merge commit:** message `Merge <task id> <task title>`.

**Approval message** to the claimant gains the result: `Merged into <base> as <short sha>.` plus each cleanup line.

## 3. Recording

A new ledger event kind `integrate`, actor `human`, allowed in `review` and `done`, which does not change the status:

| Field | Value |
|---|---|
| `outcome` | `merged`, `conflict`, `check-failed` or `blocked` |
| `text` | One-line summary, shown in the timeline |
| `commit` | The merge commit (when `merged`) |
| `detail` | Conflicting files, check output, or cleanup lines; at most 4000 characters (the end is kept) |

The verified `integrate` (merged) event must be durable before task cleanup. If recording fails, keep the task worktree and branch so the run can be retried without re-merging. After cleanup, record its details separately from the initial verified result. A self-removing roadmap task may record its verified merge and finish the corresponding approval against its existing ledger entry. If the task removed its own entry and the first ledger write fails, the board has no task card to retry from. Both task artifacts are retained; restore the roadmap entry to retry, or inspect the verified Git history and reconcile manually.

**Task view** gains:

- `integration`: the last `integrate` event (`outcome`, `text`, `commit?`, `detail?`, `at`), or null.
- `target`: `{ branch, worktree }` from the claim, or for a done task from its last claim, or null.
- `integrationToken`: opaque snapshot token for the own-branch action.
- `mergeable`: a done task whose `target.branch` is not the base branch and is listed by `git for-each-ref --no-merged=refs/heads/<base> refs/heads/` (read with the roadmap).

**Board view** gains `integrating: { taskId, step } | null` (in memory; lost on restart). One integration runs per project at a time; another request gets `integration-running` (409).

**Project view** gains `verifyCommand` (the setting; `''` when unset), editable in the board's settings.

## 4. HTTP

| Route | Behaviour |
|---|---|
| `POST /tasks/:id/approve` | With an own branch, after matching `confirmation` to the current token: starts the integration and answers **202** with the BoardView (carrying `integrating`). Without: approves as before (200). |
| `POST /tasks/:id/approve` `{ projectId, merge: false }` | Approves without merging (200), e.g. a branch merged and deleted by hand; `merge` must be a boolean when present (else 400). |
| `POST /tasks/:id/merge` | Done task with an own branch and matching `confirmation`: starts the integration, 202 with the BoardView. |
| `PUT /projects/:projectId/settings` | Also accepts `verifyCommand` (string, at most 1000 characters, no NUL or newline; `''` clears it). |

New error codes: `integration-running` 409, `not-integrable` 409, and `integration-confirmation-required` 409 (missing or stale snapshot; rejected before Git).

## 5. Board

- **Approve** opens an inline confirmation: "Merge `<branch>` into `<base>`, run `<check>`, remove `<worktree>`, delete `<branch>`", with **Approve and merge** and **Cancel**.
- **Merge** on a `mergeable` done task opens the same confirmation.
- While `integrating.taskId` is the task: "Merging: rebase…" (the current step); Approve and Merge are disabled for the whole project.
- The card shows the last `integration`: merged (short sha), conflict (files), check failed (output in a scrollable block), blocked (reason), and the cleanup lines.
- A failed own-branch approval shows a secondary **Approve without merging** action for explicit recovery. Cancel remains usable while another integration runs, and opening the inline confirmation focuses Cancel. Focus restoration on close is deferred.
- Settings gains a **Check command** field.

## 6. Safety

- Branch names are checked like the base branch (no revision characters, no leading `-`) and passed as `refs/heads/<branch>`.
- Only unforced `git worktree remove` and guarded branch ref deletion remove task artifacts. The board owns and discards its disposable detached checkout. Revalidate both checkouts and pins before merge and cleanup. Prove task-tip ancestry and compare the task/base refs during deletion.
- Persist verification debt before rewriting a branch with a configured check. A failed, interrupted or blocked attempt leaves that debt for the next retry; clearing the command explicitly disables checking. Report failed aborts and other unexpected failures durably. Report cleanup failures without losing a verified merge.
- Reserve from authoritative roadmap and ledger data in the project write slot; conflicting state writes cannot interleave with the reservation. A delayed mutation response cannot replace a newer streamed view.
- The check command is set by a human on the board and runs only in the task worktree.
- Git cannot atomically publish both the base ref and its working-tree/index changes. An abrupt Host exit during publication can leave an orphaned lock, a temporary detached checkout, or an index/worktree out of sync. Before retrying, confirm no Git or board operation is active, verify the named base ref and merge parent(s), and inspect and back up local changes. Remove only confirmed stale board locks and reconcile the index and worktree to the verified base commit without discarding unrelated edits. If the base ref already contains the task tip, do not re-merge. A reported post-publication index failure keeps the durable merge result and task artifacts for manual cleanup; temporary checkout removal warnings identify the board-owned path.
- AGENTS.md and the M1.1 design ("the plugin never deletes worktrees, branches or sessions") are updated: the board deletes a task's worktree and branch only after the human confirms Approve or Merge.

## 7. Testing

- **Real git fixtures** for every git primitive and for the whole flow: success, rebase conflict, check failure, merge conflict, dirty or busy main tree, missing worktree, already merged, cleanup refused (untracked file), concurrent request.
- **Ledger and service:** the `integrate` event, the new view fields, `verifyCommand` validation, approval message.
- **Client:** confirmation, progress, outcome rendering, Merge button, settings field, en/vi.
- **Live QA:** approve a real task through the GUI; merge M1.2 with the Merge button.

## 8. Roadmap

```markdown
## M8: Merge approved work

Design: `docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md`. Plan: `docs/superpowers/plans/2026-11-28-integrate-on-approval.md`. Approving a task merges its branch into the base branch and removes its worktree and branch.

### M8.1: Rebase, check, merge and clean up on approval
- Done when: on real-Git fixtures, approving a task in review rebases its branch, runs the check only when the rebase changed commits, computes a no-ff merge in isolation and publishes it to the confirmed base ref, records `integrate` (merged), removes the worktree and deletes the branch, then records `approve`; a rebase or merge conflict, a failed check, and a dirty or busy main tree leave the task in review with the reason recorded and nothing else changed; an already merged branch is only cleaned up; a refused cleanup is reported and kept. Evidence: integration test results.
- Depends: —

### M8.2: Approve and merge from the board
- Done when: in the live GUI, Approve shows the confirmation, progress and the merged result; a conflict shows its files; Merge on a done task integrates its branch (tried on M1.2: merged, or its conflict shown with nothing changed); the check command is set in settings; everything survives a reload. Evidence: GUI captures, the merge commits, and `git worktree list` / `git branch` before and after.
- Depends: M8.1
```
