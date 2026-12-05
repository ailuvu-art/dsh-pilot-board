# Pilot milestone in the Running column — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each active milestone pilot as one card in the Kanban Running column, with a status block for input, blocked and stopped pilots. After the merge, archive the pilot session and record the teardown of each item, with Retry and Dismiss for anything kept.

**Architecture:** The core merge pipeline returns a structured `cleanup` result. The core sessions port gains `archive`. The pilot feature adds a `cleanup.mjs` module (record, retry, dismiss) plus two routes. On the client, `kanbanModel` emits `pilotCards` instead of `pilotGroups`, a new fragment `658-pilot-running-card.js` renders the card, and `KanbanColumn` lists the cards first in Running.

**Tech Stack:** Node ESM (`.mjs`), `node:test`, plain JS client fragments concatenated by `scripts/build.mjs` into `client.js`, and a React `h()` element factory.

Spec: `docs/superpowers/specs/2026-12-04-pilot-running-card-design.md`. Mockup: `docs/superpowers/mockups/2026-12-04-pilot-running-card.html`.

## Global Constraints

- Follow ARCHITECTURE.md and AGENTS.md. A feature imports only core and its own folder. Feature service logic writes only inside `kernel.serialize`.
- No source file may exceed **600 lines**. `client/635-kanban-board.js` is at 598 lines now, so its net growth must be **≤ 2 lines**.
- Never edit `client.js` by hand. Run `npm run build` after changing client fragments.
- English copy goes in `client/105-copy-pilot.js`, read through `t(key, params)`.
- Cleanup never forces anything. Worktrees are removed with `git worktree remove` (no `--force`). A branch is deleted only when its tip is contained in the base branch. A session is archived with `archiveSession(id)` and **without** `stopActivity`.
- Any failure while recording cleanup is logged and **never** undoes the merge or the done tasks.
- Use new test files per feature. Do not append to the large shared test files.
- Commit after each task, on the pilot or task branch. Never commit on `main`.

## Roadmap mapping

| Plan tasks | Roadmap task |
|---|---|
| 1–4 | M15.1 Structured cleanup, session archive and cleanup record |
| 5 | M15.2 Retry and dismiss cleanup |
| 6–7 | M15.3 Milestone card in Running |
| 8 | M15.4 Docs and live QA |

## File map

| File | Responsibility |
|---|---|
| `src/core/integrate.mjs` (modify) | Merge result carries `cleanup: { worktree, branch }` |
| `src/core/lifecycle.mjs` (modify) | Sessions port `archive(sessionId)` |
| `src/features/pilot/errors.mjs` (modify) | `pilot-cleanup-not-needed` (409) |
| `src/features/pilot/schema.mjs` (modify) | Optional `cleanup` on the pilot row |
| `src/features/pilot/model.mjs` (modify) | `cleanupKept`, `cleanupSummary`, `applyCleanup`, `expectCleanupNeeded`, `applyCleanupDismiss` |
| `src/features/pilot/cleanup.mjs` (create) | `createPilotCleanup` → `pilotRecordCleanup`, `pilotRetryCleanup`, `pilotDismissCleanup` |
| `src/features/pilot/service.mjs` (modify, +2 lines) | Spread `createPilotCleanup(...)` into the service |
| `src/features/pilot/merge.mjs` (modify) | Record cleanup after a merged result |
| `src/features/pilot/routes.mjs` (modify) | `POST /pilot/runs/:pilotId/cleanup` and `/cleanup/dismiss` |
| `client/622-kanban-pilot-groups.js` (rewrite) | `kanbanModel` → `pilotCards` |
| `client/658-pilot-running-card.js` (create) | Card, status block, expansion memory, actions hook, merge notices |
| `client/620-kanban.js` (modify) | `KanbanColumn` renders `pilotCards` first |
| `client/635-kanban-board.js` (modify, net +1) | Wire the hook and pass the cards; drop `PilotMilestoneGroups` |
| `client/657-pilot-milestones.js` (delete) | Replaced |
| `client/498-pilot-milestones-styles.js` (rewrite) | Card styles (keeps the `PILOT_MILESTONES_CSS` const name) |
| `client/105-copy-pilot.js` (modify) | `pilot.card.*`, `pilot.cleanup.*` |
| `client/950-render.js` (modify) | Test hooks |
| `tests/unit/core-integrate-cleanup.test.mjs` (create) | Structured cleanup |
| `tests/unit/pilot-cleanup-port.test.mjs` (create) | `archive` port |
| `tests/unit/pilot-cleanup-model.test.mjs` (create) | Model and schema |
| `tests/host/pilot-cleanup.test.mjs` (create) | Record, retry and dismiss on a real repo, plus routes |
| `tests/unit/pilot-running-card-client.test.mjs` (create) | Model placement, status, card, column |
| `tests/unit/compact-pilot-milestones.test.mjs` (delete) | Replaced by the test above |
| `docs/features/pilot.md` (modify) | Board section, routes, error |

---

### Task 1: Structured cleanup result in the core merge pipeline

**Files:**
- Modify: `src/core/integrate.mjs` (the `taskTip === null` already-merged return, and everything from `const summary = already ? …` to the end of `runMergePipeline`)
- Test: `tests/unit/core-integrate-cleanup.test.mjs`

**Interfaces:**
- Produces: `runMergePipeline(...)` results with outcome `merged` or `already-merged` now include
  `cleanup: { worktree: { state: 'removed'|'kept'|'absent', path: string|null, message?: string }, branch: { state: 'removed'|'kept', name: string, message?: string } }`.
  The existing fields (`notes`, `detail`, `text`, …) do not change.

- [ ] **Step 1: Write the failing test**

```js
// tests/unit/core-integrate-cleanup.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runMergePipeline } from '../../src/core/integrate.mjs'

/** A repository where the pilot tip is already in main, so the pipeline goes straight to cleanup. */
function fakeGit({ tree = '/wt', removeWorktree, deleteBranch }) {
  return {
    mainWorktreeRoot: () => '/repo',
    worktreeStatus: async path => ({ exists: true, branch: path === '/repo' ? 'main' : 'pilot/m1', dirty: [], operation: null }),
    branchHead: async (_root, branch) => branch === 'main' ? 'base-tip' : 'task-tip',
    checkoutMatches: async () => true,
    integrationWorktree: async () => tree,
    commitInBranch: async () => true,
    removeWorktree: removeWorktree ?? (async () => ({ ok: true, message: '' })),
    deleteBranch: deleteBranch ?? (async () => ({ ok: true, message: '' })),
  }
}
const run = git => runMergePipeline({
  project: { commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: '' },
  target: { branch: 'pilot/m1', worktree: '/wt', mergeTitle: 'Merge M1' },
  config: { gitTimeoutMs: 1000, verifyTimeoutMs: 1000 },
  git,
  revalidate: async () => true,
})

test('a clean cleanup reports the worktree and branch removed', async () => {
  const result = await run(fakeGit({}))
  assert.equal(result.outcome, 'already-merged')
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'removed', path: '/wt' },
    branch: { state: 'removed', name: 'pilot/m1' },
  })
})

test('a refused removal is reported as kept with git\'s reason', async () => {
  const result = await run(fakeGit({
    removeWorktree: async () => ({ ok: false, message: "fatal: '/wt' contains modified or untracked files" }),
    deleteBranch: async () => ({ ok: false, message: 'branch is checked out or registration could not be read' }),
  }))
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'kept', path: '/wt', message: "fatal: '/wt' contains modified or untracked files" },
    branch: { state: 'kept', name: 'pilot/m1', message: 'branch is checked out or registration could not be read' },
  })
  assert.match(result.detail, /Kept worktree \/wt/)
})

test('a target without a worktree reports it absent', async () => {
  const result = await run(fakeGit({ tree: null }))
  assert.deepEqual(result.cleanup.worktree, { state: 'absent', path: '/wt' })
  assert.equal(result.cleanup.branch.state, 'removed')
})

test('cleanup that stops early reports both items kept with the reason', async () => {
  const result = await run(fakeGit({ removeWorktree: async () => { throw new Error('git timed out') } }))
  assert.equal(result.outcome, 'already-merged')
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'kept', path: '/wt', message: 'Cleanup stopped: git timed out' },
    branch: { state: 'kept', name: 'pilot/m1', message: 'Cleanup stopped: git timed out' },
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/unit/core-integrate-cleanup.test.mjs`
Expected: FAIL. `result.cleanup` is `undefined`.

- [ ] **Step 3: Implement**

In `src/core/integrate.mjs`, change the already-merged recovery return (inside `if (taskTip === null) { … }`) to:

```js
      return { outcome: 'already-merged', base, commit: prior.commit, notes: ['Already merged earlier; nothing else to clean up.'],
        cleanup: { worktree: { state: 'absent', path: worktree || null }, branch: { state: 'removed', name: branch } } }
```

Replace everything from `const summary = already ? …` to the end of the function with:

```js
  const summary = already ? `${branch} was already in ${base}.` : `Merged ${branch} into ${base} as ${String(commit).slice(0, 7)}.`
  if (!(await onVerifiedMerge({ commit, summary, notes: [...notes], already }))) return { outcome: 'halted' }
  // Per-item cleanup state for callers that must show what was left behind.
  const NOT_RUN = 'Cleanup did not run.'
  const cleanup = {
    worktree: tree === null ? { state: 'absent', path: worktree || null } : { state: 'kept', path: worktree, message: NOT_RUN },
    branch: { state: 'kept', name: branch, message: NOT_RUN },
  }
  const result = { outcome: already ? 'already-merged' : 'merged', base, commit, notes, text: summary, verificationPending: false, cleanup }
  if (checkoutRepairRequired) {
    for (const item of Object.values(cleanup)) if (item.message === NOT_RUN) item.message = 'Skipped: the base checkout needs repair.'
    return result
  }
  try {
    step('cleanup')
    if (!(await baseMatches(commit)) || !(await taskMatches()) || !(await git.commitInBranch(root, taskTip, base, gitOptions))) {
      throw new Error('The base or task checkout changed after merge.')
    }
    if (tree !== null) {
      const removed = await git.removeWorktree(root, tree, gitOptions)
      notes.push(removed.ok ? `Removed worktree ${worktree}.` : `Kept worktree ${worktree}: ${removed.message}`)
      cleanup.worktree = removed.ok ? { state: 'removed', path: worktree } : { state: 'kept', path: worktree, message: removed.message }
    }
    const deleted = await git.deleteBranch(root, branch, { ...gitOptions, commonDir: project.commonDir, baseBranch: base, baseTip: commit, taskTip })
    notes.push(deleted.ok ? `Deleted branch ${branch}.` : `Kept branch ${branch}: ${deleted.message}`)
    cleanup.branch = deleted.ok ? { state: 'removed', name: branch } : { state: 'kept', name: branch, message: deleted.message }
  } catch (error) {
    const message = `Cleanup stopped: ${String(error?.message ?? error)}`
    notes.push(message)
    for (const item of Object.values(cleanup)) if (item.message === NOT_RUN) item.message = message
  }
  return { ...result, detail: notes.join('\n') }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/unit/core-integrate-cleanup.test.mjs tests/unit/core-integrate.test.mjs tests/host/integrate.test.mjs tests/host/git-integrate.test.mjs tests/host/pilot-merge.test.mjs`
Expected: all PASS. Task integration is unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/core/integrate.mjs tests/unit/core-integrate-cleanup.test.mjs
git commit -m "feat(core): report per-item cleanup from the merge pipeline"
```

---

### Task 2: Session archive on the sessions port

**Files:**
- Modify: `src/core/lifecycle.mjs` (`createSessionsPort`, next to `cancel`)
- Test: `tests/unit/pilot-cleanup-port.test.mjs`

**Interfaces:**
- Produces: `sessionsPort.archive(sessionId: string): Promise<{ ok: boolean, message: string }>`. It never throws.

- [ ] **Step 1: Write the failing test**

```js
// tests/unit/pilot-cleanup-port.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSessionsPort } from '../../src/core/lifecycle.mjs'

const port = registry => createSessionsPort({ get: name => (name === 'workspaceRegistry' ? registry : undefined) }, { tracker: { isBusy: () => false }, deliver: async () => ({ ok: true }), cwdOf: async () => null })

test('archive asks the workspace registry without stopping running work', async () => {
  const calls = []
  const result = await port({ archiveSession: async (...args) => { calls.push(args) } }).archive('s1')
  assert.deepEqual(result, { ok: true, message: '' })
  assert.deepEqual(calls, [['s1']])
})

test('a refused archive is reported, not thrown', async () => {
  const result = await port({ archiveSession: async () => { throw new Error('Session s1 is active: turn') } }).archive('s1')
  assert.deepEqual(result, { ok: false, message: 'Session s1 is active: turn' })
})

test('a Host without the registry reports archiving as unavailable', async () => {
  const result = await port(undefined).archive('s1')
  assert.equal(result.ok, false)
  assert.match(result.message, /cannot archive sessions/)
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/unit/pilot-cleanup-port.test.mjs`
Expected: FAIL with `archive is not a function`.

- [ ] **Step 3: Implement**

In `createSessionsPort`, after the `cancel` method:

```js
    /**
     * Archive a session the board created (pilot teardown). Never stops running
     * work: a busy session is refused by the registry and reported, not thrown.
     */
    async archive(sessionId) {
      const registry = ctx.get?.('workspaceRegistry')
      if (typeof registry?.archiveSession !== 'function') return { ok: false, message: 'The workspace registry cannot archive sessions on this Host.' }
      try {
        await registry.archiveSession(sessionId)
        return { ok: true, message: '' }
      } catch (error) {
        return { ok: false, message: String(error?.message ?? error) }
      }
    },
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/unit/pilot-cleanup-port.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/lifecycle.mjs tests/unit/pilot-cleanup-port.test.mjs
git commit -m "feat(core): archive a session through the sessions port"
```

---

### Task 3: Cleanup record in the pilot model, schema and errors

**Files:**
- Modify: `src/features/pilot/errors.mjs`, `src/features/pilot/schema.mjs`, `src/features/pilot/model.mjs`
- Test: `tests/unit/pilot-cleanup-model.test.mjs`

**Interfaces:**
- Produces (from `model.mjs`):
  - `CLEANUP_ITEMS = ['worktree', 'branch', 'session']`
  - `cleanupKept(cleanup): string[]` — the names whose `state === 'kept'`
  - `cleanupSummary(cleanup): string` — for example `'Cleanup: worktree removed, branch deleted, session archived'`
  - `applyCleanup(row, { worktree, branch, session }, at, actor = 'system'): row` — only in `done`; sets `row.cleanup = { worktree, branch, session, at, dismissedAt: null }`
  - `expectCleanupNeeded(row): void` — throws `pilot-wrong-phase` or `pilot-cleanup-not-needed`
  - `applyCleanupDismiss(row, _input, at): row`
- The pilot row gains optional `cleanup: { worktree: { state, path, message? }, branch: { state, name, message? }, session: { state, id, message? }, at, dismissedAt } | null`.

- [ ] **Step 1: Write the failing test**

```js
// tests/unit/pilot-cleanup-model.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as m from '../../src/features/pilot/model.mjs'
import { errors } from '../../src/features/pilot/errors.mjs'
import { pilotRowParser } from '../../src/features/pilot/schema.mjs'

const items = {
  worktree: { state: 'kept', path: '/wt', message: 'contains untracked files' },
  branch: { state: 'removed', name: 'pilot/m1' },
  session: { state: 'removed', id: 's1' },
}
const doneRow = () => ({ id: 'p1', phase: 'done', history: [], cleanup: null })

test('the error code is a 409', () => {
  assert.equal(errors['pilot-cleanup-not-needed'], 409)
})

test('applyCleanup records items on a done pilot without changing its phase', () => {
  const row = m.applyCleanup(doneRow(), items, 50)
  assert.equal(row.phase, 'done')
  assert.deepEqual(row.cleanup, { ...items, at: 50, dismissedAt: null })
  assert.deepEqual(row.history.at(-1), { phase: 'done', actor: 'system', text: 'Cleanup: worktree kept, branch deleted, session archived', at: 50 })
  assert.deepEqual(m.cleanupKept(row.cleanup), ['worktree'])
})

test('applyCleanup is refused outside done', () => {
  for (const phase of ['implementing', 'merging', 'aborted']) {
    assert.throws(() => m.applyCleanup({ ...doneRow(), phase }, items, 1), { code: 'pilot-wrong-phase' })
  }
})

test('dismiss marks the record and needs something kept', () => {
  const recorded = m.applyCleanup(doneRow(), items, 50)
  const dismissed = m.applyCleanupDismiss(recorded, {}, 60)
  assert.equal(dismissed.cleanup.dismissedAt, 60)
  assert.equal(dismissed.phase, 'done')
  assert.throws(() => m.applyCleanupDismiss(dismissed, {}, 70), { code: 'pilot-cleanup-not-needed' })
  const clean = m.applyCleanup(doneRow(), { ...items, worktree: { state: 'removed', path: '/wt' } }, 50)
  assert.throws(() => m.expectCleanupNeeded(clean), { code: 'pilot-cleanup-not-needed' })
  assert.throws(() => m.expectCleanupNeeded(doneRow()), { code: 'pilot-cleanup-not-needed' })
  assert.throws(() => m.expectCleanupNeeded({ ...recorded, phase: 'aborted' }), { code: 'pilot-wrong-phase' })
})

test('the stored row accepts a cleanup record, and old rows without one', { skip: pilotRowParser() === undefined }, () => {
  const parse = pilotRowParser()
  const base = {
    id: 'p1', projectId: 'proj', milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1'], sessionId: 's1', goalId: null,
    branch: 'pilot/m1', worktree: '/wt', phase: 'done', resumePhase: null, blockerReason: null, draftSpec: null, pendingQuestion: null,
    revisions: [], reviews: [], qaRuns: [], decisions: [], taskProgress: {}, lastMerge: null, superpowers: false, history: [], createdAt: 1, updatedAt: 1,
  }
  assert.equal(parse(base).cleanup, undefined)
  assert.deepEqual(parse({ ...base, cleanup: { ...items, at: 2, dismissedAt: null } }).cleanup, { ...items, at: 2, dismissedAt: null })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/unit/pilot-cleanup-model.test.mjs`
Expected: FAIL. `m.applyCleanup is not a function`, and the error code is undefined.

- [ ] **Step 3: Implement**

`src/features/pilot/errors.mjs`: add `'pilot-cleanup-not-needed': 409,` after `'pilot-skills-install-failed': 502,`.

`src/features/pilot/schema.mjs`, inside `pilotRowSchema` before `return z.object({`:

```js
  const cleanupState = z.enum(['removed', 'kept', 'absent'])
  const cleanupRecord = z.object({
    worktree: z.object({ state: cleanupState, path: z.string().nullable(), message: z.string().optional() }),
    branch: z.object({ state: cleanupState, name: z.string(), message: z.string().optional() }),
    session: z.object({ state: cleanupState, id: z.string(), message: z.string().optional() }),
    at: z.number().int(),
    dismissedAt: z.number().int().nullable(),
  })
```

and in the returned row object, after `lastMerge: mergeOutcome.nullable(),`:

```js
    cleanup: cleanupRecord.nullable().optional(),
```

`src/features/pilot/model.mjs`: append

```js
/** What a pilot's teardown touches, in the order it reports them. */
export const CLEANUP_ITEMS = ['worktree', 'branch', 'session']
const CLEANUP_WORDS = {
  worktree: { removed: 'worktree removed', kept: 'worktree kept', absent: 'no worktree' },
  branch: { removed: 'branch deleted', kept: 'branch kept', absent: 'no branch' },
  session: { removed: 'session archived', kept: 'session kept', absent: 'no session' },
}

export const cleanupKept = cleanup => CLEANUP_ITEMS.filter(name => cleanup?.[name]?.state === 'kept')

export function cleanupSummary(cleanup) {
  return `Cleanup: ${CLEANUP_ITEMS.map(name => CLEANUP_WORDS[name][cleanup?.[name]?.state] ?? `${name} unknown`).join(', ')}`
}

/** Record the teardown of a merged pilot. The phase stays `done`. */
export function applyCleanup(row, { worktree, branch, session }, at, actor = 'system') {
  expectPhase(row, ['done'], 'recording cleanup')
  const cleanup = { worktree, branch, session, at, dismissedAt: null }
  return change(row, 'done', actor, cleanupSummary(cleanup), at, { cleanup })
}

/** Retry and dismiss apply only to a done pilot that kept something not yet dismissed. */
export function expectCleanupNeeded(row) {
  expectPhase(row, ['done'], 'cleaning up')
  if (!row.cleanup || (row.cleanup.dismissedAt ?? null) !== null || cleanupKept(row.cleanup).length === 0) {
    throw fail('pilot-cleanup-not-needed', 'This pilot has nothing left to clean up.')
  }
}

export function applyCleanupDismiss(row, _input, at) {
  expectCleanupNeeded(row)
  return change(row, 'done', 'human', `Dismissed cleanup of: ${cleanupKept(row.cleanup).join(', ')}`, at, {
    cleanup: { ...row.cleanup, dismissedAt: at },
  })
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/unit/pilot-cleanup-model.test.mjs tests/unit/pilot-model.test.mjs tests/unit/pilot-schema.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/pilot/errors.mjs src/features/pilot/schema.mjs src/features/pilot/model.mjs tests/unit/pilot-cleanup-model.test.mjs
git commit -m "feat(pilot): cleanup record on the pilot row"
```

---

### Task 4: Record cleanup after a merge (archive the session)

**Files:**
- Create: `src/features/pilot/cleanup.mjs`
- Modify: `src/features/pilot/service.mjs` (import plus one spread line in the returned object, net +2 lines; must stay ≤ 600)
- Modify: `src/features/pilot/merge.mjs`
- Test: `tests/host/pilot-cleanup.test.mjs`

**Interfaces:**
- Consumes: `result.cleanup` (Task 1), `pilotPorts.sessions.archive` (Task 2), `applyCleanup` / `expectCleanupNeeded` / `applyCleanupDismiss` / `cleanupKept` / `expectPhase` (Task 3).
- Produces on the service:
  - `pilotRecordCleanup({ pilotId, cleanup: { worktree, branch } }): Promise<row>`
  - `pilotRetryCleanup({ pilotId }): Promise<row>` (implemented in this task, tested in Task 5)
  - `pilotDismissCleanup({ pilotId }): Promise<row>` (same)

- [ ] **Step 1: Write the failing host test**

```js
// tests/host/pilot-cleanup.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable, memoryPilotsTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { pilotConfirmationToken } from '../../src/features/pilot/model.mjs'
import { createPilotMerger } from '../../src/features/pilot/merge.mjs'

const exists = path => access(path).then(() => true, () => false)

/** A pilot at its final review on a real repository; `archive` fakes the DSH registry. */
async function fixture(t, { archive = async () => ({ ok: true, message: '' }), untracked = false } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'pilot-cleanup-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const run = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  const git = (...args) => run(cwd, ...args)
  git('init', '-qb', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  await writeFile(join(cwd, 'ROADMAP.md'), '# Roadmap: Demo\n\n## M1: Ship\n\n### M1.1: One\n- Done when: One works\n')
  git('add', '.')
  git('commit', '-qm', 'Base')
  const worktree = join(cwd, '.git', 'pilot-tree')
  const branch = 'pilot/m1-ship'
  git('worktree', 'add', '-qb', branch, worktree)
  await writeFile(join(worktree, 'one'), 'pilot\n')
  run(worktree, 'add', 'one')
  run(worktree, 'commit', '-qm', 'One')
  // Untracked files do not block the merge, but `git worktree remove` refuses them.
  if (untracked) await writeFile(join(worktree, 'scratch.txt'), 'notes\n')
  const config = resolveConfig({})
  const pilots = memoryPilotsTable()
  const archived = []
  const service = createRoadmapService({ table: memoryTable(), pilots, config, pilotPorts: {
    goals: { pause() {}, resume() {}, complete() {} },
    sessions: { deliver: async () => ({ ok: true }), archive: async id => { archived.push(id); return archive(id) } },
  } })
  const { view } = await service.status({ sessionId: 'observer', cwd })
  const { projectId } = view.project
  const row = await service.pilotCreateRow({ projectId, milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1'], sessionId: 'pilot-session', goalId: 'goal', branch, worktree })
  const pilot = { ...row, phase: 'awaiting_review', qaRuns: [{ commit: run(worktree, 'rev-parse', 'HEAD'), verdict: 'approve', summary: 'Pass', subagentSessionId: null, reportIds: [], at: row.updatedAt }] }
  await pilots.put(pilot)
  const project = service.pilotProject(projectId)
  const merger = createPilotMerger({ service, config })
  const merge = async () => {
    await merger.begin({ pilotId: pilot.id, confirmation: pilotConfirmationToken(project, pilot) })
    await merger.settledAll()
    return service.pilotGetById(pilot.id)
  }
  return { cwd, git, run, service, pilot, worktree, branch, archived, merge }
}

test('a clean merge removes the worktree and branch, archives the session and records it', async t => {
  const f = await fixture(t)
  const done = await f.merge()
  assert.equal(done.phase, 'done')
  assert.deepEqual(done.cleanup, {
    worktree: { state: 'removed', path: f.worktree },
    branch: { state: 'removed', name: f.branch },
    session: { state: 'removed', id: 'pilot-session' },
    at: done.cleanup.at,
    dismissedAt: null,
  })
  assert.deepEqual(f.archived, ['pilot-session'])
  assert.equal(done.history.at(-1).text, 'Cleanup: worktree removed, branch deleted, session archived')
  assert.equal(await exists(f.worktree), false)
  assert.equal(f.git('branch', '--list', f.branch), '')
})

test('a worktree with untracked files is kept with git\'s reason, and so is its checked-out branch', async t => {
  const f = await fixture(t, { untracked: true })
  const done = await f.merge()
  assert.equal(done.phase, 'done')
  assert.equal(done.cleanup.worktree.state, 'kept')
  assert.match(done.cleanup.worktree.message, /untracked|modified/)
  assert.equal(done.cleanup.branch.state, 'kept')
  assert.equal(done.cleanup.session.state, 'removed')
  assert.equal(await exists(join(f.worktree, 'scratch.txt')), true)
})

test('a busy session is kept and never stopped', async t => {
  const f = await fixture(t, { archive: async () => ({ ok: false, message: 'Session pilot-session is active: turn' }) })
  const done = await f.merge()
  assert.deepEqual(done.cleanup.session, { state: 'kept', id: 'pilot-session', message: 'Session pilot-session is active: turn' })
  assert.equal(done.cleanup.worktree.state, 'removed')
})

test('recording cleanup is refused outside done and changes nothing', async t => {
  const f = await fixture(t)
  await assert.rejects(f.service.pilotRecordCleanup({ pilotId: f.pilot.id, cleanup: {} }), { code: 'pilot-wrong-phase' })
  assert.deepEqual(f.archived, [])
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/host/pilot-cleanup.test.mjs`
Expected: FAIL. `done.cleanup` is `undefined`, and `pilotRecordCleanup is not a function`.

- [ ] **Step 3: Create `src/features/pilot/cleanup.mjs`**

```js
import * as gitModule from '../../core/git.mjs'
import { applyCleanup, applyCleanupDismiss, cleanupKept, expectCleanupNeeded, expectPhase } from './model.mjs'

const messageOf = error => String(error?.message ?? error)

/**
 * Teardown of a merged pilot (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md §4):
 * record what the merge pipeline and the session archive left, then retry or
 * dismiss only those items. Nothing here forces: Git refuses dirty trees and
 * unmerged branches, and the registry refuses a busy session.
 */
export function createPilotCleanup({ kernel, requirePilot, saveRow, pilotPorts, pilotProject, git = gitModule, gitTimeoutMs = 5000 }) {
  const gitOptions = { timeoutMs: gitTimeoutMs }

  /** Archive outside `kernel.serialize`: the archive event re-enters the service (releaseSession). */
  async function archiveSession(id) {
    const archive = pilotPorts.sessions?.archive
    if (typeof archive !== 'function') return { state: 'kept', id, message: 'Session archiving is unavailable on this Host.' }
    try {
      const result = await archive(id)
      return result?.ok === true ? { state: 'removed', id } : { state: 'kept', id, message: String(result?.message || 'The session could not be archived.') }
    } catch (error) {
      return { state: 'kept', id, message: messageOf(error) }
    }
  }

  async function retryWorktree(root, project, row, item) {
    try {
      const tree = await git.integrationWorktree(root, item.path, project.commonDir, row.branch, gitOptions)
      if (tree === null) return { state: 'removed', path: item.path }
      if (tree === false) return { ...item, message: `${item.path} is not the registered worktree of ${row.branch}; it was left alone.` }
      const status = await git.worktreeStatus(tree, gitOptions)
      if (status.operation !== null) return { ...item, message: `A ${status.operation} is in progress.` }
      if (status.dirty.length > 0) return { ...item, message: `It has uncommitted changes: ${status.dirty.slice(0, 10).join(', ')}` }
      const removed = await git.removeWorktree(root, tree, gitOptions)
      return removed.ok ? { state: 'removed', path: item.path } : { ...item, message: removed.message }
    } catch (error) {
      return { ...item, message: messageOf(error) }
    }
  }

  async function retryBranch(root, project, item) {
    try {
      const head = await git.branchHead(root, item.name, gitOptions)
      if (head === null) return { state: 'removed', name: item.name }
      if (!(await git.commitInBranch(root, head, project.baseBranch, gitOptions))) {
        return { ...item, message: `${item.name} has commits that are not in ${project.baseBranch}; it was kept.` }
      }
      const deleted = await git.deleteBranch(root, item.name, gitOptions)
      return deleted.ok ? { state: 'removed', name: item.name } : { ...item, message: deleted.message }
    } catch (error) {
      return { ...item, message: messageOf(error) }
    }
  }

  /** After a verified merge: archive the session, then record the per-item result. */
  async function pilotRecordCleanup({ pilotId, cleanup }) {
    const row = await requirePilot(pilotId)
    expectPhase(row, ['done'], 'recording cleanup')
    const missing = 'The merge reported no cleanup result.'
    const worktree = cleanup?.worktree ?? { state: 'kept', path: row.worktree, message: missing }
    const branch = cleanup?.branch ?? { state: 'kept', name: row.branch, message: missing }
    const session = await archiveSession(row.sessionId)
    return kernel.serialize(row.projectId, async () =>
      saveRow(applyCleanup(await requirePilot(pilotId), { worktree, branch, session }, kernel.now())))
  }

  /** Retry only the kept items; approving the merge already authorised exactly these names. */
  async function pilotRetryCleanup({ pilotId }) {
    const row = await requirePilot(pilotId)
    expectCleanupNeeded(row)
    kernel.assertNotIntegrating(row.projectId)
    const kept = new Set(cleanupKept(row.cleanup))
    const session = kept.has('session') ? await archiveSession(row.sessionId) : row.cleanup.session
    return kernel.serialize(row.projectId, async () => {
      const current = await requirePilot(pilotId)
      expectCleanupNeeded(current)
      const project = pilotProject(current.projectId)
      const root = git.mainWorktreeRoot(project.commonDir)
      const next = { ...current.cleanup, session }
      const noRoot = 'The repository has no main working tree.'
      if (kept.has('worktree')) next.worktree = root === null ? { ...next.worktree, message: noRoot } : await retryWorktree(root, project, current, next.worktree)
      if (kept.has('branch')) next.branch = root === null ? { ...next.branch, message: noRoot } : await retryBranch(root, project, next.branch)
      return saveRow(applyCleanup(current, next, kernel.now(), 'human'))
    })
  }

  async function pilotDismissCleanup({ pilotId }) {
    const row = await requirePilot(pilotId)
    return kernel.serialize(row.projectId, async () =>
      saveRow(applyCleanupDismiss(await requirePilot(pilotId), {}, kernel.now())))
  }

  return { pilotRecordCleanup, pilotRetryCleanup, pilotDismissCleanup }
}
```

- [ ] **Step 4: Wire it into the service**

In `src/features/pilot/service.mjs`, add after the existing `import { createPilotSkills } from './skills-service.mjs'`:

```js
import { createPilotCleanup } from './cleanup.mjs'
```

and in the returned object, after `...pilotSkills,`:

```js
    ...createPilotCleanup({ kernel, requirePilot, saveRow, pilotPorts, pilotProject, git: deps.git, gitTimeoutMs }),
```

(`deps.git` is `undefined` in production, so `cleanup.mjs` falls back to the core git module.)

- [ ] **Step 5: Record cleanup after the merge**

In `src/features/pilot/merge.mjs`, inside `merge(...)`, replace the code after `const result = await runMergePipeline({ … })` (from `if (finalized) return` to the end of `merge`) with:

```js
    await settle(result)
    // Teardown is reported after the outcome; a failure here never undoes the merge.
    if (result.outcome !== 'merged' && result.outcome !== 'already-merged') return
    try {
      if ((await service.pilotGetById(pilotId)).phase !== 'done') return
      await service.pilotRecordCleanup({ pilotId, cleanup: result.cleanup })
    } catch (error) {
      warn(`pilot ${pilotId} cleanup could not be recorded: ${messageOf(error)}`)
    }
  }

  /** Record the outcome of one pipeline run exactly once (the verified callback may already have). */
  async function settleOutcome(result, { finalized, finish, completeTasks, project }) {
    if (finalized()) return
    if (result.outcome === 'merged' || result.outcome === 'already-merged') {
      // The missing-branch recovery returns before the verified callback: the
      // work is merged, so account for its tasks here.
      const summary = result.text ?? `Already merged into ${project.baseBranch}.`
      const failure = await completeTasks(result.commit, summary, null)
      if (failure !== null) return finish({ outcome: 'blocked', text: failure, commit: result.commit })
      return finish({ outcome: 'merged', text: summary, commit: result.commit })
    }
    return finish(result.outcome === 'halted'
      ? { outcome: 'blocked', text: 'Pilot merge stopped because the board is shutting down.' }
      : result)
  }
```

and, still inside `merge(...)` just before `const result = await runMergePipeline(`, add:

```js
    const settle = result => settleOutcome(result, { finalized: () => finalized, finish, completeTasks, project })
```

`settleOutcome` sits inside `createPilotMerger`, after `merge` and before `return {`. Check that `merge.mjs` passes `node --check src/features/pilot/merge.mjs`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test tests/host/pilot-cleanup.test.mjs tests/host/pilot-merge.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS. The existing `pilot-merge` tests still pass: their sessions port has no `archive`, so the session is recorded as `kept` with "unavailable", which those tests do not assert on.

- [ ] **Step 7: Commit**

```bash
git add src/features/pilot/cleanup.mjs src/features/pilot/service.mjs src/features/pilot/merge.mjs tests/host/pilot-cleanup.test.mjs
git commit -m "feat(pilot): archive the session and record cleanup after the merge"
```

---

### Task 5: Retry and dismiss cleanup routes

**Files:**
- Modify: `src/features/pilot/routes.mjs`
- Test: `tests/host/pilot-cleanup.test.mjs` (append the tests below; this file belongs to the feature)

**Interfaces:**
- Consumes: `service.pilotRetryCleanup`, `service.pilotDismissCleanup` (Task 4).
- Produces: `POST /pilot/runs/:pilotId/cleanup` → `200 { pilot }`, and `POST /pilot/runs/:pilotId/cleanup/dismiss` → `200 { pilot }`.

- [ ] **Step 1: Write the failing tests** (append to `tests/host/pilot-cleanup.test.mjs`)

```js
function api(service) {
  const handle = createApiHandler({ service })
  return async path => {
    const req = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', url: `/pilot/${path}`, headers: { 'content-type': 'application/json' } })
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data) } }
    await handle(req, res)
    return [res.statusCode, res.body]
  }
}

test('retry removes a worktree once it is clean, then the branch, and refuses a second retry', async t => {
  const f = await fixture(t, { untracked: true })
  const kept = await f.merge()
  const post = api(f.service)
  // Still untracked: git refuses again and the reason is kept.
  const [status1, body1] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(status1, 200)
  assert.equal(body1.pilot.cleanup.worktree.state, 'kept')
  assert.equal(body1.pilot.history.at(-1).actor, 'human')
  await rm(join(f.worktree, 'scratch.txt'))
  const [, body2] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(body2.pilot.cleanup.worktree.state, 'removed')
  assert.equal(body2.pilot.cleanup.branch.state, 'removed')
  assert.equal(await exists(f.worktree), false)
  assert.equal(f.git('branch', '--list', f.branch), '')
  assert.equal(kept.cleanup.session.state, 'removed')
  const [status3, body3] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(status3, 409)
  assert.equal(body3.code, 'pilot-cleanup-not-needed')
})

test('retry never deletes a branch with commits that are not in the base', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  await rm(join(f.worktree, 'scratch.txt'))
  await writeFile(join(f.worktree, 'late'), 'late\n')
  f.run(f.worktree, 'add', 'late')
  f.run(f.worktree, 'commit', '-qm', 'Late work')
  // Detach the worktree so only the branch rule decides.
  f.run(f.worktree, 'checkout', '-q', '--detach')
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.branch.state, 'kept')
  assert.match(retried.cleanup.branch.message, /not in main/)
  assert.notEqual(f.git('branch', '--list', f.branch), '')
})

test('retry archives a session that was busy before', async t => {
  let busy = true
  const f = await fixture(t, { archive: async () => (busy ? { ok: false, message: 'busy' } : { ok: true, message: '' }) })
  await f.merge()
  busy = false
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.session.state, 'removed')
  assert.deepEqual(f.archived, ['pilot-session', 'pilot-session'])
})

test('dismiss deletes nothing and ends the cleanup', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  const post = api(f.service)
  const [status, body] = await post(`runs/${f.pilot.id}/cleanup/dismiss`)
  assert.equal(status, 200)
  assert.equal(typeof body.pilot.cleanup.dismissedAt, 'number')
  assert.equal(await exists(f.worktree), true)
  assert.notEqual(f.git('branch', '--list', f.branch), '')
  assert.equal((await post(`runs/${f.pilot.id}/cleanup/dismiss`))[1].code, 'pilot-cleanup-not-needed')
  assert.equal((await post(`runs/${f.pilot.id}/cleanup`))[1].code, 'pilot-cleanup-not-needed')
})

test('retry and dismiss refuse a pilot that is not done', async t => {
  const f = await fixture(t)
  const post = api(f.service)
  for (const path of ['cleanup', 'cleanup/dismiss']) {
    const [status, body] = await post(`runs/${f.pilot.id}/${path}`)
    assert.equal(status, 409)
    assert.equal(body.code, 'pilot-wrong-phase')
  }
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/host/pilot-cleanup.test.mjs`
Expected: the route tests FAIL with 404 (no route). The direct service tests may already pass because Task 4 implemented the service.

- [ ] **Step 3: Add the routes** (in `src/features/pilot/routes.mjs`, after the `abort` route)

```js
  router.post('/pilot/runs/:pilotId/cleanup', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotRetryCleanup({ pilotId: params.pilotId }) })
  })
  router.post('/pilot/runs/:pilotId/cleanup/dismiss', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotDismissCleanup({ pilotId: params.pilotId }) })
  })
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/host/pilot-cleanup.test.mjs tests/host/pilot-routes.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/pilot/routes.mjs tests/host/pilot-cleanup.test.mjs
git commit -m "feat(pilot): retry and dismiss pilot cleanup from the board"
```

---

### Task 6: Kanban model places pilot milestone cards in Running

**Files:**
- Rewrite: `client/622-kanban-pilot-groups.js`
- Create: `client/658-pilot-running-card.js` (helpers only in this task; the component follows in Task 7)
- Modify: `client/950-render.js` (test hooks)
- Delete: `tests/unit/compact-pilot-milestones.test.mjs`
- Test: `tests/unit/pilot-running-card-client.test.mjs`

**Interfaces:**
- Produces:
  - `kanbanModel(view, { query, hidden, pilotRuns })` returns `{ index, columns, totals, chips, cards, shown, total, progress, pilotCards }`. `pilotGroups` is removed.
  - Each `pilotCard` is `{ pilot, id, title, swatch, done, total, rows: card[], matches: string[], provisional: string[], current: card|null, cleanupOnly: boolean }`.
  - `pilotCleanupKept(pilot): string[]`, `pilotCleanupPending(pilot): boolean`, `pilotCardStatus(pilot, t): null | { kind: 'input'|'blocked'|'stopped'|'cleanup', title, why, action, secondary }`.
  - Action ids: `answer`, `review-plan`, `review-merge`, `open`, `resume`, `retry`, `dismiss`.
  - Test hooks: `pilotCardStatus`, `pilotCleanupPending`.

- [ ] **Step 1: Write the failing test**

```js
// tests/unit/pilot-running-card-client.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClient } from '../../scripts/build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = buildClient(root)

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const stubReact = {
  createElement, Fragment: Symbol('Fragment'),
  Component: class { constructor(props) { this.props = props } },
  useCallback: fn => fn, useEffect: () => undefined, useLayoutEffect: () => undefined, useMemo: fn => fn(),
  useRef: value => ({ current: value }), useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useReducer: (_r, value) => [value, () => {}], useSyncExternalStore: (_s, get) => get(), useId: () => ':r0:', useContext: () => ({}),
}
const storage = new Map()
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) }
let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(source)()
const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()
const t = hooks.t

/** Every host element under `node`, function components expanded. */
function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), out)
  out.push(node)
  walk(node.props?.children, out)
  return out
}
const textOf = node => walk(node).flatMap(element => element.props.children.filter(child => typeof child === 'string' || typeof child === 'number')).join('')

const task = (id, status, title) => ({ id, status, title, depends: [] })
const view = { milestones: [
  { id: 'M1', title: 'Pilot milestone', tasks: [task('M1.1', 'done', 'First'), task('M1.2', 'todo', 'Second'), task('M1.3', 'todo', 'Third')] },
  { id: 'M2', title: 'Ordinary milestone', tasks: [task('M2.1', 'in_progress', 'Other')] },
] }
const pilot = (patch = {}) => ({ id: 'p1', projectId: 'proj', milestoneId: 'M1', phase: 'implementing', branch: 'pilot/m1', sessionId: 's1', taskProgress: {}, ...patch })
const laneIds = model => Object.values(model.columns).flat().map(card => card.task.id)

test('an active pilot is one Running card and its tasks leave every lane', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot()] })
  assert.deepEqual(laneIds(model), ['M2.1'])
  assert.equal(model.pilotCards.length, 1)
  const [card] = model.pilotCards
  assert.deepEqual([card.id, card.title, card.done, card.total, card.cleanupOnly], ['M1', 'Pilot milestone', 1, 3, false])
  assert.deepEqual(card.rows.map(row => row.task.id), ['M1.1', 'M1.2', 'M1.3'])
  assert.equal(card.current.task.id, 'M1.2')
  assert.equal(model.totals.running, 2, 'the card counts as one beside M2.1')
  assert.equal(model.totals.done, 0)
  assert.deepEqual(model.progress, { done: 1, total: 4 })
  assert.equal(model.cards.get('M1.2').milestoneId, 'M1', 'the drawer still finds piloted tasks')
})

test('unmerged pilot marks count as done and are listed as provisional', () => {
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ taskProgress: { 'M1.2': { done: true } } })] }).pilotCards
  assert.equal(card.done, 2)
  assert.deepEqual(card.provisional, ['M1.2'])
  assert.equal(card.current.task.id, 'M1.3')
  const [review] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'qa' })] }).pilotCards
  assert.equal(review.current, null, 'Now: shows only while implementing')
})

test('search shows the card with its matches; a hidden chip hides it', () => {
  const searched = hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'third' })
  assert.deepEqual(searched.pilotCards[0].matches, ['M1.3'])
  assert.equal(searched.pilotCards[0].rows.length, 3, 'all rows stay; matches are highlighted')
  assert.deepEqual(hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'other' }).pilotCards, [])
  assert.deepEqual(hooks.kanbanModel(view, { pilotRuns: [pilot()], hidden: ['M1'] }).pilotCards, [])
})

test('done and aborted pilots return tasks to the lanes; kept cleanup keeps a cleanup-only card', () => {
  for (const phase of ['done', 'aborted']) {
    const model = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase })] })
    assert.deepEqual(model.pilotCards, [])
    assert.deepEqual(laneIds(model).sort(), ['M1.1', 'M1.2', 'M1.3', 'M2.1'])
  }
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty' }, branch: { state: 'removed', name: 'pilot/m1' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const kept = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup })] })
  assert.equal(kept.pilotCards.length, 1)
  assert.equal(kept.pilotCards[0].cleanupOnly, true)
  assert.deepEqual(kept.pilotCards[0].rows, [])
  assert.deepEqual(laneIds(kept).sort(), ['M1.1', 'M1.2', 'M1.3', 'M2.1'])
  const dismissed = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup: { ...cleanup, dismissedAt: 2 } })] })
  assert.deepEqual(dismissed.pilotCards, [])
})

test('the newest active run per milestone wins over an older terminal one', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot({ id: 'new' }), pilot({ id: 'old', phase: 'aborted' })] })
  assert.equal(model.pilotCards[0].pilot.id, 'new')
})

test('status block per phase', () => {
  const status = patch => hooks.pilotCardStatus(pilot(patch), t)
  assert.equal(status({}), null)
  for (const phase of ['spec', 'planning', 'local_review', 'qa', 'merging']) assert.equal(status({ phase }), null, phase)
  assert.deepEqual([status({ phase: 'asking', pendingQuestion: { question: 'Scope?' } }).kind, status({ phase: 'asking' }).action], ['input', 'answer'])
  assert.equal(status({ phase: 'awaiting_approval', revisions: [{ number: 2 }] }).action, 'review-plan')
  assert.equal(status({ phase: 'awaiting_review' }).action, 'review-merge')
  const blocked = status({ phase: 'blocked', blockerReason: 'npm test fails' })
  assert.deepEqual([blocked.kind, blocked.why, blocked.action, blocked.secondary], ['blocked', 'npm test fails', 'open', 'resume'])
  for (const outcome of ['conflict', 'check-failed', 'blocked']) {
    const failed = status({ lastMerge: { outcome, text: 'Rebase stopped' } })
    assert.deepEqual([failed.kind, failed.why], ['blocked', 'Rebase stopped'], outcome)
  }
  assert.equal(status({ lastMerge: { outcome: 'merged', text: 'ok' } }), null)
  assert.deepEqual([status({ phase: 'paused' }).kind, status({ phase: 'paused' }).action], ['stopped', 'resume'])
  assert.equal(status({ phase: 'qa', goalDisarmed: true }).kind, 'stopped')
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty tree' }, branch: { state: 'kept', name: 'b', message: 'checked out' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const kept = status({ phase: 'done', cleanup })
  assert.deepEqual([kept.kind, kept.action, kept.secondary], ['cleanup', 'retry', 'dismiss'])
  assert.match(kept.why, /dirty tree/)
  assert.match(kept.why, /checked out/)
  assert.equal(status({ phase: 'done', cleanup: { ...cleanup, dismissedAt: 3 } }), null)
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/unit/pilot-running-card-client.test.mjs`
Expected: FAIL. `model.pilotCards` is `undefined`, and `hooks.pilotCardStatus is not a function`.

- [ ] **Step 3: Rewrite `client/622-kanban-pilot-groups.js`**

```js
    /* ── Kanban model (M9.1) and its pilot milestone cards ──────────────── */

    /**
     * Everything the Kanban board renders from one BoardView. Removed tasks
     * are not on the board. Column `totals`, milestone `chips` and `total`
     * ignore the filters; `columns` and `shown` apply them. `progress` counts
     * done/all tasks of milestones that are not dropped.
     *
     * An active pilot (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md)
     * takes its milestone's tasks out of every lane and becomes one entry of
     * `pilotCards`, listed first in Running and counted there as one. A done
     * pilot whose teardown kept something stays as a cleanup-only card while
     * its tasks show in their lanes.
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, pilotRuns?: any[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], pilotRuns = [] } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      const pilotCards = []
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // The Host lists runs newest first: the first active run per milestone wins.
      const activeBy = new Map()
      const cleanupBy = new Map()
      for (const pilot of Array.isArray(pilotRuns) ? pilotRuns : []) {
        if (pilot === null || typeof pilot !== 'object' || typeof pilot.milestoneId !== 'string') continue
        if (!['done', 'aborted'].includes(pilot.phase)) {
          if (!activeBy.has(pilot.milestoneId)) activeBy.set(pilot.milestoneId, pilot)
        } else if (pilotCleanupPending(pilot) && !cleanupBy.has(pilot.milestoneId)) {
          cleanupBy.set(pilot.milestoneId, pilot)
        }
      }
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        const title = String(milestone.title ?? '')
        const active = dropped ? undefined : activeBy.get(milestone.id)
        const pilot = active ?? (dropped ? undefined : cleanupBy.get(milestone.id))
        const pilotCard = pilot === undefined ? null : {
          pilot, id: milestone.id, title, swatch, done: 0, total: tasks.length,
          rows: [], matches: [], provisional: [], current: null, cleanupOnly: active === undefined,
        }
        const doneCount = tasks.filter(task => task.status === 'done').length
        const milestoneHidden = !dropped && hiddenSet.has(milestone.id)
        if (!dropped) {
          chips.push({ id: milestone.id, title, swatch, done: doneCount, total: tasks.length, hidden: milestoneHidden })
          progress.total += tasks.length
          progress.done += doneCount
        }
        for (const task of tasks) {
          const column = kanbanColumn(task, index)
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: title,
            flags: {
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          const matched = matchesQuery(task, needle)
          if (active !== undefined) {
            pilotCard.rows.push(card)
            if (!milestoneHidden && matched) {
              shown += 1
              if (needle !== '') pilotCard.matches.push(task.id)
            }
            continue
          }
          totals[column] += 1
          if (milestoneHidden || !matched) continue
          shown += 1
          columns[column].push(card)
        }
        if (pilotCard === null) return
        // The pilot marks a task done before the merge writes the roadmap; count either mark.
        const live = pilot.taskProgress ?? {}
        const merged = task => task.status === 'done'
        const unmerged = task => !merged(task) && live[task.id]?.done === true
        pilotCard.done = tasks.filter(task => merged(task) || unmerged(task)).length
        pilotCard.provisional = tasks.filter(unmerged).map(task => task.id)
        pilotCard.current = pilot.phase === 'implementing'
          ? pilotCard.rows.find(card => !merged(card.task) && !unmerged(card.task)) ?? null
          : null
        totals.running += 1
        if (!milestoneHidden && (pilotCard.cleanupOnly || needle === '' || pilotCard.matches.length > 0)) pilotCards.push(pilotCard)
      })
      return { index, columns, totals, chips, cards, shown, total, progress, pilotCards }
    }
```

- [ ] **Step 4: Create `client/658-pilot-running-card.js` with the helpers**

```js
    /* ── pilot milestone card in Running (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md) ── */

    /** Merge outcomes that send the pilot back to work. */
    const PILOT_FAILED_MERGES = ['conflict', 'check-failed', 'blocked']
    /** What a pilot teardown touches, in report order. */
    const PILOT_CLEANUP_ITEMS = ['worktree', 'branch', 'session']
    /** The card action for each gate step. */
    const PILOT_GATE_ACTION = { asking: 'answer', awaiting_approval: 'review-plan', awaiting_review: 'review-merge' }

    /** Teardown items a done pilot kept. */
    function pilotCleanupKept(pilot) {
      return PILOT_CLEANUP_ITEMS.filter(name => pilot?.cleanup?.[name]?.state === 'kept')
    }

    /** A done pilot whose teardown kept something that the human has not dismissed. */
    function pilotCleanupPending(pilot) {
      return pilot?.phase === 'done' && pilot.cleanup !== null && typeof pilot.cleanup === 'object'
        && (pilot.cleanup.dismissedAt ?? null) === null && pilotCleanupKept(pilot).length > 0
    }

    /**
     * The status block of one pilot card, or null while the pilot works on its own.
     * First match wins: cleanup, input, blocked, failed merge, stopped.
     */
    function pilotCardStatus(pilot, t) {
      if (pilot === null || typeof pilot !== 'object') return null
      if (pilotCleanupPending(pilot)) {
        const why = pilotCleanupKept(pilot)
          .map(name => t(`pilot.cleanup.kept.${name}`, { reason: String(pilot.cleanup[name].message ?? '') }))
          .join('\n')
        return { kind: 'cleanup', title: t('pilot.card.cleanup'), why, action: 'retry', secondary: 'dismiss' }
      }
      if (PILOT_GATE_STEPS.includes(pilot.phase)) {
        return { kind: 'input', title: t('pilot.card.input'), why: pilotAttentionWhy(pilot, t), action: PILOT_GATE_ACTION[pilot.phase], secondary: null }
      }
      if (pilot.phase === 'blocked') {
        return { kind: 'blocked', title: t('pilot.card.blocked'), why: String(pilot.blockerReason ?? ''), action: 'open', secondary: 'resume' }
      }
      if (pilot.phase === 'implementing' && PILOT_FAILED_MERGES.includes(pilot.lastMerge?.outcome)) {
        return { kind: 'blocked', title: t('pilot.card.mergeFailed'), why: String(pilot.lastMerge.text ?? ''), action: 'open', secondary: null }
      }
      if (pilot.phase === 'paused') {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.phase.paused'), action: 'resume', secondary: 'open' }
      }
      if (pilot.goalDisarmed === true && PILOT_AGENT_STEPS.includes(pilot.phase)) {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.disarmed'), action: 'resume', secondary: 'open' }
      }
      return null
    }
```

- [ ] **Step 5: Add the copy keys this task needs** (in `client/105-copy-pilot.js`, after `'pilot.milestonesProvisional': …,`, and delete the now unused `'pilot.milestonesHeading'` line)

```js
      'pilot.card.label': 'Pilot milestone {id}: {title}',
      'pilot.card.kind': 'Pilot milestone',
      'pilot.card.now': 'Now: {id} {title}',
      'pilot.card.input': 'Needs your input',
      'pilot.card.blocked': 'Blocked',
      'pilot.card.mergeFailed': 'The merge returned the pilot to implementation',
      'pilot.card.stopped': 'Stopped',
      'pilot.card.cleanup': 'Merged · cleanup kept items',
      'pilot.card.toggle': 'Show or hide the tasks of {id}',
      'pilot.card.action.answer': 'Answer',
      'pilot.card.action.review-plan': 'Review plan',
      'pilot.card.action.review-merge': 'Review & merge',
      'pilot.card.action.open': 'Open pilot',
      'pilot.card.action.resume': 'Resume',
      'pilot.card.action.retry': 'Retry cleanup',
      'pilot.card.action.dismiss': 'Dismiss',
      'pilot.card.mergedNotice': '{id}: {text} · {cleanup}',
      'pilot.cleanup.kept.worktree': 'Kept worktree: {reason}',
      'pilot.cleanup.kept.branch': 'Kept branch: {reason}',
      'pilot.cleanup.kept.session': 'Kept session: {reason}',
      'pilot.cleanup.removed.worktree': 'worktree removed',
      'pilot.cleanup.removed.branch': 'branch deleted',
      'pilot.cleanup.removed.session': 'session archived',
      'pilot.cleanup.absent.worktree': 'no worktree',
      'pilot.cleanup.absent.branch': 'no branch',
      'pilot.cleanup.absent.session': 'no session',
```

- [ ] **Step 6: Expose the test hooks** (in `client/950-render.js`, next to the pilot hooks)

```js
        pilotCardStatus: (pilot, t) => pilotCardStatus(pilot, t),
        pilotCleanupPending: pilot => pilotCleanupPending(pilot),
```

Leave `pilotMilestoneGroups` in place for now. Task 7 removes it together with `657`. Until then, `PilotMilestoneGroups` receives `model.pilotGroups`, which is now undefined, so change line 528 of `635` temporarily to `groups: []`. Task 7 replaces that line.

- [ ] **Step 7: Delete the replaced test and run the tests**

```bash
git rm tests/unit/compact-pilot-milestones.test.mjs
node --test tests/unit/pilot-running-card-client.test.mjs tests/unit/kanban.test.mjs tests/unit/pilot-client.test.mjs tests/unit/architecture.test.mjs
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
npm run build
git add client/ client.js tests/unit/pilot-running-card-client.test.mjs
git commit -m "feat(board): kanban model places pilot milestone cards in Running"
```

---

### Task 7: Render the pilot card in Running and wire its actions

**Files:**
- Modify: `client/658-pilot-running-card.js` (append the components and hook)
- Modify: `client/620-kanban.js` (`KanbanColumn`)
- Modify: `client/635-kanban-board.js` (net growth ≤ +2 lines)
- Delete: `client/657-pilot-milestones.js`
- Rewrite: `client/498-pilot-milestones-styles.js`
- Modify: `client/950-render.js`
- Test: `tests/unit/pilot-running-card-client.test.mjs` (append)

**Interfaces:**
- Consumes: `pilotCards` and `pilotCardStatus` (Task 6). Also `pilotRequests` and `PILOT_*` from `655`, `pilotAttentionWhy` from `654`, `Glyph` and `StatusBadge`.
- Produces:
  - `PilotRunningCard({ card, selectedId, actions, t })`
  - `PilotCardStatus({ status, busy, onAction, t })`
  - `usePilotCardActions({ pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask, refresh, setNotice, setActionError, t })` → `{ busy, open, openTask, chat, resume, retry, dismiss }`, each action taking a pilot except `openTask(taskId)`
  - `pilotMergeNotices(seen: Set<string>, pilots, t): string[]` (pure; it mutates `seen`)
  - `KanbanColumn({ …, pilotCards = [], pilotActions })`
  - Test hooks: `pilotRunningCard`, `pilotMergeNotices`

- [ ] **Step 1: Write the failing tests** (append to `tests/unit/pilot-running-card-client.test.mjs`)

```js
const actionsLog = []
const actions = Object.fromEntries(['open', 'resume', 'retry', 'dismiss', 'chat'].map(name => [name, p => actionsLog.push([name, p.id])]))
actions.openTask = id => actionsLog.push(['openTask', id])
actions.busy = null

test('the card header shows id, title, step, progress and current task; the list starts collapsed', () => {
  storage.clear()
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot()] }).pilotCards
  const element = hooks.pilotRunningCard({ card, actions, t })
  const nodes = walk(element)
  assert.equal(element.props['data-pilot-card'], 'M1')
  const head = nodes.find(node => node.type === 'button' && 'aria-expanded' in node.props)
  assert.equal(head.props['aria-expanded'], false)
  assert.match(textOf(element), /M1Pilot milestone/)
  assert.match(textOf(element), /1 \/ 3 done/)
  assert.match(textOf(element), /Now: M1\.2 Second/)
  assert.equal(nodes.some(node => node.type === 'ul'), false)
  head.props.onClick()
  assert.equal(storage.get('dsh-roadmap-board.pilot-card.proj.M1'), '1')
})

test('a remembered open card lists its rows; a row opens the task drawer', () => {
  storage.set('dsh-roadmap-board.pilot-card.proj.M1', '1')
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ taskProgress: { 'M1.2': { done: true } } })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const rows = nodes.filter(node => node.props['data-kanban-task'])
  assert.deepEqual(rows.map(row => row.props['data-kanban-task']), ['M1.1', 'M1.2', 'M1.3'])
  assert.match(textOf(rows[1]), /Done \(unmerged\)/)
  actionsLog.length = 0
  rows[2].props.onClick()
  assert.deepEqual(actionsLog, [['openTask', 'M1.3']])
  storage.clear()
})

test('search opens the card and highlights matching rows', () => {
  storage.clear()
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'third' }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const items = nodes.filter(node => node.type === 'li')
  assert.equal(items.length, 3)
  assert.deepEqual(items.map(item => item.props.className ?? ''), ['', '', 'rb-pilot-card-match'])
})

test('the status block buttons call the matching actions', () => {
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'blocked', blockerReason: 'No git' })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const block = nodes.find(node => String(node.props.className ?? '').includes('rb-pilot-card-status-blocked'))
  assert.equal(block.props.role, 'alert')
  actionsLog.length = 0
  for (const button of nodes.filter(node => node.props['data-pilot-card-action'])) button.props.onClick()
  assert.deepEqual(actionsLog, [['open', 'p1'], ['resume', 'p1'], ['chat', 'p1'], ['open', 'p1']])
})

test('a cleanup-only card has no task list or toggle, and offers Retry and Dismiss', () => {
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty' }, branch: { state: 'removed', name: 'b' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  assert.equal(nodes.some(node => 'aria-expanded' in node.props), false)
  assert.deepEqual(nodes.filter(node => node.props['data-pilot-card-action']).map(node => node.props['data-pilot-card-action']), ['retry', 'dismiss'])
  assert.match(textOf(nodes[0]), /Kept worktree: dirty/)
})

test('Running lists the pilot cards first and counts them', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot()] })
  const column = hooks.kanbanColumnView({ id: 'running', cards: model.columns.running, pilotCards: model.pilotCards, pilotActions: actions, collapsed: false, t, onOpen: () => {} })
  assert.equal(column.props['aria-label'], 'Running, 2 tasks')
  const items = walk(column).filter(node => node.type === 'li')
  assert.ok(walk(items[0]).some(node => node.props['data-pilot-card'] === 'M1'))
})

test('a merge notice fires once, after the cleanup is recorded, and never for kept items', () => {
  const seen = new Set()
  assert.deepEqual(hooks.pilotMergeNotices(seen, [pilot()], t), [])
  assert.deepEqual(hooks.pilotMergeNotices(seen, [pilot({ phase: 'done', lastMerge: { outcome: 'merged', text: 'Merged pilot/m1 into main as abc1234.' } })], t), [], 'no cleanup yet')
  const cleanup = { worktree: { state: 'removed', path: '/wt' }, branch: { state: 'removed', name: 'b' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const done = pilot({ phase: 'done', lastMerge: { outcome: 'merged', text: 'Merged pilot/m1 into main as abc1234.' }, cleanup })
  assert.deepEqual(hooks.pilotMergeNotices(seen, [done], t), ['M1: Merged pilot/m1 into main as abc1234. · worktree removed, branch deleted, session archived'])
  assert.deepEqual(hooks.pilotMergeNotices(seen, [done], t), [], 'once only')
  const other = new Set(['p1'])
  assert.deepEqual(hooks.pilotMergeNotices(other, [pilot({ phase: 'done', cleanup: { ...cleanup, worktree: { state: 'kept', path: '/wt', message: 'x' } } })], t), [])
  assert.deepEqual(hooks.pilotMergeNotices(new Set(), [done], t), [], 'a pilot never seen active gives no notice')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/unit/pilot-running-card-client.test.mjs`
Expected: the new tests FAIL. `hooks.pilotRunningCard is not a function`.

- [ ] **Step 3: Append the components and hook to `client/658-pilot-running-card.js`**

```js
    /** Cleanup and the merge notice speak through these two calls, separate from the drawer's. */
    const pilotCleanupRequests = {
      retry: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup`, { method: 'POST' }),
      dismiss: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup/dismiss`, { method: 'POST' }),
    }

    /** Whether a card's task list is open, per project and milestone, in this browser. */
    const PILOT_CARD_KEY = 'dsh-roadmap-board.pilot-card'
    function readPilotCardOpen(projectId, milestoneId) {
      try {
        return globalThis.localStorage?.getItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`) === '1'
      } catch {
        return false
      }
    }
    function writePilotCardOpen(projectId, milestoneId, open) {
      try {
        globalThis.localStorage?.setItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`, open ? '1' : '0')
      } catch {
        // Private mode or a full quota: the choice holds for this page only.
      }
    }

    const PILOT_CARD_ICON = { input: 'alert', blocked: 'ban', stopped: 'flag', cleanup: 'alert' }

    function PilotCardStatus({ status, busy = false, onAction, t }) {
      const urgent = status.kind === 'input' || status.kind === 'blocked'
      const button = (action, primary) => h('button', {
        type: 'button', className: `rb-btn${primary ? ' rb-btn-primary' : ''}`, disabled: busy, 'data-pilot-card-action': action,
        onClick: () => onAction(action),
      }, t(`pilot.card.action.${action}`))
      return h('div', { className: `rb-pilot-card-status rb-pilot-card-status-${status.kind}`, role: urgent ? 'alert' : 'status' },
        h('strong', null, h(Glyph, { name: PILOT_CARD_ICON[status.kind], size: 12 }), status.title),
        status.why === '' ? null : h('p', { className: 'rb-pilot-card-why' }, status.why),
        h('span', { className: 'rb-row rb-wrap' },
          button(status.action, status.kind === 'input' || status.kind === 'cleanup'),
          status.secondary === null ? null : button(status.secondary, false)))
    }

    /** One active pilot in Running: header (the expand toggle), status block, task rows, footer. */
    function PilotRunningCard({ card, selectedId = null, actions, t }) {
      const { pilot } = card
      const [stored, setStored] = useState(() => readPilotCardOpen(pilot.projectId, card.id))
      const open = !card.cleanupOnly && (stored || card.matches.length > 0)
      const status = pilotCardStatus(pilot, t)
      const percent = card.total === 0 ? 0 : Math.round((card.done / card.total) * 100)
      const listId = `rb-pilot-card-${card.id}`
      const press = action => {
        const name = ['answer', 'review-plan', 'review-merge'].includes(action) ? 'open' : action
        actions?.[name]?.(pilot)
      }
      const toggle = () => {
        const next = !stored
        writePilotCardOpen(pilot.projectId, card.id, next)
        setStored(next)
      }
      const head = [
        h('span', { key: 'top', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-kb-tag' }, card.id),
          h('span', { className: 'rb-pilot-card-kind' }, t('pilot.card.kind')),
          card.cleanupOnly ? null : h('span', { className: 'rb-pilot-card-chev' }, h(Glyph, { name: open ? 'chevronDown' : 'chevron', size: 12 }))),
        h('span', { key: 'title', className: 'rb-pilot-card-title', title: card.title }, card.title),
        card.cleanupOnly ? null : h('span', { key: 'step', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase }, pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t('pilot.milestonesProgress', { done: card.done, total: card.total }))),
        card.cleanupOnly ? null : h('span', { key: 'bar', className: `rb-pilot-progress${card.provisional.length > 0 ? ' rb-pilot-card-prov' : ''}`, 'aria-hidden': 'true' },
          h('span', { style: { width: `${percent}%` } })),
        card.current === null ? null : h('span', { key: 'now', className: 'rb-caption rb-pilot-card-now' },
          t('pilot.card.now', { id: card.current.task.id, title: String(card.current.task.title ?? '') })),
      ]
      return h('article', {
        className: `rb-pilot-card ${card.swatch}${status === null ? '' : ` rb-pilot-card-${status.kind}`}`,
        'data-pilot-card': card.id, 'aria-label': t('pilot.card.label', { id: card.id, title: card.title }),
      },
      card.cleanupOnly
        ? h('div', { className: 'rb-pilot-card-head' }, head)
        : h('button', {
          type: 'button', className: 'rb-pilot-card-head', 'aria-expanded': open, 'aria-controls': open ? listId : undefined,
          title: t('pilot.card.toggle', { id: card.id }), onClick: toggle,
        }, head),
      status === null ? null : h(PilotCardStatus, { status, busy: actions?.busy != null, onAction: press, t }),
      !open ? null : h('ul', { id: listId, className: 'rb-pilot-card-tasks' }, card.rows.map(row => {
        const id = row.task.id
        const title = String(row.task.title ?? '')
        return h('li', { key: id, className: card.matches.includes(id) ? 'rb-pilot-card-match' : undefined },
          h('button', {
            type: 'button', className: 'rb-btn rb-pilot-card-taskrow', 'data-kanban-task': id,
            'aria-current': selectedId === id ? 'true' : undefined, onClick: () => actions?.openTask?.(id),
          },
          h('span', { className: 'rb-mono' }, id),
          h('span', { className: 'rb-pilot-card-tasktitle', title }, title),
          card.provisional.includes(id)
            ? h('span', { className: 'rb-badge rb-st-done', title: t('pilot.milestonesProvisional') },
              h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t('pilot.milestoneDoneUnmerged'))
            : h(StatusBadge, { status: row.task.status, t })))
      })),
      card.cleanupOnly ? null : h('div', { className: 'rb-pilot-card-foot' },
        typeof actions?.chat === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'chat', onClick: () => actions.chat(pilot) },
            h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
          : null,
        h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'open', onClick: () => actions?.open?.(pilot) }, t('pilot.card.action.open')),
        h('span', { className: 'rb-mono rb-caption rb-pilot-card-branch', title: String(pilot.branch ?? '') }, String(pilot.branch ?? ''))))
    }

    /**
     * One notice per pilot that this board saw active and now reads as done with
     * a clean teardown. A kept item shows the cleanup card instead. Mutates `seen`.
     */
    function pilotMergeNotices(seen, pilots, t) {
      const notices = []
      for (const pilot of Array.isArray(pilots) ? pilots : []) {
        if (!['done', 'aborted'].includes(pilot?.phase)) {
          seen.add(pilot.id)
          continue
        }
        if (!seen.has(pilot.id) || pilot.phase !== 'done' || pilot.cleanup === null || typeof pilot.cleanup !== 'object') continue
        seen.delete(pilot.id)
        if (pilotCleanupKept(pilot).length > 0) continue
        const cleanup = PILOT_CLEANUP_ITEMS.map(name => t(`pilot.cleanup.${pilot.cleanup[name]?.state === 'absent' ? 'absent' : 'removed'}.${name}`)).join(', ')
        notices.push(t('pilot.card.mergedNotice', { id: pilot.milestoneId, text: String(pilot.lastMerge?.text ?? ''), cleanup }))
      }
      return notices
    }

    /** What the Running card's buttons do on this board, plus the one-time merge notice. */
    function usePilotCardActions({ pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask, refresh, setNotice, setActionError, t }) {
      const [busy, setBusy] = useState(null)
      const seen = useRef(new Set())
      useEffect(() => {
        const notices = pilotMergeNotices(seen.current, pilots, t)
        if (notices.length > 0) setNotice(notices.join('\n'))
      }, [pilots])
      const call = async (pilot, name, send) => {
        if (busy !== null) return
        setBusy(`${name}:${pilot.id}`)
        setActionError(null)
        try {
          await send(pilot.id)
          refresh()
        } catch (error) {
          setActionError(error)
        } finally {
          setBusy(null)
        }
      }
      return {
        busy,
        open: pilot => (compact ? onOpenFull?.(projectId, pilot.id) : showPilot(pilot.id)),
        openTask,
        chat: typeof openSession === 'function' ? pilot => openSession(pilot.sessionId) : undefined,
        resume: pilot => call(pilot, 'resume', pilotRequests.resume),
        retry: pilot => call(pilot, 'retry', pilotCleanupRequests.retry),
        dismiss: pilot => call(pilot, 'dismiss', pilotCleanupRequests.dismiss),
      }
    }
```

- [ ] **Step 4: Render pilot cards in `KanbanColumn`** (`client/620-kanban.js`)

Change the signature to:

```js
    function KanbanColumn({ id, cards, collapsed, onToggle, selectedId, busy, startingId, onOpen, onStart, onChat, compact, t, pilotCards = [], pilotActions }) {
      const name = t(`kanban.column.${id}`)
      const count = cards.length + pilotCards.length
      const label = t('kanban.columnLabel', { name, count })
```

Replace `cards.length` with `count` in the collapsed rail (`kanban.doneShow` twice, and the `rb-kb-count` span) and in the open header's `rb-kb-count` span. Replace the list with:

```js
        count === 0
          ? h('p', { className: 'rb-kb-empty' }, t('kanban.empty'))
          : h('ul', { className: 'rb-kb-list' },
              pilotCards.map(card => h('li', { key: `pilot:${card.id}` },
                h(PilotRunningCard, { card, selectedId, actions: pilotActions, t }))),
              cards.map(card => h('li', { key: card.task.id },
                h(KanbanCard, { card, selected: selectedId === card.task.id, busy, startingId, onOpen, onStart, onChat, t })))))
```

- [ ] **Step 5: Wire the board** (`client/635-kanban-board.js`)

1. Directly after `const model = kanbanModel(view, { query, hidden, pilotRuns: pilotData.pilots })` add **one** line:

```js
      const pilotActions = usePilotCardActions({ pilots: pilotData.pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask: open, refresh: pilotData.refresh, setNotice, setActionError, t })
```

2. Delete the line `h(PilotMilestoneGroups, { key: viewProject, groups: …, t, onOpen: open }),`.
3. In the compact jumps, change `const count = model.columns[id].length` to
   `const count = model.columns[id].length + (id === 'running' ? model.pilotCards.length : 0)`.
4. In the `KanbanColumn` props, after `onChat: openChat,` add **one** line:

```js
                pilotCards: id === 'running' ? model.pilotCards : [], pilotActions,
```

5. Check: `wc -l client/635-kanban-board.js` must print ≤ 600.

- [ ] **Step 6: Remove the old section, restyle, update the hooks**

```bash
git rm client/657-pilot-milestones.js
```

In `client/950-render.js`, replace `pilotMilestoneGroups: PilotMilestoneGroups,` with:

```js
        pilotRunningCard: PilotRunningCard, pilotMergeNotices: (seen, pilots, t) => pilotMergeNotices(seen, pilots, t),
```

Replace the contents of `client/498-pilot-milestones-styles.js` (keep the const name, which `500-styles.js` interpolates):

```js
    const PILOT_MILESTONES_CSS = `
.rb-pilot-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-inline-start:4px solid var(--rb-swatch,var(--dsw-alias-state-business-primary));border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.rb-pilot-card-input,.rb-pilot-card-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-head{display:flex;flex-direction:column;gap:5px;width:100%;padding:8px 10px;border:0;background:none;color:inherit;font:inherit;text-align:left}
button.rb-pilot-card-head{cursor:pointer}
button.rb-pilot-card-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-pilot-card-row{display:flex;align-items:center;gap:7px;min-width:0}
.rb-pilot-card-kind{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-chev{margin-inline-start:auto;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-prov>span{background:repeating-linear-gradient(45deg,var(--dsw-alias-state-success-primary) 0 4px,transparent 4px 8px)}
.rb-pilot-card-status{display:flex;flex-direction:column;gap:6px;margin:0 10px 8px;padding:7px 9px;border:1px solid;border-radius:var(--dsw-radius-sm,6px)}
.rb-pilot-card-status strong{display:inline-flex;align-items:center;gap:6px}
.rb-pilot-card-status-input,.rb-pilot-card-status-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-input strong,.rb-pilot-card-status-cleanup strong{color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-blocked strong{color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-stopped{border-color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary,#7c3aed))}
.rb-pilot-card-status-stopped strong{color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary,#7c3aed))}
.rb-pilot-card-why{margin:0;white-space:pre-line;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.rb-pilot-card-tasks{list-style:none;margin:0;padding:0 0 4px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card .rb-pilot-card-taskrow{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;height:auto;min-height:32px;padding:4px 10px;border:0;border-radius:0;white-space:nowrap;text-align:left}
.rb-pilot-card-tasktitle{overflow:hidden;text-overflow:ellipsis}
.rb-pilot-card-match{background:var(--dsw-alias-state-warn-secondary)}
.rb-pilot-card-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 10px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card-branch{margin-inline-start:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-head:focus-visible,.rb-pilot-card-taskrow:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
`
```

- [ ] **Step 7: Build and run every test**

```bash
npm run build
node --test tests/unit/pilot-running-card-client.test.mjs tests/unit/kanban.test.mjs tests/unit/pilot-client.test.mjs tests/unit/pilot-css.test.mjs tests/unit/architecture.test.mjs
npm run check
npm test
```

Expected: everything PASS. If `pilot-css.test.mjs` or `kanban.test.mjs` asserts on the removed group section, update that assertion to the card (`rb-pilot-card`). Do not weaken any other check.

- [ ] **Step 8: Commit**

```bash
git add client/ client.js tests/unit/pilot-running-card-client.test.mjs
git commit -m "feat(board): pilot milestone card with status block in Running"
```

---

### Task 8: Docs, gates and live QA

**Files:**
- Modify: `docs/features/pilot.md`

- [ ] **Step 1: Update `docs/features/pilot.md`**

Replace the section `### Piloted tickets on the board` with:

```markdown
### Piloted milestones in Running

While a milestone's pilot is active (any step except `done` or `aborted`), its tickets leave every lane and the milestone
appears as **one card at the top of Running**, which counts it as one. The header shows the ID, title, step, `done / total`,
a progress bar (hatched while the pilot's own marks are not merged yet) and, while implementing, the current task. The
task list opens from the header, starts closed, and is remembered per milestone in this browser. Search opens the card
and highlights matching rows. Hiding the milestone chip hides the card.

A status block shows when the pilot needs you:

| Block | When | Buttons |
|---|---|---|
| Needs your input | `asking`, `awaiting_approval`, `awaiting_review` | Answer / Review plan / Review & merge (open the pilot drawer at that gate) |
| Blocked | `blocked` (with its reason), or a merge that returned to `implementing` | Open pilot, Resume |
| Stopped | `paused`, or a goal disarmed by a restart | Resume, Open pilot |
| Merged · cleanup kept items | `done` with a kept worktree, branch or session | Retry cleanup, Dismiss |

After a merge, the tickets go back to Done and a notice reports the teardown. The merge removes the pilot worktree and
deletes its branch, then the board archives the pilot session (never stopping a running one) and records each result on
the pilot row as `cleanup`. **Retry cleanup** retries only the kept items, without force: a worktree only when it is the
registered, clean checkout of the pilot branch, and a branch only when its tip is in the base. **Dismiss** deletes nothing.
Aborting keeps everything, as before.
```

In the HTTP table, add:

```markdown
| `POST /pilot/runs/:pilotId/cleanup` | Retry the kept teardown items of a merged pilot |
| `POST /pilot/runs/:pilotId/cleanup/dismiss` | Stop showing the kept items; deletes nothing |
```

In the Errors table, add `| \`pilot-cleanup-not-needed\` | 409 |`. In Tests, add `pilot-running-card-client`, `pilot-cleanup-model`, `pilot-cleanup-port` and `core-integrate-cleanup` (unit), and `pilot-cleanup` (host).

- [ ] **Step 2: Merge main and verify**

```bash
git config rerere.enabled true
git merge main
npm run build && npm run check && npm test
```

Expected: PASS. Record the test count.

- [ ] **Step 3: Commit**

```bash
git add docs/features/pilot.md client.js
git commit -m "docs(pilot): milestone card in Running and teardown"
```

- [ ] **Step 4: Code review gate** (AGENTS.md step 2)

Use the `requesting-code-review` skill on `git merge-base main HEAD..HEAD`. Ask the reviewer to check explicitly:
- the architecture rules: feature imports, `kernel.serialize`, no feature logic in `src/core/service.mjs`, the 600-line cap;
- that no cleanup path forces anything;
- that the session archive runs outside `kernel.serialize`.

Fix every Critical and Important finding, then review again. Record the verdict with `roadmap_note` (or `pilot_record_review` when piloted).

- [ ] **Step 5: QA gate** (AGENTS.md step 3; a separate subagent, read-only, scratch files in `/tmp/`)

QA verifies every *Done when* item on the live board after the human reloads the plugin:
1. Pilot a sample milestone. Its tickets leave the lanes, and one card appears in Running with count 1.
2. At the plan gate, an amber **Needs your input** block appears. **Review plan** opens the drawer at that gate.
3. Block from the pilot. The red block shows the reason, and **Resume** works.
4. Collapse and expand the card, then reload the page: the state is remembered. Search for a task title: the card opens and the row is highlighted.
5. Approve and merge. The tickets appear in Done, a notice names the removed worktree, the deleted branch and the archived session, and `git worktree list` and `git branch` no longer list them.
6. Repeat with an untracked file in the pilot worktree. The cleanup card shows "Kept worktree: …". Delete the file and press **Retry cleanup**: the card disappears.
7. Check the compact sidebar and light and dark themes. Every block has an icon and text.

File the evidence with `roadmap_report_qa`. On REJECT, fix the problem, review again, and run QA again.

- [ ] **Step 6: Submit**

Only after QA approves: call `roadmap_submit` (or `pilot_record_qa` when piloted) with the branch and commits, the test count, the review verdict and any deferred minors, the QA verdict and its report, and the cutover step ("reload the plugin").
