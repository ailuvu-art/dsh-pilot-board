# Durable Roadmap Questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist task questions and route each reply only to its originating session without duplicate delivery.

**Architecture:** Keep exchanges on the project record independently of task-event compaction. Serialize durable transitions through the service and put DSH session resolution and durable message observation behind a port. The agent tool and HTTP routes use that service.

**Tech Stack:** Node ESM, node:test, DSH storage-domain, sessionController and sessionQuery.

## Global Constraints

- M2.2 owns GUI changes; do not change the active profile or installed plugin.
- Never automatically resend on startup; never resend an uncertain delivery.
- Only submit after independent review and QA; note each gate.

### Task 1: Persistent exchanges and state machine

**Files:** `src/questions.mjs` (new), `src/domain.mjs`, `src/store.mjs`, `src/service.mjs`, `tests/unit/questions.test.mjs` (new).

**Interfaces:** Service `askQuestion(op, { text })`, `listQuestions(op)`, `replyQuestion(op, { questionId, text })`, `retryQuestion(op, { questionId })`. Exchange `{ id, taskId, sessionId, text, at, reply: null | { text, messageId, status, reason } }`. Port `prepare(sessionId)` returns a sender or known failure; `hasMessage(sessionId, messageId)` is positive only for durable evidence.

- [ ] Add service tests establishing trusted claim attribution, immutable reply, same-text replay, parallel duplicate requests, confirmed failure/retry and uncertain no-resend. Use an instrumented port and a restarted service against the same table.
- [ ] Run `node --test tests/unit/questions.test.mjs`; confirm new cases fail before implementing.
- [ ] Add optional `questions` to the persisted project schema and ensure existing writes preserve it. Under the project write lock, derive ownership, create IDs, and persist reply intent before calling the sender. Persist `failed` for known pre-send failures only; once sending is possible, reconcile by stable ID and otherwise persist `uncertain`. A surviving in-progress attempt also reconciles before doing anything else. Scope every lookup by project; never accept destination input from HTTP.
- [ ] Run `node --test tests/unit/questions.test.mjs`; commit the state machine and tests.

### Task 2: Host port and public surfaces

**Files:** `src/lifecycle.mjs` or `src/question-delivery.mjs` (new), `index.mjs`, `src/tools.mjs`, `src/api.mjs`, `tests/unit/tools.test.mjs`, `tests/host/api.test.mjs`, `tests/host/questions.test.mjs` (new).

- [ ] Add failing tests for `roadmap_ask({text})` with authenticated execution metadata and HTTP list/reply/retry, following the existing route and tool conventions. Include an isolated host integration for two sessions, durable message identity and restart, confirmed failure with repeat retry, and restart after destination commit but before success persistence.
- [ ] Run `node --test tests/unit/tools.test.mjs tests/host/api.test.mjs tests/host/questions.test.mjs`; confirm new scenarios fail for missing functionality.
- [ ] Resolve the recorded session through installed DSH APIs, reject archived/unavailable targets before sending, enqueue an ordinary follow-up with the persisted ID, and confirm that ID from durable destination history. Guard optional DSH services. Wire the tool and HTTP adapter without acquiring another session's authority or modifying GUI code.
- [ ] Rerun focused tests, then `npm run check` and `npm test`; record the count and commit. Record the code gate, request branch-wide code review, fix/re-review any Critical or Important issues, then dispatch independent QA with the approved spec and test setup. Record QA evidence before submitting.
