# Pilot milestone in the Running column

An active milestone pilot appears as **one milestone card in the Running column**. Its tasks expand inside the card, and a status block shows when the pilot needs the human (**Needs your input**), is stuck (**Blocked**), or has stopped (**Stopped**). After the merge, the board tears the milestone down: it removes the pilot worktree, deletes the pilot branch, archives the pilot session, and records the result of each step on the pilot row.

This replaces the **Pilot milestones** section from `2026-12-04-compact-pilot-milestones-design.md`. Mockup and decision form: `docs/superpowers/mockups/2026-12-04-pilot-running-card.html`.

## 1. Decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Shape | One milestone card per active pilot, at the top of Running. Tasks expand inside it. No task card appears anywhere else. |
| 2 | Column over time | Always Running until the merge. Gates show in the status block; the card never moves columns. |
| 3 | After merge | The tasks return to Done as normal task cards. The teardown result appears once as a board notice. |
| 4 | Status blocks | Needs your input, Blocked, Stopped, Cleanup kept items (§3). |
| 5 | Card action | One button that opens the existing pilot drawer at that gate. No gate UI on the card. |
| 6 | Expansion | The task list starts collapsed. Its state is remembered per project and milestone in this browser. |
| 7 | Teardown | Remove the pilot worktree and branch (as today), archive the pilot session, and record each result on the pilot row. |
| 8 | Kept items | Show them on the card with **Retry cleanup** and **Dismiss**. Never `--force`. |
| 9 | Abort | Keep the branch, worktree, and session (as today). The tasks return to their lanes. |
| 10 | Search and filters | Search shows the card if any of its tasks match; the card expands and highlights the matching rows. Hiding the milestone chip hides the card. |

## 2. Board placement

A pilot is **active** in every phase except `done` and `aborted`.

- **Active pilot.** The milestone's tasks leave every lane. One milestone card is listed first in Running, before ordinary task cards.
- **`done` with kept cleanup items that are not dismissed.** The tasks are in Done (the roadmap marks them done at the merge). A cleanup card stays in Running until **Retry cleanup** removes every kept item or the human chooses **Dismiss**.
- **`done` with a clean teardown, or `aborted`.** No milestone card. The tasks show in their normal lanes.
- **Counts.** The Running count and the header segment bar count the milestone card as **one**. Board progress (`done / total`) and the milestone chips keep counting every task.
- **Several pilots.** Each active pilot has its own card, in roadmap milestone order.
- **Compact sidebar.** The same card. Buttons jump to the full board with that pilot selected, as the attention strip does today.

### Card content

Header, which is the expand toggle (`aria-expanded`):
- milestone ID tag, the label "Pilot milestone", a chevron;
- the milestone title (ellipsis; full title as a tooltip);
- the pilot step (`pilotStepLabel`) with a coloured dot, and `done / total`;
- a progress bar. Tasks that the pilot marked done but the roadmap has not recorded yet use a hatched fill ("Done (unmerged)", as today);
- "Now: `<id>` `<title>`" — the first task in roadmap order that is not done in the roadmap or in `taskProgress`, shown only while the step is `implementing`.

Then the status block (§3), if any. Then, when expanded, one row per task in roadmap order: ID, title, status (`Done`, `Done (unmerged)`, or the task's status badge). A row opens the existing task drawer. The footer has **Pilot chat** and **Open pilot**, plus the branch name.

## 3. Status block

`pilotCardStatus(pilot)` is a pure client function. It returns `null` or `{ kind, title, why, action, secondary? }`.

| Kind | When (first match wins) | Why text | Primary / secondary button |
|---|---|---|---|
| `cleanup` | `phase === 'done'`, `cleanup` has a `kept` item, `cleanup.dismissedAt` is empty | One line per kept item and its reason | Retry cleanup / Dismiss |
| `input` | `asking`, `awaiting_approval`, `awaiting_review` | Same wording as the attention strip (`pilotAttentionWhy`) | Answer / Review plan / Review & merge |
| `blocked` | `blocked` | `blockerReason` | Open pilot / Resume |
| `blocked` | `implementing` and `lastMerge.outcome` is `conflict`, `check-failed` or `blocked` | `lastMerge.text` | Open pilot |
| `stopped` | `paused`, or `goalDisarmed === true` in any step where the pilot works on its own | `pilot.disarmed` copy, or "Paused" | Resume / Open pilot |
| none | any other step (`spec`, `planning`, `implementing`, `local_review`, `qa`, `merging`) | — | — |

Colours: `input` and `cleanup` amber, `blocked` red, `stopped` violet. Every block carries an icon and a text title, so status is never shown by colour alone. `input` and `blocked` use `role="alert"`, the others `role="status"`.

**Open pilot**, **Answer** and **Review …** call the existing `showPilot(pilot.id)`, which opens the drawer at the current gate. **Resume** calls the existing `/resume` route. **Retry cleanup** and **Dismiss** call the routes in §4.

The existing **Needs your decision** strip and the Pilot button badge do not change.

## 4. Teardown

```mermaid
flowchart LR
  V[merge verified] --> D[tasks done, phase = done]
  D --> C[pipeline cleanup:<br/>remove worktree, delete branch]
  C --> A[archive pilot session]
  A --> R[record pilot.cleanup]
  R -->|all removed| N[notice, card gone]
  R -->|something kept| K[cleanup card: Retry / Dismiss]
```

### Structured cleanup result (core)

`runMergePipeline` in `src/core/integrate.mjs` keeps its text notes and also returns:

```js
cleanup: {
  worktree: { state: 'removed' | 'kept' | 'absent', path, message? },
  branch:   { state: 'removed' | 'kept', name, message? },
}
```

`absent` means the target had no worktree. Cleanup that stops early (base or task checkout changed) reports both items as `kept` with that reason. When `checkoutRepairRequired` skips cleanup, both are `kept` with the message "Skipped: the base checkout needs repair." Task integration ignores the new field, and its behaviour does not change.

### Session archive (core port)

The sessions port in `src/core/lifecycle.mjs` gains `archive(sessionId)`. It calls `workspaceRegistry.archiveSession(sessionId)` **without** `stopActivity`, so a session that is still running is refused, never stopped. It returns `{ ok: true }`, or `{ ok: false, message }` for a busy session, an unknown session, or a missing registry. An already archived session counts as `ok`.

The plugin already listens to `workspace/session-archived` and releases the session's claims. A pilot holds no task claims, so this is harmless. A host test still checks it.

### Recording (pilot feature)

`src/features/pilot/merge.mjs`, after a `merged` or `already-merged` result:

1. Read `result.cleanup`. On the already-merged recovery path, which never had a worktree, record both items as `absent` or `removed` as the pipeline reports them.
2. Archive the pilot session through the port. Record `session: { state: 'removed' | 'kept', id, message? }`; "removed" means archived.
3. Call `service.pilotRecordCleanup({ pilotId, cleanup })`. It applies the new model step `applyCleanup(row, cleanup, at)`:
   - only in phase `done`, otherwise `pilot-wrong-phase`;
   - it stores `row.cleanup = { worktree, branch, session, at, dismissedAt: null }`;
   - it appends a `history` entry with actor `system` and a one-line summary, and leaves `phase` unchanged.
4. Publish on the board SSE stream, as every pilot change does.

A failure in steps 1–3 is logged. It never undoes the merge or the done tasks. If recording itself fails, the row has no `cleanup`, and the board shows the pilot as done with no cleanup card. That matches today's behaviour.

### Retry and dismiss (human routes, `BOARD_ACTOR`)

| Method + path | Behaviour |
|---|---|
| `POST /pilot/runs/:pilotId/cleanup` | Retries only the items recorded as `kept`. |
| `POST /pilot/runs/:pilotId/cleanup/dismiss` | Sets `cleanup.dismissedAt`. Deletes nothing. |

Retry rules, inside `kernel.serialize`:
- **Worktree:** removed only if `git worktree list` registers the path for the pilot branch (`git.integrationWorktree`) and `worktreeStatus` is clean. Uses `git.removeWorktree`, which never forces.
- **Branch:** deleted only if its tip is contained in the base branch (`git.commitInBranch`), through `git.deleteBranch`. A branch that is already missing counts as removed.
- **Session:** archived through the port.
- Each item is re-recorded as `removed` or `kept` with the new message. The route answers the updated pilot row.

Approving the merge already authorised removing exactly this worktree, branch, and session (AGENTS.md repo rules), so retry needs no new confirmation. It only touches the names recorded in `cleanup`.

Errors (`src/features/pilot/errors.mjs`):

| Code | Status | When |
|---|---|---|
| `pilot-cleanup-not-needed` | 409 | No `cleanup` record, nothing `kept`, or already dismissed |
| `pilot-wrong-phase` | 409 | Retry or dismiss on a pilot that is not `done` (existing code) |

### Merge notice

When a pilot the board knows to be active is next read as `done`, the board shows one notice through the existing `setNotice`, for example "M15 merged into main as 4e1d7b2 · worktree removed · branch deleted · session archived". If something was kept, the cleanup card appears instead of the notice.

## 5. Code layout

Follows ARCHITECTURE.md: the feature adds files and does not grow shared ones.

| File | Change |
|---|---|
| `src/core/integrate.mjs` | Structured `cleanup` in the merge result. |
| `src/core/lifecycle.mjs` | `archive(sessionId)` on the sessions port. |
| `src/features/pilot/model.mjs` | `applyCleanup`, `applyCleanupDismiss`. |
| `src/features/pilot/cleanup.mjs` (new) | Record after merge, retry, dismiss. Used by `merge.mjs` and `routes.mjs`. |
| `src/features/pilot/merge.mjs` | Calls `cleanup.mjs` after a merged result. |
| `src/features/pilot/routes.mjs`, `service.mjs`, `errors.mjs`, `schema.mjs` | Two routes, `pilotRecordCleanup`, the error code, the `cleanup` field on the row. |
| `client/622-kanban-pilot-groups.js` | `kanbanModel` takes the full pilot rows and emits `pilotCards` for Running (active pilots, plus `done` with kept cleanup). It drops `pilotGroups`. |
| `client/658-pilot-running-card.js` (new) | `PilotRunningCard`, `pilotCardStatus`, the expansion memory. |
| `client/620-kanban.js` | `KanbanColumn` renders the `pilotCards` it is given before its task cards. |
| `client/635-kanban-board.js` | Passes `pilotCards` and handlers to Running, shows the merge notice, removes `PilotMilestoneGroups`. |
| `client/657-pilot-milestones.js` | Deleted. |
| `client/498-pilot-milestones-styles.js` | Replaced by the card styles. |
| `client/105-copy-pilot.js` | New copy keys under `pilot.card.*` and `pilot.cleanup.*`. |
| `client/950-render.js` | Exports updated for tests. |
| `docs/features/pilot.md` | Replaces the "Piloted tickets on the board" section and adds the cleanup routes and error. |

No source file may exceed 600 lines, and `client.js` is regenerated with `npm run build`.

## 6. Testing

Unit (`tests/unit/pilot-running-card*.test.mjs`):
- `pilotCardStatus` for every phase, for disarmed goals, for each failed `lastMerge` outcome, and for cleanup kept, dismissed, or clean.
- `kanbanModel`: an active pilot puts its tasks in no lane and adds one card to Running; `done` with kept cleanup keeps the card while the tasks show in Done; `aborted` returns the tasks to their lanes; Running counts the card as one; progress still counts every task.
- Search: a matching task shows the card expanded with the row highlighted; a non-matching search hides it; a hidden milestone chip hides it.
- Expansion memory: the default is collapsed, and the state survives a remount and stays separate per project and milestone.
- `applyCleanup` and `applyCleanupDismiss` are refused outside `done`, and never change `phase`.

Host (`tests/host/pilot-cleanup.test.mjs`, real temp repo, fake sessions port):
- A clean merge records the worktree removed, the branch removed, and the session archived.
- A dirty worktree is recorded as `kept`. A retry after cleaning it removes it, and a retry on a still-dirty tree keeps it with the reason.
- A busy session is recorded as `kept`, never stopped.
- A branch whose tip is not in the base is never deleted by a retry.
- Dismiss deletes nothing, and a second retry or dismiss answers `pilot-cleanup-not-needed`.
- The existing `pilot-merge` and task-integration suites stay green.

QA: drive one sample milestone through a gate (the Needs your input block opens the drawer), a block (Blocked shows the reason), the merge (notice, tasks in Done, worktree, branch and session gone), and a kept-worktree retry, in the full and compact boards, light and dark.

## 7. Roadmap milestone (M15)

| Task | Done when | Depends |
|---|---|---|
| M15.1 Structured cleanup, session archive and cleanup record | The merge records per-item `cleanup` (worktree, branch, session) on the pilot row; host tests cover clean, kept and busy cases. | — |
| M15.2 Retry and dismiss cleanup | Both routes follow §4 (never force, branch only when merged), with host tests. | M15.1 |
| M15.3 Milestone card in Running | Active pilots render as one Running card with the status block, expansion memory and search behaviour; the Pilot milestones section is gone; unit tests pass. | M15.1 |
| M15.4 Docs and live QA | `docs/features/pilot.md` is updated, and QA drives a sample milestone through gate, block, merge and kept-cleanup retry on the live board. | M15.2, M15.3 |

## 8. Out of scope

- Inline gate controls on the card.
- Moving the card to Review.
- A milestone card in Done.
- Teardown on abort.
- Cleaning up per-task `task/*` worktrees and branches left by earlier claims.
