# Board Question Replies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a human resolve agent questions, verify agent acknowledgment, and retry refused delivery from the board.

**Architecture:** Extend the M2.1 durable question record and agent tools for acknowledgment. The project board reads that record over existing HTTP routes and renders it alongside informational blockers.

**Tech Stack:** JavaScript ESM, Node test runner, existing DSH host and React client.

## Global Constraints

- Do not change the installed plugin or active profile.
- Work on the claimed branch; use the approved isolated host only for live QA.
- Run code review and independent live QA before submission; record each gate.

### Task 1: Integrate the approved dependency

- [ ] Verify a clean worktree and the M2.1 target with `git status --short` and `git show --no-patch 24335f3`.
- [ ] Integrate the approved tip with `git merge --no-edit 24335f3` and verify with `git merge-base --is-ancestor 24335f3 HEAD`. Do not move main or change installed links.
- [ ] Run `npm run check && npm test`; record the dependency baseline.

### Task 2: Acknowledge the delivered reply

**Files:** `src/questions.mjs`, `src/service.mjs`, `src/tools.mjs`, `src/domain.mjs`, `tests/host/questions.test.mjs`, `tests/unit/tools.test.mjs`.

**Interface:** `roadmap_acknowledge({ taskId, questionId, text })` records `acknowledgment: { text, at }` on the question returned by the existing list route. Old rows may omit it. The delivered follow-up must include the question ID so agents can reference it unambiguously.

- [ ] Extend the existing two-session host test: ask in A, attempt acknowledgment before delivery and from B, deliver to A, acknowledge as A, replay as A, reconstruct the service and list. Assert rejected operations leave the question unchanged and `assert.deepEqual(reloaded.acknowledgment, first.acknowledgment)`. Extend the tool registration test to require `roadmap_acknowledge`.
- [ ] Run `node --test tests/host/questions.test.mjs tests/unit/tools.test.mjs`; expect failure on missing tool/service method.
- [ ] Use the same trusted execution context and project write lock as `roadmap_ask`. Read the question inside the lock. Reject a mismatched task, originating session, or claim. Reject an undelivered reply with a typed conflict. Reject blank text; if already acknowledged, return the saved exchange for identical text and reject different text. Persist via the same question upsert used by M2.1. Include question ID and concise acknowledgment instructions in the existing follow-up message, without changing its stable delivery ID.
- [ ] Re-run focused tests and commit with `git commit -m 'Persist agent acknowledgment of board replies'` after staging the inspected diff.

### Task 3: Render and resolve board attention items

**Files:** `client.js`, `tests/unit/client.test.mjs`, `tests/unit/terms.test.mjs`.

**Interfaces:** `GET /api/roadmap-board/questions?projectId=…`, `POST /api/roadmap-board/questions/:id/reply` with `{ text }`, `POST /api/roadmap-board/questions/:id/retry` with an empty object. Use the same scoped request client as task actions.

- [ ] Extend client tests to assert project-scoped list/reply/retry requests, including safe ID encoding. Cover question states `null`, `in_progress`, `failed`, `uncertain`, `delivered`, and delivered with `acknowledgment`; assert only `failed` exposes a resend control and blockers expose none. Cover project switching during a request and retention of reply draft on request error.
- [ ] Run `node --test tests/unit/client.test.mjs tests/unit/terms.test.mjs`; expect missing handlers/state mapping.
- [ ] Add a keyed attention section on the project board using the current project refresh subscription and task data. Reject stale responses on project switch. Keep drafts keyed by question and prevent duplicate submits while pending. Refresh after mutations, show transport errors, and keep the saved reply visible with its persisted state. Render acknowledgment separately and show blocked tasks as informational using their current reason. Use existing English/Vietnamese translation tables, accessible form labels and status announcements, and DSH theme tokens.
- [ ] Run focused tests, `npm run check`, and `npm test`; commit reviewed changes with `git commit -m 'Resolve agent questions from board attention section'`. Record test count and code gate in `roadmap_note`.

### Task 4: Review and live evidence

- [ ] Invoke requesting-code-review for `git merge-base main HEAD` through `HEAD`; fix every Critical/Important finding, re-review, and record verdict plus any deferred minors.
- [ ] Dispatch independent read-only QA against the exact candidate SHA. Use isolated temporary state and a scratch project; never repoint the installed plugin. Capture the success and retry matrix in the approved design, including actual agent use of the tool, task/session/question correlation, board-only interaction, hard reload, distinct blocker, and a deterministic pre-enqueue failure at the host delivery boundary. Verify exactly one durable destination message after retry and zero in a second session. Save the recording and a scenario report. Missing GUI access is not a pass.
- [ ] On rejection, reproduce, fix, re-run test and code-review gates, and re-run QA. Record verdict and evidence path. Submit only on QA APPROVE, with commits, test count, review verdict, QA evidence, and any human cutover steps.
