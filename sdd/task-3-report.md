# Task 3 report — pilot PR/MRs and origin-mode merge guards

The implementer subagent for Task 3 failed before leaving any work (no commits, clean tree). The controller implemented the task directly.

## Implementation
- `src/features/forge-sync/merge.mjs`: generalized to task + pilot targets.
  - `resolveTask` keeps Task 2 behavior (review + own branch, `integrationToken` consent, finalize = `recordIntegration` + `approve`).
  - `resolvePilot`: project from `pilotGetById().projectId`; Open needs `awaiting_review`; Merge accepts `awaiting_review` (consent via `pilotDecide` after readiness, before push), `merging` + failed row (retry, no token), or `done` + failed `finalize` (finish only). Finalize = `completeTasks` (pending pilot tasks), `pilotRecordMergeOutcome({outcome:'merged'})`, then `pilotRecordCleanup` with the structured `{worktree,branch}` cleanup; `onMerged` after.
  - `runPipeline` extracted (shared remote pipeline: readiness → consent → status → push → create → host merge → journal → fetch authoritative base → fast-forward + verify → cleanup → finalize), so the refusal path records the failed action for both subjects.
  - Cleanup now returns `{notes, cleanup}` (notes for the task detail, structured states for the pilot record).
- `src/features/forge-sync/routes.mjs`: `POST /pilot/runs/:pilotId/change-request` (201), `/merge`, `/retry`, `/return`.
- `forgeReturnPilot`: only in `merging` with a failed forge row; `pilotRecordMergeOutcome({outcome:'blocked'})` with the host reason (+ optional text) → phase `implementing`; the row keeps its URL.
- Guards (`forge-merge-required`, core code) in `src/features/integration/routes.mjs` (`/tasks/:taskId/merge`, `/tasks/:taskId/approve` unless `merge:false`) and `src/features/pilot/routes.mjs` (review approve decision).

## Tests (new file `tests/host/forge-sync-pilot.test.mjs`)
Real temp repo + bare origin + ephemeral HTTP server; stub forge port (real `--no-ff` merge in a scratch clone pushed to the bare origin) and stub CLI runner.
1. Open records `subject:'pilot'`, pushes the branch, tracks the pilot session (201).
2. Merge with the pilot token merges on the host, fast-forwards local `main`, tasks `done`, pilot `done`, cleanup worktree/branch/session `removed`, `onMerged` called.
3. Refused merge (`Required status check "ci" is failing`) → 409 with the reason + `retryable`, pilot stays `merging`, local `main` unchanged; Retry succeeds (host merge attempted twice: refused once, accepted once).
4. Send back → `implementing`, reason in history, URL kept.
5. Origin mode refuses local task merge, task approve (merge), pilot decide approve with 409 `forge-merge-required`; `approve { merge:false }` still 200.
6. Local mode refuses pilot forge routes with `forge-mode-required` (the local merger remains covered by `tests/host/pilot-merge.test.mjs`).

TDD evidence: first run of the new file after the routes/guards were written but before `merge.mjs` supported pilots → 2 failures (`forge-target-missing`), 4 passes; after the generalization → 1 failure caused by a shadowed `cleanup` identifier (`Cannot access 'cleanup' before initialization`) → renamed local → all 6 pass. Merge-count assertion corrected to 2 attempts (refusal + accepted retry) after the test showed 2 genuinely.

## Commands
- `node --test tests/host/forge-sync-pilot.test.mjs` → 6/6 pass
- `node --test tests/host/forge-sync-actions.test.mjs` → 21/21 pass (Task 2 regressions kept)
- `npm run check` → exit 0

## Review fix round (controller)

Review verdict: Needs fixes (2 Critical, 3 Important, minors).

1. **CRITICAL — fresh consent skipped for a reused `merged` row.** Consent now runs at the top of `runPipeline`, outside the remote-mutation conditional, and a consent rejection passes through with its own code (`integration-confirmation-required`) instead of being recorded as a forge failure.
2. **CRITICAL — pilot merge not bound to the QA-approved commit.** `reviewedPilotCommit(pilot)` (latest `qaRuns` entry with verdict `approve`) must equal the live branch head before any push/merge (or the PR head when the local branch is gone); otherwise 409 `forge-action-failed` with "not at the QA-approved commit". Test: advance the pilot branch after opening → refused, no host merge, local base unchanged, pilot `merging` awaiting re-review.
3. **IMPORTANT — tokenless `merging` retry** now requires a failed action of kind `merge` (not `open`).
4. **IMPORTANT — Retry and Send back lock/ordering.** `forgeRetry` reads the failed kind inside the project lock; `forgeRetryPilot` and `forgeReturnPilot` run entirely under the forge lock (Send back no longer re-enters `kernel.serialize`, which deadlocked the project's write chain).
5. **IMPORTANT — guard ordering.** `integration/routes.mjs` validates `confirmation`/`merge` before the origin check (malformed bodies stay 400); `pilot/routes.mjs` looks up the project only when `forgeSyncModeOf` exists (no-forge precedence preserved). Test asserts 400 for a malformed confirmation in origin mode.
6. Minor: the loop test's fault table now fails only the success write (journals are progress); task Retry still token-bound (plan behavior) — deferred; goal-completion-after-done and the local-integrator pass-through: the test now drives the real `createIntegrator` (returns false in origin mode, task stays in review) and `approve { merge:false }` through the real service.

Commands: `node --test tests/host/forge-sync-pilot.test.mjs` → 9/9; `forge-sync-actions` 21/21; `pilot-routes`, `terms`, `architecture` pass; `npm run check` exit 0; `npm test` → 1459 tests, 1458 pass, 0 fail, 1 skipped.
