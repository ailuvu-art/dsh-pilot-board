# Immutable Revisions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver claim-bound spec/plan submission and immutable retrieval by revision ID across restart.

**Architecture:** Add a per-record revision table to the active domain and separate revision writes from task history. Gate writes in the existing project serializer and expose retrieval through host HTTP.

**Tech Stack:** Node ≥ 22, ESM, node:test, DSH storage domain, Zod.

## Global Constraints

No profile changes. Use the M3.1 worktree based on M2.2. Preserve valid Markdown byte-for-byte as a JS string. No decisions, GUI, or update/delete routes.

### Task 1: Persistence and service

**Files:** `src/domain.mjs`, `src/store.mjs`, `src/service.mjs`, `index.mjs`, `tests/unit/service.test.mjs`.

**Interfaces:** `submitRevision(caller, { type, content }) → Promise<Revision>`; `getRevision({ projectId, revisionId }) → Revision`; `Revision = { id, projectId, taskId, type, author, content }`.

- [ ] Add service fixture tests: assert trusted author, exact multiline content, immutable independent IDs, wrong session/blocked/released claim rejection, invalid inputs, concurrent writes and write failure. Assert `deepEqual(service.getRevision({ projectId, revisionId: first.id }), first)` after writing the second revision.
- [ ] Run `node --test tests/unit/service.test.mjs`; expect new tests to fail on missing revision methods.
- [ ] Wire `domain.table('revisions')` through `fromDomain` and Host startup into the service. Define the Zod row schema with six fields above. Under `serialize(projectId, ...)`, obtain task via `ownTaskOf(view, sessionId)`, require its status is `in_progress`, validate `type === 'spec' || type === 'plan'` and `typeof content === 'string' && content.trim() !== ''`, mint a UUID, and persist `await revisions.put(id, row)` before returning a clone. Guard against ever replacing a row on ID collision. On reads validate canonical UUID, check `row?.projectId === projectId`, and return a clone or a 404 `RoadmapError`.
- [ ] Rerun the service tests and storage/boot tests; expect green. Commit service, schema, host wiring and tests together.

### Task 2: Tool, HTTP and restart integration

**Files:** `src/tools.mjs`, `src/api.mjs`, `tests/unit/tools.test.mjs`, `tests/host/revisions.test.mjs`, `README.md`.

- [ ] Add failing tool and HTTP integration tests: register `roadmap_submit_revision`, invoke it with trusted session/cwd, record the three distinct returned IDs, and compare exact rows from `GET /projects/:projectId/revisions/:revisionId` under the existing API prefix. Before posting plan v2 capture the GET result for plan v1; assert full equality before/after and after a fresh disposable process reopens the same durable DSH storage domain. Check malformed/unknown IDs, mismatched project and unsupported HTTP verbs. The fresh process must not reuse a Map or handler instance.
- [ ] Run `node --test tests/unit/tools.test.mjs tests/host/revisions.test.mjs`; expect missing tool/route failures.
- [ ] Register the tool alongside other claimed-task tools, accepting only `type` and `content`, forwarding trusted `caller` and returning the complete stored revision including ID in tool output. Add the GET branch using `sendJson(res, 200, service.getRevision({ projectId, revisionId }))` inside the existing authorization/error wrapper. Document tool inputs, return schema, read route and immutability in the README.
- [ ] Run `npm run check` and `npm test`; expect green. Commit tool/API, docs and integration tests, and record counts at the code gate.
- [ ] Review the whole branch from `git merge-base main HEAD`, fix Critical/Important issues and record the verdict. Ask independent QA to verify the written acceptance scenarios against the tested commit and persist its evidence report under `/tmp`. Record verdict; submit only after APPROVE.
