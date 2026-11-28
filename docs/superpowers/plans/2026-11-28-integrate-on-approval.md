# Merge approved work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a human approves a task (or merges a done one), the board rebases its branch, runs the project's check, merges it with `--no-ff`, removes the worktree and branch, and shows the outcome on the card.

**Architecture:** Git primitives in `src/git.mjs`; a new ledger event `integrate` records each attempt; the service exposes the task's target branch, its last integration, a `mergeable` flag and the in-memory `integrating` step; `src/integrate.mjs` runs one integration per project in the background; the API starts it from Approve and a new Merge route; the client adds a confirmation, progress and outcome.

**Tech Stack:** Plain ESM, `node:test`, real git in host tests, React through the DSH module loader.

**Spec:** `docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md`.

## Global Constraints

- No new dependencies. No build step.
- Deletions are only `git worktree remove <path>` (never `--force`) and `git branch -d <branch>` (never `-D`), and only after a human confirmed Approve or Merge.
- Never push, never fetch. Never touch a worktree other than the main working tree and the task's own worktree.
- Branches are passed as `refs/heads/<branch>`; a branch with revision characters, whitespace or a leading `-` is refused.
- `approve` is recorded only after `integrate` with outcome `merged`. Any stop leaves the task in review (or done, for Merge) and changes nothing except: a check failure keeps the rebased branch.
- `integrate.detail` is at most 4000 characters (keep the end).
- One integration per project at a time (`integration-running`, 409).
- `verifyCommand`: at most 1000 characters, no NUL, no newline; `''` clears it. `verifyTimeoutMs` default 600000, minimum 1000.
- Every UI string in four places with identical keys and placeholders (`enDict`, `viDict`, `locale/en.json`, `locale/vi.json`).
- Verify with `npm run check && npm test`.

| Roadmap task | Plan tasks |
|---|---|
| M8.1 Rebase, check, merge and clean up on approval | 1–5 |
| M8.2 Approve and merge from the board | 6 |

## File Structure

| File | Responsibility | Tasks |
|---|---|---|
| `src/git.mjs` | `mainWorktreeRoot`, `worktreeStatus`, `branchHead`, `isAncestor`, `unmergedBranches`, `rebaseOnto`, `mergeNoFf`, `removeWorktree`, `deleteBranch` | 1 |
| `src/ledger.mjs`, `src/domain.mjs` | `integrate` event kind and its fields | 2 |
| `src/service.mjs`, `src/config.mjs`, `index.mjs` | view fields, `verifyCommand`, `integrating`, `recordIntegration`, `integrationTarget`, approval message | 3 |
| `src/integrate.mjs` (new) | The integration run and the check runner | 4 |
| `src/api.mjs`, `src/errors.mjs`, `index.mjs` | Approve/Merge routes, settings, wiring | 4 |
| `AGENTS.md`, `README.md`, `SPEC.md`, `CONTRACTS.md`, M1.1 design | Docs | 5 |
| `client.js`, `locale/*.json` | Confirmation, progress, outcome, Merge, settings field | 6 |

---

# M8.1 — Rebase, check, merge and clean up on approval

### Task 1: Git primitives

**Files:**
- Modify: `src/git.mjs`
- Test: `tests/host/git-integrate.test.mjs` (new)

**Interfaces:**
- Produces (all take `opts: GitOptions` last):
  - `mainWorktreeRoot(commonDir): string|null`
  - `worktreeStatus(dir): Promise<{ exists: boolean, branch: string|null, dirty: string[], operation: 'merge'|'rebase'|'cherry-pick'|null }>`
  - `branchHead(dir, branch): Promise<string|null>`
  - `isAncestor(dir, ancestorBranch, branch): Promise<boolean>`
  - `unmergedBranches(dir, baseBranch): Promise<string[]>`
  - `rebaseOnto(worktree, baseBranch): Promise<{ ok: boolean, changed: boolean, conflicts: string[], message?: string }>`
  - `mergeNoFf(root, branch, message): Promise<{ ok: boolean, commit: string|null, conflicts: string[], message?: string }>`
  - `removeWorktree(root, dir): Promise<{ ok: boolean, message: string }>`
  - `deleteBranch(root, branch): Promise<{ ok: boolean, message: string }>`

- [ ] **Step 1: Write the failing tests**

Create `tests/host/git-integrate.test.mjs`:

```js
/** Git primitives for merging approved work, on real repositories (spec 2026-11-28-integrate-on-approval §2). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import * as git from '../../src/git.mjs'

const OPTS = { timeoutMs: 20_000 }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-git-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'm1-1')
  fs.mkdirSync(main)
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  run(main, 'init', '-qb', 'main')
  run(main, 'config', 'user.email', 'a@b')
  run(main, 'config', 'user.name', 't')
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n')
  run(main, 'add', '.')
  run(main, 'commit', '-qm', 'init')
  run(main, 'worktree', 'add', '-q', '-b', 'task/m1-1-x', wt, 'main')
  const commit = (cwd, file, text, message) => {
    fs.writeFileSync(path.join(cwd, file), text)
    run(cwd, 'add', '.')
    run(cwd, 'commit', '-qm', message)
  }
  return { root, main: fs.realpathSync(main), wt: fs.realpathSync(wt), run, commit, branch: 'task/m1-1-x' }
}

test('mainWorktreeRoot is the parent of .git, null for a bare repository', () => {
  assert.equal(git.mainWorktreeRoot('/r/demo/.git'), '/r/demo')
  assert.equal(git.mainWorktreeRoot('/r/demo.git'), null)
})

test('worktreeStatus reports branch, tracked changes and missing trees', async (t) => {
  const f = fixture(t)
  assert.deepEqual(await git.worktreeStatus(f.main, OPTS), { exists: true, branch: 'main', dirty: [], operation: null })
  fs.writeFileSync(path.join(f.main, 'untracked.txt'), 'x')
  assert.deepEqual((await git.worktreeStatus(f.main, OPTS)).dirty, [], 'untracked files are not dirty')
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'changed\n')
  assert.deepEqual((await git.worktreeStatus(f.main, OPTS)).dirty, ['a.txt'])
  assert.equal((await git.worktreeStatus(f.wt, OPTS)).branch, f.branch)
  assert.deepEqual(await git.worktreeStatus(path.join(f.root, 'gone'), OPTS), { exists: false, branch: null, dirty: [], operation: null })
})

test('rebaseOnto replays the branch on the base and says whether commits changed', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const moved = await git.rebaseOnto(f.wt, 'main', OPTS)
  assert.deepEqual(moved, { ok: true, changed: true, conflicts: [] })
  assert.ok(fs.existsSync(path.join(f.wt, 'c.txt')))
  assert.deepEqual(await git.rebaseOnto(f.wt, 'main', OPTS), { ok: true, changed: false, conflicts: [] })
})

test('a rebase conflict is aborted and reported with its files', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const before = f.run(f.wt, 'rev-parse', 'HEAD')
  const result = await git.rebaseOnto(f.wt, 'main', OPTS)
  assert.equal(result.ok, false)
  assert.deepEqual(result.conflicts, ['a.txt'])
  assert.equal(f.run(f.wt, 'rev-parse', 'HEAD'), before)
  assert.equal((await git.worktreeStatus(f.wt, OPTS)).operation, null)
})

test('mergeNoFf makes a merge commit; a conflict is aborted', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  const merged = await git.mergeNoFf(f.main, f.branch, 'Merge M1.1 CI setup', OPTS)
  assert.equal(merged.ok, true)
  assert.equal(merged.commit, f.run(f.main, 'rev-parse', 'HEAD'))
  assert.equal(f.run(f.main, 'rev-list', '--parents', '-n1', 'HEAD').split(' ').length, 3)
  assert.equal(f.run(f.main, 'log', '-1', '--format=%s'), 'Merge M1.1 CI setup')

  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const conflict = await git.mergeNoFf(f.main, f.branch, 'Merge again', OPTS)
  assert.deepEqual([conflict.ok, conflict.conflicts], [false, ['a.txt']])
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.deepEqual(await git.worktreeStatus(f.main, OPTS), { exists: true, branch: 'main', dirty: [], operation: null })
})

test('branchHead, isAncestor and unmergedBranches', async (t) => {
  const f = fixture(t)
  assert.equal(await git.branchHead(f.main, 'nope', OPTS), null)
  assert.match(await git.branchHead(f.main, f.branch, OPTS), /^[0-9a-f]{40}$/)
  assert.equal(await git.isAncestor(f.main, f.branch, 'main', OPTS), true, 'a fresh branch is in main')
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  assert.equal(await git.isAncestor(f.main, f.branch, 'main', OPTS), false)
  assert.deepEqual(await git.unmergedBranches(f.main, 'main', OPTS), [f.branch])
  await assert.rejects(git.branchHead(f.main, '--force', OPTS), TypeError)
})

test('removeWorktree and deleteBranch never force', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  fs.writeFileSync(path.join(f.wt, 'scratch.txt'), 'keep me')
  const kept = await git.removeWorktree(f.main, f.wt, OPTS)
  assert.equal(kept.ok, false)
  assert.ok(fs.existsSync(path.join(f.wt, 'scratch.txt')))
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, false, 'an unmerged branch is kept')
  fs.rmSync(path.join(f.wt, 'scratch.txt'))
  assert.equal((await git.removeWorktree(f.main, f.wt, OPTS)).ok, true)
  assert.equal(fs.existsSync(f.wt), false)
  await git.mergeNoFf(f.main, f.branch, 'Merge', OPTS)
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, true)
  assert.equal(await git.branchHead(f.main, f.branch, OPTS), null)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/host/git-integrate.test.mjs`
Expected: FAIL with `git.mainWorktreeRoot is not a function` (or similar).

- [ ] **Step 3: Implement**

In `src/git.mjs`:

1. Add above `worktreeTarget`:

```js
/**
 * The main working tree of a repository: the parent of its `.git` directory.
 * @param {string} commonDir realpath of the shared git directory
 * @returns {string|null} null for a bare repository
 */
export function mainWorktreeRoot(commonDir) {
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null
}
```

and in `worktreeTarget` replace `const root = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : commonDir` with `const root = mainWorktreeRoot(commonDir) ?? commonDir`.

2. Append after `addWorktree`:

```js
/* ── merging approved work (spec 2026-11-28-integrate-on-approval) ──────── */

/** Rebase and merge can take longer than a read. */
const INTEGRATION_TIMEOUT_MS = 120_000
/** @param {GitOptions} opts */
const slow = opts => ({ ...opts, timeoutMs: Math.max(opts.timeoutMs ?? 0, INTEGRATION_TIMEOUT_MS) })

/** A task branch name, refused when it could become an option or a revision expression. @returns {string} */
function assertBranchName(branch) {
  if (typeof branch !== 'string' || branch === '' || branch === 'HEAD' || branch.startsWith('-') || REVISION_CHARS.test(branch) || /\s/.test(branch)) {
    throw new TypeError(`dsh-roadmap-board: invalid branch: ${JSON.stringify(branch)}`)
  }
  return branch
}

/** Paths with unresolved conflicts. */
async function unmergedPaths(dir, opts) {
  const res = await git(dir, ['diff', '--name-only', '--diff-filter=U'], opts)
  return res.ok ? res.stdout.split('\n').map(line => line.trim()).filter(Boolean) : []
}

/**
 * Integration preconditions of one working tree.
 * @param {string} dir @param {GitOptions} [opts]
 * @returns {Promise<{ exists: boolean, branch: string|null, dirty: string[], operation: 'merge'|'rebase'|'cherry-pick'|null }>}
 */
export async function worktreeStatus(dir, opts = {}) {
  assertDirectory(dir, 'dir')
  const missing = { exists: false, branch: null, dirty: [], operation: null }
  if (!(await fs.stat(dir).then(info => info.isDirectory(), () => false))) return missing
  const top = await git(dir, ['rev-parse', '--show-toplevel'], opts)
  if (!top.ok) return missing
  const sym = await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], opts)
  const status = await git(dir, ['status', '--porcelain=v1', '--untracked-files=no'], opts)
  const dirty = status.ok ? status.stdout.split('\n').map(line => line.slice(3).trim()).filter(Boolean) : ['(git status failed)']
  /** @type {'merge'|'rebase'|'cherry-pick'|null} */
  let operation = null
  for (const [name, kind] of [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick']]) {
    const marker = await git(dir, ['rev-parse', '--git-path', name], opts)
    if (!marker.ok) continue
    if (await fs.lstat(path.resolve(dir, marker.stdout.trim())).then(() => true, () => false)) {
      operation = /** @type {any} */ (kind)
      break
    }
  }
  return { exists: true, branch: sym.ok && sym.stdout.trim() !== '' ? sym.stdout.trim() : null, dirty, operation }
}

/** Full sha of a local branch, or null. */
export async function branchHead(dir, branch, opts = {}) {
  assertDirectory(dir, 'dir')
  return refCommit(dir, assertBranchName(branch), opts)
}

/** Whether `branch` is already contained in `baseBranch`. */
export async function isAncestor(dir, branch, baseBranch, opts = {}) {
  assertDirectory(dir, 'dir')
  await assertBaseBranch(baseBranch, dir, opts)
  const res = await git(dir, ['merge-base', '--is-ancestor', `refs/heads/${assertBranchName(branch)}`, `refs/heads/${baseBranch}`], opts)
  return res.ok
}

/** Local branches not contained in `baseBranch`. */
export async function unmergedBranches(dir, baseBranch, opts = {}) {
  assertDirectory(dir, 'dir')
  await assertBaseBranch(baseBranch, dir, opts)
  const res = await git(dir, ['for-each-ref', `--no-merged=refs/heads/${baseBranch}`, '--format=%(refname:short)', 'refs/heads/'], opts)
  return res.ok ? res.stdout.split('\n').map(line => line.trim()).filter(Boolean) : []
}

/**
 * Rebase the worktree's branch onto the base branch. A stop is aborted, so the
 * worktree is as before.
 */
export async function rebaseOnto(worktree, baseBranch, opts = {}) {
  assertDirectory(worktree, 'worktree')
  await assertBaseBranch(baseBranch, worktree, opts)
  const o = slow(opts)
  const before = (await git(worktree, ['rev-parse', 'HEAD'], o)).stdout.trim()
  const res = await git(worktree, ['rebase', `refs/heads/${baseBranch}`], o)
  if (!res.ok) {
    const conflicts = await unmergedPaths(worktree, o)
    await git(worktree, ['rebase', '--abort'], o)
    return { ok: false, changed: false, conflicts, message: firstLine(res.stderr) || firstLine(res.stdout) }
  }
  const after = (await git(worktree, ['rev-parse', 'HEAD'], o)).stdout.trim()
  return { ok: true, changed: before !== after, conflicts: [] }
}

/** `merge --no-ff` in the main working tree. A stop is aborted. */
export async function mergeNoFf(root, branch, message, opts = {}) {
  assertDirectory(root, 'root')
  const o = slow(opts)
  const res = await git(root, ['merge', '--no-ff', '--no-edit', '-m', String(message), `refs/heads/${assertBranchName(branch)}`], o)
  if (!res.ok) {
    const conflicts = await unmergedPaths(root, o)
    await git(root, ['merge', '--abort'], o)
    return { ok: false, commit: null, conflicts, message: firstLine(res.stderr) || firstLine(res.stdout) }
  }
  const head = await git(root, ['rev-parse', 'HEAD'], o)
  return { ok: true, commit: head.stdout.trim(), conflicts: [] }
}

/** `git worktree remove` without --force: git refuses a dirty or locked tree. */
export async function removeWorktree(root, dir, opts = {}) {
  assertDirectory(root, 'root')
  assertDirectory(dir, 'dir')
  const res = await git(root, ['worktree', 'remove', dir], opts)
  return { ok: res.ok, message: res.ok ? '' : firstLine(res.stderr) || 'git worktree remove refused' }
}

/** `git branch -d`: git refuses an unmerged or checked-out branch. */
export async function deleteBranch(root, branch, opts = {}) {
  assertDirectory(root, 'root')
  const res = await git(root, ['branch', '-d', assertBranchName(branch)], opts)
  return { ok: res.ok, message: res.ok ? '' : firstLine(res.stderr) || 'git branch -d refused' }
}
```

- [ ] **Step 4: Run the tests**

Run: `node --test tests/host/git-integrate.test.mjs tests/host/git.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/git.mjs tests/host/git-integrate.test.mjs
git commit -m "feat(git): primitives to rebase, merge and clean up a task branch"
```

### Task 2: The `integrate` ledger event

**Files:**
- Modify: `src/ledger.mjs`, `src/domain.mjs`
- Test: `tests/unit/ledger.test.mjs`

**Interfaces:**
- Produces: event kind `integrate` (actor `human`, from `review` or `done`, status unchanged) with `outcome` (`INTEGRATION_OUTCOMES = ['merged', 'conflict', 'check-failed', 'blocked']`), required `text`, optional `commit` (40–64 hex) and `detail` (last 4000 characters kept). `DETAIL_MAX = 4000` exported from `src/ledger.mjs`.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/ledger.test.mjs` (import `applyCommand`, `fold` if not yet imported):

```js
test('integrate: a human record in review or done that keeps the status', () => {
  let events = []
  const push = (command) => {
    events = [...events, applyCommand(events, { at: events.length + 1, ...command })]
    return events.at(-1)
  }
  push({ kind: 'claim', taskId: 'T1', actor: 'agent', sessionId: 's1', branch: 'task/t1', worktree: '/wt' })
  push({ kind: 'submit', taskId: 'T1', actor: 'agent', sessionId: 's1', text: 'done' })
  const stopped = push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'conflict', text: 'Rebase stopped.', detail: 'conflict: a.txt' })
  assert.deepEqual([stopped.outcome, stopped.text, stopped.detail, stopped.commit], ['conflict', 'Rebase stopped.', 'conflict: a.txt', undefined])
  assert.equal(fold(events).get('T1').status, 'review')
  const merged = push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'merged', text: 'Merged.', commit: 'a'.repeat(40), detail: 'x'.repeat(5000) })
  assert.equal(merged.commit, 'a'.repeat(40))
  assert.equal(merged.detail.length, 4000)
  push({ kind: 'approve', taskId: 'T1', actor: 'human' })
  push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'merged', text: 'Cleaned up.' })
  assert.equal(fold(events).get('T1').status, 'done')

  const refuse = (command, pattern) => assert.throws(() => applyCommand(events, { at: 99, taskId: 'T1', ...command }), pattern)
  refuse({ kind: 'integrate', actor: 'agent', sessionId: 's1', outcome: 'merged', text: 'x' }, /agent cannot integrate/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'maybe', text: 'x' }, /outcome/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'merged' }, /integration summary must be non-empty/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'merged', text: 'x', commit: 'HEAD' }, /commit/)
  assert.throws(() => applyCommand([], { at: 1, kind: 'integrate', taskId: 'T2', actor: 'human', outcome: 'merged', text: 'x' }), /cannot integrate task T2 in state todo/)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/unit/ledger.test.mjs`
Expected: FAIL with `unknown command kind: integrate`.

- [ ] **Step 3: Implement**

In `src/ledger.mjs`:

1. Typedefs: add `'integrate'` to `EventKind`; add `outcome?: string, commit?: string, detail?: string` to `LedgerEvent` and `Command`.
2. Constants:

```js
/** Outcomes of one integration attempt (spec 2026-11-28-integrate-on-approval §3). */
export const INTEGRATION_OUTCOMES = Object.freeze(['merged', 'conflict', 'check-failed', 'blocked'])
/** Longest `detail` kept on an integrate event (the end is kept). */
export const DETAIL_MAX = 4000
```

3. `TRANSITIONS`: add `integrate: Object.freeze({ from: Object.freeze(['review', 'done']), to: null }),`.
4. `HUMAN_KINDS`: `new Set(['approve', 'feedback', 'release', 'reopen', 'integrate'])`.
5. In `step`, before `default:`:

```js
    case 'integrate': {
      if (prev.status !== 'review' && prev.status !== 'done') return null
      return applied(prev, ev, {})
    }
```

6. In `applyCommand`, declare next to `outText`:

```js
  /** @type {{ outcome?: string, commit?: string, detail?: string }} */
  const extra = {}
```

add the case before the closing of the `switch (kind)`:

```js
    case 'integrate': {
      if (!INTEGRATION_OUTCOMES.includes(command.outcome)) {
        throw fail('invalid-transition', `integrate outcome must be one of ${INTEGRATION_OUTCOMES.join(', ')}`)
      }
      outText = requireText('integration summary')
      extra.outcome = command.outcome
      if (command.commit !== undefined) {
        if (typeof command.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(command.commit)) throw fail('invalid-transition', 'integrate commit must be a full sha')
        extra.commit = command.commit
      }
      if (typeof command.detail === 'string' && command.detail !== '') extra.detail = command.detail.slice(-DETAIL_MAX)
      break
    }
```

after `if (outText !== undefined) event.text = outText` add `Object.assign(event, extra)`, and change the expected status:

```js
  const expectedStatus =
    kind === 'note' || kind === 'integrate'
      ? state.status
      : kind === 'reopen'
```

In `src/domain.mjs`, `ledgerEventSchema`:

```js
    kind: z.enum(['claim', 'note', 'submit', 'block', 'unblock', 'approve', 'feedback', 'release', 'reopen', 'integrate']),
```

and after `text: z.string().optional(),`:

```js
    outcome: z.enum(['merged', 'conflict', 'check-failed', 'blocked']).optional(),
    commit: z.string().optional(),
    detail: z.string().optional(),
```

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ledger.mjs src/domain.mjs tests/unit/ledger.test.mjs
git commit -m "feat(ledger): integrate event records each merge attempt"
```

### Task 3: Service — target, integration, mergeable, check command, progress

**Files:**
- Modify: `src/service.mjs`, `src/config.mjs`, `src/domain.mjs`, `src/api.mjs`, `index.mjs`
- Test: `tests/unit/service.test.mjs`, `tests/host/api.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `TaskView` gains `target: { branch: string, worktree: string|null } | null`, `integration: { outcome, text, at, commit?, detail? } | null`, `mergeable: boolean`.
  - `BoardView` gains `integrating: { taskId: string, step: string } | null`; `ProjectView` gains `verifyCommand: string`.
  - `service.setIntegrating(projectId, value|null)`, `service.integrationTarget({ projectId, taskId }): Promise<{ task: TaskView, project: { commonDir, baseBranch, verifyCommand } }>`, `service.recordIntegration({ projectId, taskId, outcome, text, commit?, detail? }): Promise<BoardView>`, `service.approve({ projectId, taskId, merged? })`, `service.setProjectSettings(projectId, { verifyCommand })`.
  - `approvalMessage(task, merged?)` with `merged = { base, commit, notes: string[] }`.
  - Config `verifyTimeoutMs` (default 600000, min 1000).

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/service.test.mjs`:

```js
test('task views carry the target branch, the last integration and mergeable', async () => {
  const git = fakeGit()
  git.unmergedBranches = async () => ['feat/a']
  const { service, projectId } = setup({ git })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  let task = (await service.refresh(projectId, { force: true })).milestones[0].tasks[0]
  assert.deepEqual([task.target, task.integration, task.mergeable], [{ branch: 'feat/a', worktree: '/worktrees/demo-a' }, null, false])
  await service.recordIntegration({ projectId, taskId: 'M1.1', outcome: 'conflict', text: 'Rebase stopped.', detail: 'conflict: a.txt' })
  await service.approve({ projectId, taskId: 'M1.1' })
  task = (await service.refresh(projectId, { force: true })).milestones[0].tasks[0]
  assert.equal(task.status, 'done')
  assert.deepEqual(task.target, { branch: 'feat/a', worktree: '/worktrees/demo-a' }, 'a done task keeps its last claim as target')
  assert.deepEqual([task.integration.outcome, task.integration.text, task.integration.detail], ['conflict', 'Rebase stopped.', 'conflict: a.txt'])
  assert.equal(task.mergeable, true)
  git.unmergedBranches = async () => []
  assert.equal((await service.refresh(projectId, { force: true })).milestones[0].tasks[0].mergeable, false)
})

test('integrationTarget answers the task and the project facts', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const { task, project } = await service.integrationTarget({ projectId, taskId: 'M1.1' })
  assert.deepEqual([task.id, task.status, project.commonDir, project.baseBranch, project.verifyCommand], ['M1.1', 'in_progress', REPO.commonDir, 'main', ''])
  await assert.rejects(service.integrationTarget({ projectId, taskId: 'M9.9' }), error => error.code === 'unknown-task')
})

test('verifyCommand is a project setting shown on the view', async () => {
  const { service, projectId } = setup()
  assert.equal((await service.setProjectSettings(projectId, { verifyCommand: '  npm test  ' })).project.verifyCommand, 'npm test')
  assert.equal((await service.setProjectSettings(projectId, { verifyCommand: '' })).project.verifyCommand, '')
  for (const bad of ['a\nb', 'x'.repeat(1001), 'a\0b', 42]) {
    await assert.rejects(service.setProjectSettings(projectId, { verifyCommand: bad }), error => error.code === 'bad-request', JSON.stringify(bad))
  }
})

test('setIntegrating publishes the running step on the view', async () => {
  const { service, projectId } = setup()
  await service.refresh(projectId, { force: true })
  const seen = []
  const off = service.subscribe(projectId, view => seen.push(view.integrating))
  service.setIntegrating(projectId, { taskId: 'M1.1', step: 'rebase' })
  assert.deepEqual(service.view(projectId).integrating, { taskId: 'M1.1', step: 'rebase' })
  service.setIntegrating(projectId, null)
  off()
  assert.deepEqual(seen, [{ taskId: 'M1.1', step: 'rebase' }, null])
  assert.equal((await service.refresh(projectId, { force: true })).integrating, null)
})

test('approvalMessage reports the merge and the cleanup', () => {
  const base = '[Roadmap review] Approved M1.1 "CI": the task is done and your claim is released. Do not change this task further.'
  assert.equal(approvalMessage({ id: 'M1.1', title: 'CI' }), base)
  assert.equal(approvalMessage({ id: 'M1.1', title: 'CI' }, { base: 'main', commit: 'abcdef1234', notes: ['Removed worktree /wt.', 'Deleted branch task/m1-1.'] }),
    `${base}\nMerged into main as abcdef1.\nRemoved worktree /wt.\nDeleted branch task/m1-1.`)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/service.test.mjs`
Expected: FAIL (`service.recordIntegration is not a function`, missing fields).

- [ ] **Step 3: Config**

In `src/config.mjs`: add `verifyTimeoutMs: 600_000,` to `DEFAULT_CONFIG` and `['verifyTimeoutMs', 1000]` to `NUMBERS`. In `index.mjs`'s `Config` schema add `verifyTimeoutMs: z.number().min(1000).default(600000),`.

- [ ] **Step 4: Service**

In `src/service.mjs`:

1. Typedefs: `TaskView` gains `target`, `integration`, `mergeable`; `ProjectView` gains `verifyCommand: string`; `BoardView` gains `integrating`; `ProjectRecord` gains `verifyCommand?: string`; `Telemetry` gains `unmerged: string[]`.

2. `approvalMessage`:

```js
/**
 * Text of the follow-up message delivered to the claimant when a human approves its task.
 * @param {{ id: string, title: string }} task
 * @param {{ base: string, commit: string, notes?: string[] }} [merged] the merge, when the board merged the branch
 * @returns {string}
 */
export function approvalMessage(task, merged) {
  const head = `[Roadmap review] Approved ${task.id} "${task.title}": the task is done and your claim is released. Do not change this task further.`
  if (merged === undefined || merged === null) return head
  return [head, `Merged into ${merged.base} as ${String(merged.commit).slice(0, 7)}.`, ...(merged.notes ?? [])].join('\n')
}
```

3. Above `deriveView`, add:

```js
/** A recorded branch, unless it is a detached HEAD marker. @param {unknown} branch */
const ownBranch = branch => (typeof branch === 'string' && branch !== '' && !branch.startsWith('HEAD@') ? branch : null)

/**
 * The branch and worktree a task's work lives on: its claim, or for a task
 * without one (done, released) its last claim, archived or not.
 * @param {TaskState|undefined} state @param {import('./ledger.mjs').Checkpoint|undefined} checkpoint
 */
function targetOf(state, checkpoint) {
  const claimant = state?.lastClaimant ?? null
  const claim = state?.claim ?? (claimant === null ? null : (findRawClaim(state.events, claimant) ?? checkpointClaim(checkpoint, claimant) ?? null))
  const branch = ownBranch(claim?.branch)
  if (branch === null) return null
  return { branch, worktree: typeof claim.worktree === 'string' && claim.worktree !== '' ? claim.worktree : null }
}

/** The last integrate event of a task, as the card shows it. @param {TaskState|undefined} state */
function integrationOf(state) {
  const event = state?.events?.findLast(ev => ev.kind === 'integrate')
  if (event === undefined) return null
  return {
    outcome: event.outcome ?? null,
    text: event.text ?? '',
    at: event.at,
    ...(typeof event.commit === 'string' ? { commit: event.commit } : {}),
    ...(typeof event.detail === 'string' ? { detail: event.detail } : {}),
  }
}
```

4. In `deriveView`, add to the object `taskView` returns (after `timeline`):

```js
      target: targetOf(state, record.checkpoints?.find(entry => entry.taskId === task.id)),
      integration: integrationOf(state),
      mergeable: false,
```

and the same three fields (with `taskId` instead of `task.id`) to the `removedTasks.push({ … })` object. Add `verifyCommand: record.verifyCommand ?? ''` to the returned `project`, and `integrating: null` to the returned view. In `emptyView`, add `verifyCommand: ''` to `project` and `integrating: null` to the view.

5. `readRoadmap` reads the unmerged branches too:

```js
  async function readRoadmap(record) {
    let unmerged = []
    if (typeof git.unmergedBranches === 'function') {
      try {
        unmerged = await git.unmergedBranches(record.commonDir, record.baseBranch, gitOptions)
      } catch (error) {
        logger?.warn?.(`roadmap-board: cannot list unmerged branches: ${String(error?.message ?? error)}`)
      }
    }
    let file = null
    try {
      file = await git.readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions)
    } catch (error) {
      logger?.warn?.(`roadmap-board: cannot read ${record.roadmapPath} on ${record.baseBranch}: ${String(error?.message ?? error)}`)
    }
    if (file === null || file === undefined || typeof file.text !== 'string') {
      return { parsed: blankRoadmap(), commit: null, missing: true, unmerged }
    }
    return { parsed: parseRoadmap(file.text), commit: file.commit ?? null, missing: false, unmerged }
  }
```

6. `viewOf` sets `mergeable`:

```js
  function viewOf(record, telemetry) {
    const view = deriveView(telemetry.parsed, record)
    view.project.baseCommit = telemetry.commit
    const unmerged = new Set(telemetry.unmerged ?? [])
    for (const task of [...view.milestones.flatMap(milestone => milestone.tasks), ...view.removedTasks]) {
      task.mergeable = task.status === 'done' && task.target !== null && task.target.branch !== record.baseBranch && unmerged.has(task.target.branch)
    }
    if (telemetry.missing) {
```

(the rest of `viewOf` unchanged).

7. `publish` stamps the in-memory progress:

```js
  function publish(projectId, view) {
    const state = liveOf(projectId)
    const shown = { ...view, integrating: state.integrating ?? null }
    state.view = shown
    for (const fn of [...state.subscribers]) {
      try {
        fn(shown)
      } catch (error) {
        logger?.warn?.(`roadmap-board: subscriber failed: ${String(error?.message ?? error)}`)
      }
    }
    return shown
  }
```

and add `integrating: null` to the `LiveState` initial object in `liveOf`.

8. `setProjectSettings`: before `await table.put(projectId, next)`, add:

```js
        if (settings.verifyCommand !== undefined) {
          const command = settings.verifyCommand
          if (typeof command !== 'string' || command.length > 1000 || /[\0\r\n]/.test(command)) {
            throw new RoadmapError('bad-request', 'verifyCommand must be one line of at most 1000 characters.', 400)
          }
          if (command.trim() === '') delete next.verifyCommand
          else next.verifyCommand = command.trim()
        }
```

and widen its JSDoc/typedef to `{ baseBranch?, roadmapPath?, verifyCommand? }`. In `src/domain.mjs`'s `projectRecord`, add `verifyCommand: z.string().optional(),`.

9. Add to the returned `api` object, after `approve`:

```js
    /** In-memory progress of the running integration (spec §3); republishes the view. */
    setIntegrating(projectId, value) {
      requireRecord(projectId)
      const state = liveOf(projectId)
      state.integrating = value === null || value === undefined ? null : { taskId: String(value.taskId), step: String(value.step) }
      return publish(projectId, state.view)
    },

    /** The task and project facts an integration needs, read now. */
    async integrationTarget({ projectId, taskId }) {
      const record = requireRecord(projectId)
      const view = await refresh(projectId, { force: true })
      const { task } = findTask(view, String(taskId ?? ''))
      return { task, project: { commonDir: record.commonDir, baseBranch: record.baseBranch, verifyCommand: record.verifyCommand ?? '' } }
    },

    /**
     * Record one integration attempt on the task's timeline. The parameter is
     * renamed so it does not shadow the service's `commit` function.
     */
    recordIntegration({ projectId, taskId, outcome, text, commit: mergeCommit, detail }) {
      return commit(projectId, [{
        kind: 'integrate', taskId: String(taskId ?? ''), actor: 'human', outcome, text,
        ...(mergeCommit === undefined ? {} : { commit: mergeCommit }),
        ...(detail === undefined ? {} : { detail }),
      }])
    },
```

10. `approve` takes the merge and passes it to the message:

```js
    async approve({ projectId, taskId, merged }) {
```

and `approvalMessage({ id, title }, merged)`.

- [ ] **Step 5: Settings over HTTP**

In `src/api.mjs`, the settings route becomes:

```js
      const patch = {
        baseBranch: optionalString(body, 'baseBranch'),
        roadmapPath: optionalString(body, 'roadmapPath'),
        verifyCommand: optionalString(body, 'verifyCommand'),
      }
      if (patch.baseBranch === undefined && patch.roadmapPath === undefined && patch.verifyCommand === undefined) {
        throw badRequest('Provide "baseBranch", "roadmapPath" or "verifyCommand".')
      }
      for (const field of ['baseBranch', 'roadmapPath']) {
        if (patch[field] !== undefined && patch[field].trim() === '') throw badRequest(`"${field}" must not be empty.`)
      }
```

Append to `tests/host/api.test.mjs` a test that `PUT /projects/proj-a/settings` with `{ verifyCommand: '' }` reaches `service.setProjectSettings` with `{ verifyCommand: '' }` (use the fake service's `lastCall('setProjectSettings')`), and that `{}` is still 400.

- [ ] **Step 6: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS. Existing tests that `deepEqual` a whole view or task need the new fields (`target`, `integration`, `mergeable`, `verifyCommand`, `integrating`); add them to those expectations.

```bash
git add src/service.mjs src/config.mjs src/domain.mjs src/api.mjs index.mjs tests/unit/service.test.mjs tests/host/api.test.mjs
git commit -m "feat(service): task target, integration outcome, mergeable and check command"
```

### Task 4: The integrator, routes and wiring

**Files:**
- Create: `src/integrate.mjs`
- Modify: `src/api.mjs`, `src/errors.mjs`, `index.mjs`
- Test: `tests/host/integrate.test.mjs` (new), `tests/host/api.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `runCheck(command, cwd, { timeoutMs }): Promise<{ ok: boolean, output: string }>`, `createIntegrator({ service, config, git?, check?, logger? })` with `approve({ projectId, taskId }): Promise<boolean>` (false: no own branch, approve the old way), `merge({ projectId, taskId }): Promise<void>`, `settled(projectId): Promise<void>`. Errors `integration-running` 409, `not-integrable` 409. HTTP: approve answers 202 + BoardView when integrating; `POST /tasks/:id/merge` → 202 + BoardView.

- [ ] **Step 1: Write the failing end-to-end tests**

Create `tests/host/integrate.test.mjs`:

```js
/** Merging approved work end to end: real git, real service (spec 2026-11-28-integrate-on-approval). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { resolveConfig } from '../../src/config.mjs'
import { createIntegrator } from '../../src/integrate.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable } from '../../src/store.mjs'

const ROADMAP = '# Roadmap: Demo\n\n## M1: Foundation\n\n### M1.1: CI setup\n- Depends: —\n\n### M1.2: Schema\n- Depends: —\n'

async function fixture(t, { verifyCommand = '' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'm1-1')
  const branch = 'task/m1-1-ci-setup'
  fs.mkdirSync(main)
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  run(main, 'init', '-qb', 'main')
  run(main, 'config', 'user.email', 'a@b')
  run(main, 'config', 'user.name', 't')
  fs.writeFileSync(path.join(main, 'ROADMAP.md'), ROADMAP)
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n')
  run(main, 'add', '.')
  run(main, 'commit', '-qm', 'init')
  run(main, 'worktree', 'add', '-q', '-b', branch, wt, 'main')
  const commit = (cwd, file, text, message) => {
    fs.writeFileSync(path.join(cwd, file), text)
    run(cwd, 'add', '.')
    run(cwd, 'commit', '-qm', message)
  }
  const delivered = []
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({ gitTimeoutMs: 20_000 }),
    deliverFeedback: async (sessionId, message) => { delivered.push({ sessionId, message }); return { ok: true } },
    logger: { info() {}, warn() {} },
  })
  const projectId = await service.projectForCwd(main)
  if (verifyCommand !== '') await service.setProjectSettings(projectId, { verifyCommand })
  const integrator = createIntegrator({ service, config: resolveConfig({ gitTimeoutMs: 20_000, verifyTimeoutMs: 20_000 }), logger: { warn() {} } })
  const submitTask = async () => {
    await service.claim({ sessionId: 's1', cwd: wt, taskId: 'M1.1' })
    await service.submit({ sessionId: 's1', cwd: wt, taskId: 'M1.1', text: 'done' })
  }
  const taskNow = async () => (await service.refresh(projectId, { force: true })).milestones[0].tasks[0]
  const approve = async () => {
    assert.equal(await integrator.approve({ projectId, taskId: 'M1.1' }), true)
    await integrator.settled(projectId)
    return taskNow()
  }
  return { root, main, wt, branch, run, commit, service, projectId, integrator, submitTask, taskNow, approve, delivered }
}

test('approve rebases, checks, merges, cleans up and records', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo checked >> ../../check.log' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const task = await f.approve()
  assert.equal(task.status, 'done')
  assert.equal(task.integration.outcome, 'merged')
  assert.match(task.integration.detail, /Removed worktree/)
  assert.match(task.integration.detail, /Deleted branch task\/m1-1-ci-setup/)
  assert.equal(f.run(f.main, 'log', '-1', '--format=%s'), 'Merge M1.1 CI setup')
  assert.equal(f.run(f.main, 'rev-list', '--parents', '-n1', 'HEAD').split(' ').length, 3)
  assert.ok(fs.existsSync(path.join(f.main, 'b.txt')))
  assert.equal(fs.existsSync(f.wt), false)
  assert.equal(f.run(f.main, 'branch', '--list', f.branch), '')
  assert.equal(fs.readFileSync(path.join(f.root, 'check.log'), 'utf8'), 'checked\n')
  assert.match(f.delivered.at(-1).message, /Merged into main as [0-9a-f]{7}\./)
  assert.deepEqual(task.timeline.slice(-2).map(event => event.kind), ['integrate', 'approve'])
})

test('no check runs when the rebase changes nothing', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo checked >> ../../check.log' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  assert.equal((await f.approve()).integration.outcome, 'merged')
  assert.equal(fs.existsSync(path.join(f.root, 'check.log')), false)
})

test('a rebase conflict leaves the task in review and changes nothing', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  await f.submitTask()
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'conflict'])
  assert.match(task.integration.detail, /conflict: a\.txt/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.ok(fs.existsSync(f.wt))
  assert.notEqual(f.run(f.main, 'branch', '--list', f.branch), '')
})

test('a failed check stops before the merge; the branch keeps the rebase', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo boom; exit 3' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'check-failed'])
  assert.match(task.integration.detail, /exit code 3/)
  assert.match(task.integration.detail, /boom/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.ok(fs.existsSync(path.join(f.wt, 'c.txt')), 'the task branch was rebased')
})

test('a dirty main working tree blocks the merge', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'local edit\n')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'blocked'])
  assert.match(task.integration.text, /uncommitted changes: a\.txt/)
  assert.ok(fs.existsSync(f.wt))
})

test('an already merged branch is only cleaned up; a refused cleanup is reported', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.run(f.main, 'merge', '--no-ff', '-qm', 'merged by hand', f.branch)
  fs.writeFileSync(path.join(f.wt, 'scratch.txt'), 'keep')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['done', 'merged'])
  assert.match(task.integration.text, /already in main/)
  assert.match(task.integration.detail, /Kept worktree/)
  assert.match(task.integration.detail, /Kept branch/)
  assert.ok(fs.existsSync(path.join(f.wt, 'scratch.txt')))
})

test('Merge on a done task integrates its branch; one integration per project', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 1' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  await f.service.approve({ projectId: f.projectId, taskId: 'M1.1' })
  assert.equal((await f.taskNow()).mergeable, true)
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  await f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1' })
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1' }), error => error.code === 'integration-running')
  assert.deepEqual(f.service.view(f.projectId).integrating?.taskId, 'M1.1')
  await f.integrator.settled(f.projectId)
  const task = await f.taskNow()
  assert.deepEqual([task.status, task.integration.outcome, task.mergeable], ['done', 'merged', false])
  assert.equal(f.service.view(f.projectId).integrating, null)
})

test('a task without its own branch is approved the old way', async (t) => {
  const f = await fixture(t)
  await f.service.claim({ sessionId: 's2', cwd: f.main, taskId: 'M1.2' })
  await f.service.submit({ sessionId: 's2', cwd: f.main, taskId: 'M1.2', text: 'done' })
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.2' }), false)
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.2' }), error => error.code === 'invalid-transition' || error.code === 'not-integrable')
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/host/integrate.test.mjs`
Expected: FAIL with `Cannot find module '…/src/integrate.mjs'`.

- [ ] **Step 3: Register the error codes**

Append to `STATUS_BY_CODE`:

```js
  'integration-running': 409,
  'not-integrable': 409,
```

- [ ] **Step 4: Write `src/integrate.mjs`**

```js
/**
 * Merge an approved task's branch into the base branch and clean up
 * (docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md §2):
 * preflight → rebase → check → merge --no-ff → cleanup → record.
 * One integration runs per project; it continues after the HTTP answer and
 * reports its step through `service.setIntegrating`.
 */
import { execFile } from 'node:child_process'

import { fail } from './errors.mjs'
import * as gitModule from './git.mjs'
import { DETAIL_MAX } from './ledger.mjs'

/** The end of a long text, at most `max` characters. */
export function tail(text, max = DETAIL_MAX) {
  const value = String(text ?? '')
  return value.length <= max ? value : `…${value.slice(-(max - 1))}`
}

/**
 * Run the project's check in a shell in `cwd`. Never throws.
 * @param {string} command @param {string} cwd @param {{ timeoutMs: number }} options
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export function runCheck(command, cwd, { timeoutMs }) {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', command], { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`
      if (error === null) return resolve({ ok: true, output: tail(output) })
      const reason = error.killed || error.signal ? `timed out after ${timeoutMs} ms` : `exit code ${String(error.code)}`
      resolve({ ok: false, output: tail(`${reason}\n${output}`) })
    })
  })
}

/** @param {{ message?: string, conflicts: string[] }} result */
const conflictDetail = result => [result.message, ...result.conflicts.map(file => `conflict: ${file}`)].filter(Boolean).join('\n')

/** @param {{ exists: boolean, branch: string|null, dirty: string[], operation: string|null }} status @param {string} branch */
function notReady(status, branch) {
  if (status.operation !== null) return `a ${status.operation} is in progress`
  if (status.branch !== branch) return `it is on ${status.branch ?? 'a detached HEAD'}, not ${branch}`
  if (status.dirty.length > 0) return `it has uncommitted changes: ${status.dirty.slice(0, 10).join(', ')}`
  return null
}

/**
 * @param {object} options
 * @param {any} options.service RoadmapService
 * @param {{ gitTimeoutMs: number, verifyTimeoutMs: number }} options.config
 * @param {typeof gitModule} [options.git]
 * @param {typeof runCheck} [options.check]
 * @param {{ warn?: Function }} [options.logger]
 */
export function createIntegrator({ service, config, git = gitModule, check = runCheck, logger } = {}) {
  const gitOptions = { timeoutMs: config.gitTimeoutMs }
  /** @type {Map<string, Promise<void>>} */
  const running = new Map()

  /**
   * Check the board side, then start the run in the background.
   * @param {string} projectId @param {string} taskId @param {'approve'|'merge'} mode
   * @returns {Promise<boolean>} false when the task has no own branch (approve only)
   */
  async function begin(projectId, taskId, mode) {
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    const { task, project } = await service.integrationTarget({ projectId, taskId })
    const wanted = mode === 'approve' ? 'review' : 'done'
    if (task.status !== wanted) throw fail('invalid-transition', `Task ${task.id} is ${task.status}, not ${wanted}.`)
    if (task.target === null || task.target.branch === project.baseBranch) {
      if (mode === 'approve') return false
      throw fail('not-integrable', `Task ${task.id} has no branch of its own to merge.`)
    }
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    service.setIntegrating(projectId, { taskId: task.id, step: 'preflight' })
    const job = run(projectId, task, project, mode)
      .catch(error => logger?.warn?.(`roadmap-board: merging ${task.id} failed: ${String(error?.stack ?? error)}`))
      .finally(() => {
        running.delete(projectId)
        service.setIntegrating(projectId, null)
      })
    running.set(projectId, job)
    return true
  }

  /** @param {string} projectId @param {any} task @param {{ commonDir: string, baseBranch: string, verifyCommand: string }} project @param {'approve'|'merge'} mode */
  async function run(projectId, task, project, mode) {
    const { branch, worktree } = task.target
    const base = project.baseBranch
    const step = name => service.setIntegrating(projectId, { taskId: task.id, step: name })
    const record = (outcome, text, extra = {}) => service.recordIntegration({ projectId, taskId: task.id, outcome, text, ...extra })

    const root = git.mainWorktreeRoot(project.commonDir)
    if (root === null) return record('blocked', 'The repository has no main working tree (bare repository). Nothing was changed.')
    const main = await git.worktreeStatus(root, gitOptions)
    const mainProblem = notReady(main, base)
    if (mainProblem !== null) return record('blocked', `The main working tree ${root} is not ready: ${mainProblem}. Nothing was changed.`)
    if (await git.branchHead(root, branch, gitOptions) === null) return record('blocked', `Branch ${branch} does not exist. Nothing was changed.`)
    const tree = typeof worktree === 'string' && worktree !== '' ? await git.worktreeStatus(worktree, gitOptions) : { exists: false }
    if (tree.exists) {
      const problem = notReady(/** @type {any} */ (tree), branch)
      if (problem !== null) return record('blocked', `The task worktree ${worktree} is not ready: ${problem}. Nothing was changed.`)
    }

    const already = await git.isAncestor(root, branch, base, gitOptions)
    let rebased = false
    if (!already && tree.exists) {
      step('rebase')
      const result = await git.rebaseOnto(worktree, base, gitOptions)
      if (!result.ok) return record('conflict', `Rebasing ${branch} onto ${base} stopped; it was aborted and nothing changed.`, { detail: conflictDetail(result) })
      rebased = result.changed
    }
    if (rebased && project.verifyCommand !== '') {
      step('check')
      const checked = await check(project.verifyCommand, worktree, { timeoutMs: config.verifyTimeoutMs })
      if (!checked.ok) return record('check-failed', `The check failed after rebasing ${branch} onto ${base}; nothing was merged. The branch keeps the rebase.`, { detail: checked.output })
    }

    let commit
    if (already) {
      commit = await git.branchHead(root, base, gitOptions)
    } else {
      step('merge')
      const merged = await git.mergeNoFf(root, branch, `Merge ${task.id} ${task.title}`, gitOptions)
      if (!merged.ok) return record('conflict', `Merging ${branch} into ${base} stopped; it was aborted.`, { detail: conflictDetail(merged) })
      commit = merged.commit
    }

    step('cleanup')
    const notes = []
    if (tree.exists) {
      const removed = await git.removeWorktree(root, worktree, gitOptions)
      notes.push(removed.ok ? `Removed worktree ${worktree}.` : `Kept worktree ${worktree}: ${removed.message}`)
    }
    const deleted = await git.deleteBranch(root, branch, gitOptions)
    notes.push(deleted.ok ? `Deleted branch ${branch}.` : `Kept branch ${branch}: ${deleted.message}`)

    await record('merged', already ? `${branch} was already in ${base}.` : `Merged ${branch} into ${base} as ${String(commit).slice(0, 7)}.`, { commit, detail: notes.join('\n') })
    if (mode === 'approve') {
      try {
        await service.approve({ projectId, taskId: task.id, merged: { base, commit, notes } })
      } catch (error) {
        logger?.warn?.(`roadmap-board: ${task.id} was merged but could not be approved: ${String(error?.message ?? error)}`)
      }
    }
  }

  return {
    /** @param {{ projectId: string, taskId: string }} op @returns {Promise<boolean>} */
    approve: ({ projectId, taskId }) => begin(String(projectId), String(taskId), 'approve'),
    /** @param {{ projectId: string, taskId: string }} op */
    async merge({ projectId, taskId }) {
      await begin(String(projectId), String(taskId), 'merge')
    },
    /** Resolves when the project's running integration (if any) has finished. */
    settled: projectId => running.get(String(projectId)) ?? Promise.resolve(),
  }
}
```

- [ ] **Step 5: Routes**

In `src/api.mjs`:

1. Accept `integrator` in the options (JSDoc and destructuring).
2. Change the task route regex to `/^\/tasks\/([^/]+)\/(approve|feedback|release|reopen|merge)$/` and inside it:

```js
      if (action === 'approve') {
        if (integrator !== undefined && integrator !== null && await integrator.approve({ projectId, taskId })) {
          return sendJson(res, 202, service.view(projectId))
        }
        return sendJson(res, 200, await service.approve({ projectId, taskId }))
      }
      if (action === 'merge') {
        if (integrator === undefined || integrator === null) throw fail('not-integrable', 'Merging is not available on this Host.')
        await integrator.merge({ projectId, taskId })
        return sendJson(res, 202, service.view(projectId))
      }
```

Append to `tests/host/api.test.mjs` (extend `startServer` to pass `integrator`):

```js
test('approve with an integrator answers 202 when it merges, 200 when it does not', async () => {
  const calls = []
  const integrator = {
    approve: async ({ taskId }) => { calls.push(['approve', taskId]); return taskId === 'M1.1' },
    merge: async ({ taskId }) => { calls.push(['merge', taskId]) },
  }
  const { origin, service } = await server({ integrator })
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a' })).status, 202)
  assert.equal((await request(origin, 'POST', '/tasks/M1.2/approve', { projectId: 'proj-a' })).status, 200)
  assert.equal(service.lastCall('approve').args[0].taskId, 'M1.2')
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/merge', { projectId: 'proj-a' })).status, 202)
  assert.deepEqual(calls, [['approve', 'M1.1'], ['approve', 'M1.2'], ['merge', 'M1.1']])
})
```

(If the fake service has no `view` method answering a BoardView, add `view: projectId => view(projectId)` to it.)

- [ ] **Step 6: Wire it**

In `index.mjs`: import `./src/integrate.mjs` in the `Promise.all`, then after `host.service = service`:

```js
    // Approve merges the task branch and cleans up (M8.1).
    const integrator = createIntegrator({ service, config, logger: { warn: log } })
    host.integrator = integrator
```

and pass `integrator` to `createApiHandler`.

- [ ] **Step 7: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add src/integrate.mjs src/api.mjs src/errors.mjs index.mjs tests/host/integrate.test.mjs tests/host/api.test.mjs
git commit -m "feat: merge a task branch and clean up when the human approves"
```

### Task 5: Documents and rules

**Files:**
- Modify: `AGENTS.md`, `README.md`, `SPEC.md`, `CONTRACTS.md`, `docs/superpowers/specs/2026-11-26-start-and-activity-design.md`, `docs/superpowers/plans/2026-11-28-agent-directory.md`

- [ ] **Step 1: Update the rules and docs**

- `AGENTS.md`, "Repo rules": replace the last bullet with
  `- Do not delete records, worktrees, or branches, and do not change the installed plugin or profile, without explicit human approval. Approving or merging a task on the board is that approval for exactly the worktree and branch its confirmation names; the board then merges and cleans up. Agents never merge to main or delete them themselves.`
- `docs/superpowers/specs/2026-11-26-start-and-activity-design.md`, §1 "Errors and safety": after "The plugin never deletes worktrees, branches, or sessions automatically." add "Since M8 (`2026-11-28-integrate-on-approval-design.md`), a human-confirmed Approve or Merge removes the task's worktree and deletes its branch with git's safe commands; sessions are still kept."
- `README.md`: new section `## Approve merges the task` (rebase → check → merge `--no-ff` → cleanup; the check command in settings; conflicts and failed checks shown on the card; the Merge button for done tasks; no push).
- `SPEC.md` §5: the `integrate` event; §9: event fields `outcome`, `commit`, `detail`, task view `target`, `integration`, `mergeable`, view `integrating`, project `verifyCommand`; §10: approve 202, `POST /tasks/:id/merge`, settings `verifyCommand`, codes `integration-running`, `not-integrable`; §11: `verifyTimeoutMs`.
- `CONTRACTS.md`: `src/integrate.mjs` and the new `src/git.mjs` exports.
- `docs/superpowers/plans/2026-11-28-agent-directory.md`, Task 3 Step 5: add "If `mainWorktreeRoot` already exists in `src/git.mjs` (M8.1), keep it and only add `projectRoot` to the service."

- [ ] **Step 2: Commit**

```bash
git add AGENTS.md README.md SPEC.md CONTRACTS.md docs/superpowers/specs/2026-11-26-start-and-activity-design.md docs/superpowers/plans/2026-11-28-agent-directory.md
git commit -m "docs: approving a task merges and cleans up"
```

**M8.1 gate:** code review, then QA against M8.1's Done-when: run `tests/host/integrate.test.mjs` and `tests/host/git-integrate.test.mjs`, plus one manual run on a disposable fixture (approve via `POST /tasks/:id/approve` on a dev Host) checking `git log --graph`, `git worktree list` and `git branch` before and after. Evidence: test output and the commands' output.

---

# M8.2 — Approve and merge from the board

### Task 6: Confirmation, progress, outcome, Merge and the check command

**Files:**
- Modify: `client.js`, `locale/en.json`, `locale/vi.json`
- Test: `tests/unit/client.test.mjs`

**Interfaces:**
- Consumes: Task 3 view fields, Task 4 routes.
- Produces (client): `IntegratePlan({ task, project, mode, busy, t, onConfirm, onCancel })`, `IntegrationStatus({ task, integrating, t })`, `handlers.merge(id)`, `handlers.integrating`, `handlers.project`; the settings form's `verifyCommand` field. Test hooks: `integratePlan`, `integrationStatus`, `requests.task(id, 'merge')` (already generic).

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/client.test.mjs`:

```js
const PROJECT = { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abc', verifyCommand: 'npm test' }
const REVIEW_TASK = {
  id: 'M1.1', title: 'CI', status: 'review', target: { branch: 'task/m1-1-ci', worktree: '/w/repo-worktrees/m1-1' },
  integration: null, mergeable: false,
}

test('the merge plan names the branch, base, check, worktree and branch to delete', () => {
  const t = translate(locales.en)
  const text = textOf(face.testHooks().integratePlan({ task: REVIEW_TASK, project: PROJECT, mode: 'approve', busy: false, t, onConfirm() {}, onCancel() {} }))
  assert.match(text, /Rebase task\/m1-1-ci onto main, then merge it with a merge commit\./)
  assert.match(text, /npm test/)
  assert.match(text, /Remove worktree \/w\/repo-worktrees\/m1-1\./)
  assert.match(text, /Delete branch task\/m1-1-ci\./)
  assert.match(text, /Approve and merge/)
  const noCheck = textOf(face.testHooks().integratePlan({ task: { ...REVIEW_TASK, target: { branch: 'b', worktree: null } }, project: { ...PROJECT, verifyCommand: '' }, mode: 'merge', busy: false, t, onConfirm() {}, onCancel() {} }))
  assert.match(noCheck, /No check command is set/)
  assert.doesNotMatch(noCheck, /Remove worktree/)
})

test('the integration status shows progress, then the outcome', () => {
  const t = translate(locales.en)
  const hooks = face.testHooks()
  assert.match(textOf(hooks.integrationStatus({ task: REVIEW_TASK, integrating: { taskId: 'M1.1', step: 'rebase' }, t })), /Merging: rebasing…/)
  const conflict = { ...REVIEW_TASK, integration: { outcome: 'conflict', text: 'Rebasing stopped.', detail: 'conflict: a.txt', at: 1 } }
  const text = textOf(hooks.integrationStatus({ task: conflict, integrating: null, t }))
  assert.match(text, /Conflict — not merged/)
  assert.match(text, /conflict: a\.txt/)
  const merged = { ...REVIEW_TASK, status: 'done', integration: { outcome: 'merged', text: 'Merged.', commit: 'abcdef1234', detail: 'Removed worktree /w.', at: 2 } }
  assert.match(textOf(hooks.integrationStatus({ task: merged, integrating: null, t })), /Merged as abcdef1/)
  assert.equal(hooks.integrationStatus({ task: { ...REVIEW_TASK }, integrating: null, t }), null)
})

test('the integration copy renders in Vietnamese', () => {
  const t = translate(locales.vi)
  assert.match(textOf(face.testHooks().integrationStatus({ task: REVIEW_TASK, integrating: { taskId: 'M1.1', step: 'check' }, t })), /Đang merge: chạy lệnh kiểm tra…/)
})

test('merge posts to /tasks/:id/merge', async () => {
  requests.length = 0
  face.testHooks().reset('s1')
  const store = face.testHooks().store('s1')
  store.projectId = 'p1'
  await face.testHooks().requests.task('M1.1', 'merge', {}, 's1').catch(() => {})
  const last = requests.at(-1)
  assert.deepEqual([last.method, last.url, JSON.parse(last.body)], ['POST', '/api/roadmap-board/tasks/M1.1/merge', { projectId: 'p1' }])
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/client.test.mjs`
Expected: FAIL with `integratePlan is not a function`.

- [ ] **Step 3: Components**

In `client.js`, add before `ReviewBox`:

```js
    /** What Approve or Merge will do; confirming is the human's consent to the deletions (spec §1). */
    function IntegratePlan({ task, project, mode, busy, t, onConfirm, onCancel }) {
      const branch = String(task.target?.branch ?? '')
      const worktree = typeof task.target?.worktree === 'string' && task.target.worktree !== '' ? task.target.worktree : null
      const command = typeof project?.verifyCommand === 'string' ? project.verifyCommand : ''
      const base = String(project?.baseBranch ?? 'main')
      return h('div', { className: 'rb-card rb-integrate-plan', role: 'group', 'aria-label': t('integrate.planTitle') },
        h('h4', { className: 'rb-section-title' }, t('integrate.planTitle')),
        h('ul', { className: 'rb-integrate-steps' },
          h('li', null, t('integrate.planMerge', { branch, base })),
          h('li', null, command === '' ? t('integrate.planNoCheck') : t('integrate.planCheck', { command })),
          worktree === null ? null : h('li', null, t('integrate.planRemove', { path: worktree })),
          h('li', null, t('integrate.planDelete', { branch }))),
        h('p', { className: 'rb-caption' }, t('integrate.planStop')),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancel }, t('integrate.cancel')),
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true, onClick: onConfirm },
            mode === 'approve' ? t('integrate.confirmApprove') : t('integrate.confirmMerge'))))
    }

    const INTEGRATION_OUTCOMES = ['merged', 'conflict', 'check-failed', 'blocked']
    const INTEGRATION_STEPS = ['preflight', 'rebase', 'check', 'merge', 'cleanup']

    /** The running step, or the last outcome with its detail; null when there is neither. */
    function IntegrationStatus({ task, integrating, t }) {
      if (integrating !== null && integrating !== undefined && integrating.taskId === task.id) {
        const step = INTEGRATION_STEPS.includes(integrating.step) ? integrating.step : 'preflight'
        return h('p', { className: 'rb-notice rb-integrate-running', role: 'status' }, t('integrate.running', { step: t(`integrate.step.${step}`) }))
      }
      const last = task.integration
      if (last === null || last === undefined || !INTEGRATION_OUTCOMES.includes(last.outcome)) return null
      const headline = last.outcome === 'merged'
        ? t('integrate.outcome.merged', { commit: String(last.commit ?? '').slice(0, 7) })
        : t(`integrate.outcome.${last.outcome}`)
      return h('div', { className: `rb-integrate rb-integrate-${last.outcome}`, role: last.outcome === 'merged' ? 'status' : 'alert' },
        h('p', { className: 'rb-integrate-head' }, headline),
        h('p', { className: 'rb-caption' }, String(last.text ?? '')),
        typeof last.detail === 'string' && last.detail !== '' ? h('pre', { className: 'rb-pre rb-integrate-detail' }, last.detail) : null)
    }
```

- [ ] **Step 4: Use them in `ReviewBox` and `TaskCard`**

1. `ReviewBox` gets `integrating`, `project`, `integrated` (whether the task has its own branch) props and a `confirming` state:

```js
    function ReviewBox({ task, disabled, onApprove, onFeedback, t, project = null, integrating = null }) {
      const [feedback, setFeedback] = useState('')
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const running = integrating !== null && integrating !== undefined
      const ownBranch = typeof task.target?.branch === 'string' && task.target.branch !== '' && task.target.branch !== project?.baseBranch
      const locked = disabled === true || busy !== null || running
      const summary = plainText(task.lastSummary)
      const approve = () => {
        setNotice(null)
        setConfirming(false)
        setBusy('approve')
        onApprove(task.id).then(
          (view) => setNotice(view?.integrating?.taskId === task.id ? t('integrate.started') : t('review.approved')),
          () => setNotice(null),
        ).finally(() => setBusy(null))
      }
```

and the Approve button becomes:

```js
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked,
            onClick: () => (ownBranch ? setConfirming(true) : approve()),
          }, busy === 'approve' ? t('review.approving') : t('review.approve')),
```

with, right after that row:

```js
        confirming ? h(IntegratePlan, { task, project, mode: 'approve', busy: locked, t, onConfirm: approve, onCancel: () => setConfirming(false) }) : null,
```

2. In `TaskCard`, pass `project: handlers.project, integrating: handlers.integrating` to `ReviewBox`, and add before the timeline block:

```js
      const status = h(IntegrationStatus, { key: 'integration', task, integrating: handlers?.integrating ?? null, t })
      children.push(status)

      if (task.status === 'done' && task.mergeable === true && typeof handlers?.merge === 'function') {
        children.push(h(MergeBox, { key: 'merge', task, project: handlers.project, integrating: handlers.integrating ?? null, disabled, onMerge: handlers.merge, t }))
      }
```

and define `MergeBox` next to `ReviewBox`:

```js
    /** Merge for a done task whose branch never reached the base branch. */
    function MergeBox({ task, project, integrating, disabled, onMerge, t }) {
      const [confirming, setConfirming] = useState(false)
      const [busy, setBusy] = useState(false)
      const locked = disabled === true || busy || (integrating !== null && integrating !== undefined)
      const merge = () => {
        setConfirming(false)
        setBusy(true)
        Promise.resolve(onMerge(task.id)).catch(() => {}).finally(() => setBusy(false))
      }
      return h('div', { className: 'rb-row rb-wrap rb-merge' },
        h('span', { className: 'rb-caption' }, t('integrate.mergeHint', { base: String(project?.baseBranch ?? 'main') })),
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => setConfirming(true) }, t('integrate.merge')),
        confirming ? h(IntegratePlan, { task, project, mode: 'merge', busy: locked, t, onConfirm: merge, onCancel: () => setConfirming(false) }) : null)
    }
```

3. In `RoadmapBoard`, extend `handlers`:

```js
        merge: (id) => perform(() => taskRequest(store, id, 'merge', {}, projectId)).then(() => setNotice(t('integrate.started'))),
        integrating: view?.integrating ?? null,
        project: view?.project ?? null,
```

and make `approve` return the view: `approve: (id) => perform(() => taskRequest(store, id, 'approve', {}, projectId)),` (the ReviewBox sets the notice from the answer).

4. Settings: add a third input to `SettingsForm`:

```js
      const [verifyCommand, setVerifyCommand] = useState(() => String(view?.project?.verifyCommand ?? ''))
```

in `submit`: `if (verifyCommand.trim() !== String(view?.project?.verifyCommand ?? '')) patch.verifyCommand = verifyCommand.trim()`, and the field after the roadmap path:

```js
        h('label', { className: 'rb-label', htmlFor: 'rb-verify-command' }, t('header.verifyCommandLabel'),
          h('input', {
            id: 'rb-verify-command', className: 'rb-input rb-mono', name: 'verifyCommand', value: verifyCommand,
            autoComplete: 'off', spellCheck: false, disabled: busy === true, maxLength: 1000,
            placeholder: 'npm run check && npm test',
            onChange: (event) => setVerifyCommand(String(event.target.value ?? '')),
          })),
```

5. Test hooks: `integratePlan: (props) => IntegratePlan(props), integrationStatus: (props) => IntegrationStatus(props),`.

6. CSS after `.rb-notice-error{…}`:

```css
.rb-integrate{margin-top:6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1)}
.rb-integrate-head{margin:0;font-weight:600}
.rb-integrate-merged .rb-integrate-head{color:var(--dsw-alias-state-success-primary)}
.rb-integrate-conflict .rb-integrate-head,.rb-integrate-check-failed .rb-integrate-head{color:var(--dsw-alias-state-error-primary)}
.rb-integrate-blocked .rb-integrate-head{color:var(--dsw-alias-state-warn-primary)}
.rb-integrate-detail{max-height:180px;overflow:auto}
.rb-integrate-steps{margin:4px 0;padding-left:18px}
```

- [ ] **Step 5: Copy (all four places)**

English:

```json
  "event.integrate": "merge",
  "header.verifyCommandLabel": "Check command (runs before merging)",
  "integrate.planTitle": "Approve merges the branch",
  "integrate.planMerge": "Rebase {branch} onto {base}, then merge it with a merge commit.",
  "integrate.planCheck": "Run the check if the rebase changes commits: {command}",
  "integrate.planNoCheck": "No check command is set (Settings); no check runs.",
  "integrate.planRemove": "Remove worktree {path}.",
  "integrate.planDelete": "Delete branch {branch}.",
  "integrate.planStop": "On a conflict or a failed check nothing is merged and nothing is removed.",
  "integrate.confirmApprove": "Approve and merge",
  "integrate.confirmMerge": "Merge",
  "integrate.cancel": "Cancel",
  "integrate.merge": "Merge",
  "integrate.mergeHint": "This branch is not in {base} yet.",
  "integrate.started": "Merging started; the card shows the progress.",
  "integrate.running": "Merging: {step}…",
  "integrate.step.preflight": "checking",
  "integrate.step.rebase": "rebasing",
  "integrate.step.check": "running the check",
  "integrate.step.merge": "merging",
  "integrate.step.cleanup": "cleaning up",
  "integrate.outcome.merged": "Merged as {commit}",
  "integrate.outcome.conflict": "Conflict — not merged",
  "integrate.outcome.check-failed": "Check failed — not merged",
  "integrate.outcome.blocked": "Not merged",
  "error.integration-running": "Another task is being merged; wait for it to finish.",
  "error.not-integrable": "This task has no branch of its own to merge."
```

Vietnamese:

```json
  "event.integrate": "merge",
  "header.verifyCommandLabel": "Lệnh kiểm tra (chạy trước khi merge)",
  "integrate.planTitle": "Duyệt sẽ merge branch",
  "integrate.planMerge": "Rebase {branch} lên {base}, rồi merge bằng một merge commit.",
  "integrate.planCheck": "Chạy lệnh kiểm tra nếu rebase đổi commit: {command}",
  "integrate.planNoCheck": "Chưa đặt lệnh kiểm tra (Cài đặt); bỏ qua bước kiểm tra.",
  "integrate.planRemove": "Xoá worktree {path}.",
  "integrate.planDelete": "Xoá branch {branch}.",
  "integrate.planStop": "Nếu conflict hoặc kiểm tra lỗi thì không merge và không xoá gì.",
  "integrate.confirmApprove": "Duyệt và merge",
  "integrate.confirmMerge": "Merge",
  "integrate.cancel": "Huỷ",
  "integrate.merge": "Merge",
  "integrate.mergeHint": "Branch này chưa vào {base}.",
  "integrate.started": "Đã bắt đầu merge; tiến độ hiện trên card.",
  "integrate.running": "Đang merge: {step}…",
  "integrate.step.preflight": "kiểm tra điều kiện",
  "integrate.step.rebase": "rebase",
  "integrate.step.check": "chạy lệnh kiểm tra",
  "integrate.step.merge": "merge",
  "integrate.step.cleanup": "dọn dẹp",
  "integrate.outcome.merged": "Đã merge: {commit}",
  "integrate.outcome.conflict": "Conflict — chưa merge",
  "integrate.outcome.check-failed": "Kiểm tra lỗi — chưa merge",
  "integrate.outcome.blocked": "Chưa merge",
  "error.integration-running": "Đang merge một task khác; hãy chờ xong.",
  "error.not-integrable": "Task này không có branch riêng để merge."
```

- [ ] **Step 6: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS. Existing ReviewBox/TaskCard tests that click Approve on a task without `target` keep working (no confirmation for tasks without an own branch).

```bash
git add client.js locale/en.json locale/vi.json tests/unit/client.test.mjs
git commit -m "feat(client): confirm, follow and review merges on the board"
```

**M8.2 gate:** code review, then QA in the live GUI (after the Web artifacts are rebuilt and the board reloaded): set the check command; approve a real task with its own branch and watch confirmation → progress → merged result; make a conflicting change on a disposable fixture and see the conflict files; press **Merge** on M1.2: either it lands on `main` with its worktree removed and branch deleted, or (M1.2 is far behind `main`) the card shows the conflicting files and nothing changed — record which, and leave the conflict to the human; reload and see every outcome kept. Evidence: GUI captures, `git log --graph -5`, `git worktree list` and `git branch --list 'task/*'` before and after.
