# Ledger Compaction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cold-load a persisted project representing 10,000 events in under 100 ms without changing plan statuses.

**Architecture:** Seed the existing replay reducer with completed-plan checkpoints. Store archived event prefixes separately from active records, and publish compacted records only after archive writes succeed.

**Tech Stack:** Node.js, node:test, DSH storage domains, Zod.

## Global Constraints

Normal board loads must not read or replay the archive. Active plans retain their existing event histories and transition rules; the existing note cap remains in place. Read legacy project records without requiring checkpoints. This change does not add a historical archive browser.

---

### Task 1: Checkpoint-aware replay

**Files:** `src/ledger.mjs`, `tests/unit/ledger.test.mjs`.

**Interfaces:** Extend `fold(events, checkpoints = [])` with an array of `{ planId, state }` entries. Preserve `fold(events)` for existing callers. Keep sequence allocation independent of retained event count.

- [ ] Add a fixture with an agent claim, submit, and human approval. Seed replay with the resulting state, apply a human reopen, and assert deep equality with replaying the full history (exclude archived timeline entries from the comparison). Also verify the input checkpoint is not mutated.
- [ ] Run `node --test tests/unit/ledger.test.mjs`; expect the seeded replay comparison to fail before implementation.
- [ ] Initialize replay with `const states = new Map(checkpoints.map(({ planId, state }) => [planId, state]))`. Keep the existing reducer rules. Extend `applyCommand` via optional context properties `checkpoints` and `sequenceFloor`; use the same checkpoints for both folds and allocate the event sequence with `Math.max(lastSeq(list), ctx.sequenceFloor ?? 0) + 1`.
- [ ] Run `node --test tests/unit/ledger.test.mjs` and commit only ledger changes and tests.

### Task 2: Persist and consume checkpoints and archives

**Files:** `src/domain.mjs`, `src/store.mjs`, `src/service.mjs`, `index.mjs`, `tests/unit/service.test.mjs`, `tests/host/boot.test.mjs`.

**Interfaces:** Add optional `checkpoints` and `sequenceFloor` to `ProjectRecord`, and an `archives` table storing events keyed by a deterministic encoding of `[projectId, planId, seq]`. Pass the archive table from the storage adapter through the Host entry point to the service.

- [ ] Test that a completed plan with a long history shrinks its active record, retains its recent timeline, keeps its status across service restart, and can reopen. Wrap the archive table with a read spy and a write failure injector; assert zero reads on normal load and unchanged active data after failure. Retry and compare archived keys and events for uniqueness.
- [ ] Run `node --test tests/unit/service.test.mjs`; expect the compaction assertions to fail on legacy-only storage.
- [ ] Add the optional checkpoint fields and archive schema; use the existing domain compatibility conventions and verify that existing on-disk v1 data opens without rewriting it at startup. For completed plans, compact only an ordered prefix, keeping the most recent timeline window in the active events. Fold the removed prefix on top of the previous checkpoint, retain its state fields but not its removed events, and update the high-water mark. For each removed event call `await archives.put(JSON.stringify([projectId, event.planId, event.seq]), event)` before `await table.put(projectId, next)`. Run both writes inside the existing per-project serialization. Keep note capping on retained events, not on the archive prefix.
- [ ] Audit all replay and sequence call sites, including `viewOf`, command validation, feedback, session lifecycle, removed-plan reconciliation, and project timeline. Feed checkpoint state into each replay; use the high-water mark in every event allocator. Ensure overlapping retained timeline entries are not replayed twice.
- [ ] Run `node --test tests/unit/service.test.mjs tests/unit/store.test.mjs tests/host/boot.test.mjs` and `npm run check`; commit the persistence changes after passing tests.

### Task 3: Verify cold-load performance and parity

**Files:** `tests/host/ledger-compaction.test.mjs`, `README.md`.

- [ ] Build a deterministic persisted fixture with 10,000 events distributed across completed and active plans. Compare every plan status before compaction and after reopening the storage domain. Record counts for both retained and archived events; assert their sum equals 10,000 with note capping disabled for the fixture.
- [ ] Use `performance.now()` immediately before opening the persisted domain in a fresh service instance and again after the first board view resolves. Exclude fixture setup; include storage open, record loading, and view derivation. Confirm archive payloads are not read during that interval. Run `node --test tests/host/ledger-compaction.test.mjs` and record Node version, fixture mix, and measured times. Verify the <100 ms acceptance target independently from the correctness checks, which should not depend on CI timing.
- [ ] Document archive retention and normal-load behavior in the README. Run `npm test`, `npm run check`, and `git diff --check`; commit the benchmark and docs. Submit P2.2 for human review only after the benchmark and status parity are verified.
