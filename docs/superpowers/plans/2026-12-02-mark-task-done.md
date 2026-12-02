# Mark a To Do task as done Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a human mark already completed work Done directly from an unclaimed To Do card.

**Architecture:** A feature route issues a human ledger command using the kernel's serialized commit path. Both board views share the task menu, confirmation, and normal refresh flow.

**Tech Stack:** Node ESM, node:test, React client fragments, DSH storage and board event stream.

## Global Constraints

- Do not invent a claimant, QA report, or review; do not merge or clean up a branch.
- Agent tools cannot invoke the action. Existing approval and reopening behavior stays unchanged.
- Task archiving is out of scope.
- Use a claimed task branch for implementation; do not merge or change the installed plugin independently.

### Task 1: Persist and expose manual completion

**Files:** Create `src/features/manual-completion/{index,routes,service}.mjs`, `tests/unit/manual-completion-ledger.test.mjs`, `tests/host/manual-completion.test.mjs`; modify `src/features/index.mjs`, `src/core/ledger.mjs`, and `src/core/service.mjs`.

**Interface:** `POST /tasks/:taskId/mark-done` with `{projectId}` returns the updated board view. `markTaskDone({projectId, taskId})` is a service method, not an agent tool.

- [ ] Add failing tests using the existing ledger and HTTP fixtures. Seed tasks A and B (B depends on A). Assert the route returns 200, A becomes Done, B becomes claimable, and A's timeline contains one `mark-done` event with `actor: 'human'`. Rebuild the view from persisted storage. Repeat the request and assert conflict and exactly one event. Also cover unknown task, dropped milestone, active claim, agent actor rejection in the ledger, reopening, and a dependent with a second unmet prerequisite. Assert the integrator is never called and normal review approval is unchanged.
- [ ] Run `node --test tests/unit/manual-completion-ledger.test.mjs tests/host/manual-completion.test.mjs`; expect failure because the event and route are not registered.
- [ ] Add a human-only `mark-done` command (`todo` → `done`), with matching validation, actor map and event replay guard (`prev.status === 'todo' && !prev.claim && ev.actor === 'human'`). Verify command/event typedefs and history serialization recognize it. Expose existing `commit` via the Kernel port, not as a new core service method. Pass the same roadmap snapshot already read by `commit` to its pre-persist hook so the feature can reject a dropped milestone without a second read or nested serialization.
- [ ] In the feature service call `kernel.commit(projectId, [{ kind: 'mark-done', taskId, actor: 'human' }], guard)`; `guard` rejects a dropped milestone from that snapshot using `milestone-dropped`. Let the ledger reject unknown tasks and invalid source state. Register the feature and use the same board HTTP admission as approval; do not accept an actor from the request. Route handler:

```js
router.post('/tasks/:taskId/mark-done', async ({ params, body, send }) => {
  const projectId = requiredString(await body(), 'projectId')
  send(200, await service.markTaskDone({ projectId, taskId: params.taskId }))
})
```

- [ ] Rerun both test files and `npm run check`; expect pass. Commit as `feat: record manual task completion`.

### Task 2: Confirm completion from both board views

**Files:** Create `client/615-manual-completion.js`, `tests/unit/manual-completion-client.test.mjs`, and `docs/features/manual-completion.md`. Wire the helper to the shared task menu/handlers and add copy in `client/100-copy.js`; regenerate `client.js` with `npm run build`.

**Interface:** `taskRequest(store, id, 'mark-done', {}, projectId)` uses Task 1's route. Reuse the board's existing request, error, and confirmation conventions.

- [ ] Add client tests for the shared menu: To Do shows the action even if dependencies are unmet; claimed or dropped does not. Cancel yields zero requests; confirm yields one request with the selected task and project. Assert success moves the card to Done and rejection shows the error and refreshes stale state. Run `node --test tests/unit/manual-completion-client.test.mjs`; expect failure before wiring.
- [ ] Wire a confirmation with title `Mark as done?` and body `Only mark this task done if the work is already complete. This may unlock dependent tasks.` Invoke the action through `perform` only after confirmation. Disable repeat confirmation while pending. Use existing view application and stream publication; on rejection preserve the error and refetch the board. Render `event.mark-done` distinctly from approval, with copy `marked as done`.
- [ ] Build and rerun the client tests; manually verify in full and compact boards with a second open view. Check confirmation, cancellation, reload, dependency unlock, and a stale-card rejection. Document external completion and the lack of Git side effects.
- [ ] Commit as `feat: mark To Do tasks done from the board`. Before submission, merge current main into the task branch, regenerate the client, run `npm run check` and `npm test`, obtain code review and separate QA approval, and record evidence on the claimed task.
