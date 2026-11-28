# Milestone Feedback Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collect post-acceptance feedback and turn selected items into tracked roadmap work without reopening accepted tasks.

**Architecture:** Keep feedback in a dedicated persistent host domain and tasks in the canonical Git roadmap. Use a durable conversion draft and a Git marker to reconcile publication; a human publishes roadmap changes through the existing branch/merge workflow rather than the plugin writing to `main`.

**Tech Stack:** Node.js ESM, existing host domain adapter and HTTP API, vanilla JS board, Node test runner, Git.

## Global Constraints

- Every milestone, including one at 100%, has a Feedback inbox and a count of pending items.
- The source task stays `done`; only an actual new task affects the destination milestone's completion percentage.
- All feedback actions are human board actions. No agent tools or automatic kickoff.
- Keep the existing roadmap task source and claim/review workflow.
- Before implementation, add the work to the roadmap with human approval, then claim each task in its own worktree. Each claimed task follows check/test → code review → independent QA → human review. Record gate results in the task timeline.

---

### Task 1: Persist and triage milestone feedback

**Files:** Create `src/feedback.mjs`, `tests/unit/feedback.test.mjs`. Modify `src/domain.mjs`, `src/store.mjs`, `src/service.mjs`, `src/api.mjs`, `index.mjs`, `tests/host/api.test.mjs`.

**Interfaces:** Export `createFeedbackService({ table, readView, now, createId })`. The table stores one row per `(projectId, id)` and exposes `list(projectId)`, `get(projectId, id)` and `put(row)`; inject the production adapter in `index.mjs` and an in-memory adapter in tests. Operations: `list(projectId, milestoneId)`, `add(projectId, { milestoneId, sourceTaskId, text, category }, actor)`, `resolve(projectId, id, { version, targetTaskId, reason }, actor)`. Persist `{ id, projectId, milestoneId, sourceTaskId, text, category, actor, createdAt, version, status, resolution }`; `status` is `pending | linked | closed`.

- [ ] Write service tests for blank feedback, missing milestone, wrong-milestone or not-done source task, valid input from a completed milestone, reload through a new service instance, linking, closure with nonblank reason, and concurrent resolution with the same version. Assert that exactly one resolution wins, `version` increments once and the original text remains unchanged.
- [ ] Run `node --test tests/unit/feedback.test.mjs`; verify the new import fails before implementation.
- [ ] Implement a dedicated domain/table following the existing archive domain wiring. Inside a project-scoped mutation queue, load the latest record and roadmap; reject stale versions with 409, missing records with 404, and invalid input with 400. Require exactly one of `targetTaskId` and `reason`; permit any existing target task in the same project. Resolve targets dynamically when listing; return `targetAvailable: false` if a saved target disappears. Do not mutate the task ledger.
- [ ] Expose `GET`/`POST /api/roadmap-board/projects/:projectId/milestones/:milestoneId/feedback` and `POST /api/roadmap-board/projects/:projectId/feedback/:id/resolve` behind the existing board authorization and JSON parsing. Derive actor from the trusted host request context, not the payload; if the host only identifies a local board operator, use that actor consistently instead of inventing a user ID. Add HTTP tests for success, unauthorized mutation, bad input and stale version.
- [ ] Run `node --test tests/unit/feedback.test.mjs tests/host/api.test.mjs`, then `npm run check && npm test`. Commit with `git commit -m 'feat: persist and triage milestone feedback'` after staging the task files.

### Task 2: Prepare and reconcile follow-up tasks

**Files:** Create `src/feedback-roadmap.mjs`, `tests/host/feedback-roadmap.test.mjs`. Modify `src/feedback.mjs`, `src/service.mjs`, `src/api.mjs`.

**Interfaces:** Add `prepareConversion(projectId, id, { version, destinationMilestoneId, title, criteria }, actor)` and `reconcileConversion(projectId, id)`. Persist `conversion: { destinationMilestoneId, title, criteria, taskId, baseCommit, actor, createdAt }` on the feedback record. Expose `POST .../feedback/:id/conversion` and `POST .../feedback/:id/reconcile` under the project route from Task 1.

- [ ] Write real-Git fixture tests: stage a draft at 100%, confirm the board remains unchanged while the change is only in a feature branch, publish to the fixture base, then assert exactly one `todo` and a linked feedback item. Cover same/different destination, repeat preparation, restart after publish but before resolution, a task ID collision, and conflicting link/close while a conversion is pending.
- [ ] Run `node --test tests/host/feedback-roadmap.test.mjs`; expect failure before adding the new interface.
- [ ] Under the same project queue, validate pending version and nonblank single-line title and criteria lines. Default destination to source. Allocate the next unused numeric task ID in the destination, reserving IDs held by pending drafts. Persist the reservation before returning a preview with the task ID, base commit and parseable Markdown. Format the task as `### <id>: <title>`, `- Done when: <criteria>`, `- Depends: —`, plus `<!-- roadmap-feedback:<id> -->` on its own line within that task. Prefix criteria continuation lines with indentation; reject embedded newlines in title and marker-like content in title/criteria. Verify generated Markdown with `parseRoadmap` and test that the marker does not appear in user-facing criteria.
- [ ] Show a confirmed draft for human publication through the project's normal Git process. Return the same draft on retry, and lock link/close until conversion resolves; if a collision is detected before publication, let the human explicitly regenerate against the latest base. Never update a base ref or check out another branch from the API. Reconcile by reading the latest committed canonical roadmap: accept only exactly one matching marker inside the reserved task ID under the selected milestone. If absent, retain the draft and report awaiting publication; if duplicate or mismatched, report conflict without resolving. Run reconciliation on inbox load for prepared items and on explicit retry; reuse the published ID after restart instead of creating a second draft.
- [ ] Run `node --test tests/host/feedback-roadmap.test.mjs tests/unit/feedback.test.mjs tests/host/api.test.mjs`, then `npm run check && npm test`. Commit with `git commit -m 'feat: reconcile feedback with published roadmap tasks'` after staging the task files.

### Task 3: Deliver the board inbox

**Files:** Modify `client.js`, `tests/unit/client.test.mjs`, `README.md`.

**Interfaces:** Use Task 1 list/add/resolve and Task 2 prepare/reconcile routes. Use canonical board task state for a linked target's current status. Render `pending` and `history` views without introducing a new roadmap task state.

- [ ] Write client tests for: a 100% milestone with pending feedback; capture from a done task with prefilled task ID; pending/history filtering; link/close; same-milestone default and explicit other destination; draft preview and waiting state; unavailable target; and 409 recovery without discarding entered text.
- [ ] Run `node --test tests/unit/client.test.mjs`; expect new UI assertions to fail.
- [ ] Add the milestone inbox action/count and capture form; show the same form from done tasks. Reuse board fetch/error handling and en/vi copy conventions. Render all feedback, reasons and draft Markdown as text, never as HTML. Disable submit while a request is active, show errors inline, and use the server response to refresh after success or conflict. The convert dialog requires title and criteria, previews the destination, displays the prepared Markdown and publication instructions, and offers a check-publication action. Refresh roadmap state after confirmed publication.
- [ ] Document collection, triage, cross-milestone conversion, human publication and retry in the README. Run `node --test tests/unit/client.test.mjs` and `npm run check && npm test`. Commit with `git commit -m 'feat: add milestone feedback inbox to the board'` after staging the task files.
- [ ] Have independent QA run the approved spec scenarios on a disposable repo through the live GUI and host API. Collect feedback IDs, task IDs, base commits, restart/retry results and captures before submitting for human review.
