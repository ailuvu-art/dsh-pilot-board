# manual-completion — a human marks unclaimed To Do work done

Design: `docs/superpowers/specs/2026-12-02-mark-task-done-design.md` · Code: `src/features/manual-completion/` · UI: `client/600-components.js` (actions menu)

Work finished outside the board does not need a fake claim or a review. A human
marks the task Done from its actions menu; the task stays in Done, satisfies
dependents, and can be reopened like any other done task.

## Behaviour

- **Where:** the `⋯` actions menu of an unclaimed task in `todo` (sidebar board,
  Kanban drawer, and any surface that renders `TaskCard`).
- **Confirm once:** the menu shows what the action means; Cancel writes nothing.
  Confirming sends one `POST /tasks/:taskId/mark-done` and applies the returned
  `BoardView`; the SSE stream updates every other open board.
- **What it records:** one `mark-done` event with `actor: 'human'` and no
  `sessionId`. It sets `status: done` and clears the claim (there was none).
- **What it does not do:** no claim, summary, QA report, review, merge, branch
  or worktree change. Dependents unlock only through the normal rule — every
  prerequisite must be `done`.
- **Refusals:** a claimed, `in_progress`, `blocked`, `review`, or `done` task,
  an unknown task id, and a task in a dropped milestone are rejected; the menu
  is not offered when the task is not an unclaimed `todo`, and the server
  re-checks under the project's write lock anyway.
- **Reopen:** the ordinary `reopen` action returns a manually completed task to
  `todo` (or to its last claimant when that session still exists).
- **Agents cannot use it:** no tool is registered, and the ledger accepts the
  event only from `actor: 'human'`.

## HTTP routes

| Method | Path | Body | Answer |
|---|---|---|---|
| POST | `/tasks/:taskId/mark-done` | `{ projectId }` | `200` + `BoardView` |

Errors reuse core codes: `400 bad-request` (missing `projectId`),
`404 unknown-task`, `409 invalid-transition` (wrong source state, a repeat, or
an agent actor), `409 milestone-dropped`.

## Agent tools

None.

## Error codes

No feature-specific codes. The route throws only codes defined in core
`STATUS_BY_CODE`.

## Storage

The ledger event `{ kind: 'mark-done', actor: 'human', at }` on the project
record, validated by `src/domain.mjs` (`ledgerEventSchema`). No other table.

## Copy

`task.markDone`, `task.markDoneConfirm`, `task.markDoneYes`, `task.cancel`,
`event.mark-done` in `client/100-copy.js`.
