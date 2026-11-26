# M1.1 Start a Task from the Board — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two controls to a claimable todo task card:
- **Start** opens a new session in a new git worktree, claims the task for it, and sends a kickoff message.
- **Claim here** claims the task in the sidebar session and sends the same kickoff.

**Architecture:**
- **git (`src/git.mjs`):** gains `worktreeTarget` (pure naming) and `addWorktree`.
- **Orchestrator (`src/start.mjs`):** a new pure module, `createStarter({ service, git, sessions })`, that runs check → worktree → session → claim → kickoff against injected ports. It is unit-tested with fakes.
- **Host (`index.mjs` + `src/lifecycle.mjs`):** builds the real `sessions` port from DSH services (`sessionController`, `workspaceRegistry`, `workingDirectory`) and a running-turn tracker.
- **HTTP API (`src/api.mjs`):** gains `GET /capabilities` and `POST /tasks/:id/start`.
- **Client (`client.js`):** renders the controls and opens the new session.

**Tech Stack:** Node ESM, `node:test`, git CLI through `execFile`, plain-JS React-style client (`client.js`), and DSH Cordis services.

**Spec:** `docs/superpowers/specs/2026-11-26-start-and-activity-design.md` §1.

## Global Constraints

**Controls**
- On a todo task whose dependencies are all done, show **Start** (primary button) and **Claim here** (secondary link).
- When the start capability is unavailable (no `sessionController`), hide both controls.
- **Claim here** is hidden when the board has no session (a project picked without one).
  - It is disabled, with a tooltip giving the reason, when the sidebar session already holds a claim. The client knows this from the view.
  - When the sidebar session is archived or busy, the server rejects with `session-archived` or `session-busy`, and the client shows the error inline. *(Spec deviation: those two cases are not known client-side before the click.)*

**Worktree**
- Branch: `task/<id>-<slug>`.
  - `<id>` is the task id in lower case, with `.` replaced by `-`.
  - `<slug>` is the title in lower case. Each run of characters outside `[a-z0-9]` becomes one `-`. Trim `-` from both ends and cut to at most 40 characters, then trim `-` again. If the slug comes out empty, the branch is just `task/<id>`.
- Path: `<parent of main worktree>/<repoName>-worktrees/<id>`.
- Base: `refs/heads/<baseBranch>` of the project.

**Order and failures**
- Check that the task is claimable **before** any side effect. If it is not, throw the existing codes (`already-claimed`, `dependencies-open`, `unknown-task`, `session-has-claim`) and create nothing.
- If the branch or the path already exists, throw `worktree-exists` (409) and create nothing.
- If session creation, the directory change, or the claim fails after the worktree exists, keep the worktree and include its path in the error message.
- Never delete worktrees, branches, or sessions.
- Send the kickoff only after a successful claim. If the kickoff fails, keep the claim and return `{ kickoff: { ok: false, code } }`; this is not an exception.

**New error codes, all added to `STATUS_BY_CODE`**

| Code | HTTP status |
|---|---|
| `worktree-exists` | 409 |
| `session-busy` | 409 |
| `session-archived` | 409 |
| `start-unavailable` | 503 |

**Kickoff text (verbatim template)**

```
Work on roadmap task <id>: <title> (claimed for this session).
Description: <description or "—">
Done when: <doneWhen or "—">
Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.
```

**Locales**
- Every new UI string goes in both `en` and `vi`: `locale/*.json` and the dictionaries inside `client.js`.
- Use the terms "task" / "nhiệm vụ". The term gate test must stay green.

**Process**
- Work in the worktree `../dsh-roadmap-board-worktrees/m1-1` on branch `task/m1-1-start-a-task-from-the-board`. Never edit the main checkout.
- Baseline: `npm test` → 272 pass.

---

### Task 1: git worktree naming and creation

**Files:**
- Modify: `src/git.mjs` (add two exports after `currentBranch`)
- Test: `tests/host/git.test.mjs` (new `describe` block inside the existing top-level describe, reusing `initRepo`, `commitFile` and `git`)

**Interfaces:**
- Produces:
  - `worktreeTarget({ commonDir, repoName, taskId, title }) → { branch: string, path: string, root: string }`. This is pure. `root` is the main worktree, `path.dirname(commonDir)` when `commonDir` ends in `.git`.
  - `addWorktree({ root, branch, path, baseBranch }, opts?) → Promise<{ branch, path }>`. It throws `RoadmapError('worktree-exists')` when the branch or the path exists.

- [ ] **Step 1: Write the failing tests**

```js
// inside tests/host/git.test.mjs, add to the import:
//   import { addWorktree, worktreeTarget, ... } from '../../src/git.mjs'
describe('worktreeTarget', () => {
  test('branch and path from id and title', () => {
    const target = worktreeTarget({ commonDir: '/repos/demo/.git', repoName: 'demo', taskId: 'M1.1', title: 'Start a task from the board!' })
    assert.deepEqual(target, {
      root: '/repos/demo',
      branch: 'task/m1-1-start-a-task-from-the-board',
      path: '/repos/demo-worktrees/m1-1',
    })
  })
  test('slug is cut to 40 characters without a trailing dash', () => {
    const { branch } = worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M2.10', title: 'a'.repeat(39) + ' bbbb' })
    assert.equal(branch, `task/m2-10-${'a'.repeat(39)}`)
  })
  test('non-ascii characters become dashes; a title with nothing left gives a bare id branch', () => {
    assert.equal(worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M1.2', title: 'Nhiệm vụ' }).branch, 'task/m1-2-nhi-m-v')
    assert.equal(worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M1.2', title: '!!!' }).branch, 'task/m1-2')
  })
})

describe('addWorktree', () => {
  test('creates the branch from the base and checks it out at the path', async () => {
    const dir = initRepo(path.join(tmp, 'wt-main'))   // `tmp` = the suite's temp root (use the existing fixture variable)
    await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
    const target = { root: dir, branch: 'task/m1-1-x', path: path.join(tmp, 'wt-main-worktrees', 'm1-1'), baseBranch: 'main' }
    assert.deepEqual(await addWorktree(target, OPTIONS), { branch: 'task/m1-1-x', path: target.path })
    assert.equal(git(target.path, 'symbolic-ref', '--short', 'HEAD'), 'task/m1-1-x')
    assert.equal(git(target.path, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'))
  })
  test('existing branch or path → worktree-exists, nothing created', async () => {
    const dir = initRepo(path.join(tmp, 'wt-exists'))
    await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
    git(dir, 'branch', 'task/m1-1-x')
    const wtPath = path.join(tmp, 'wt-exists-worktrees', 'm1-1')
    await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
    await assert.rejects(fs.stat(wtPath))
    mkdirSync(path.join(tmp, 'wt-exists-worktrees', 'm1-2'), { recursive: true })
    await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-2-y', path: path.join(tmp, 'wt-exists-worktrees', 'm1-2'), baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
    assert.equal(git(dir, 'branch', '--list', 'task/m1-2-y'), '')
  })
})
```

If the file uses a different temp-root variable than `tmp`, use that one.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `node --test tests/host/git.test.mjs 2>&1 | grep -E "^not ok|SyntaxError|does not provide"`

Expected: they fail because the export `worktreeTarget` / `addWorktree` is missing.

- [ ] **Step 3: Implement in `src/git.mjs`**

```js
import { RoadmapError } from './errors.mjs'   // add to the imports

/**
 * Branch and path for a task's worktree (spec §1): `task/<id>-<slug>` at
 * `<parent of main worktree>/<repoName>-worktrees/<id>`. Pure.
 * @param {{ commonDir: string, repoName: string, taskId: string, title: string }} input
 * @returns {{ root: string, branch: string, path: string }}
 */
export function worktreeTarget({ commonDir, repoName, taskId, title }) {
  const root = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : commonDir
  const id = String(taskId).toLowerCase().replace(/\./g, '-')
  const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
  return {
    root,
    branch: slug === '' ? `task/${id}` : `task/${id}-${slug}`,
    path: path.join(path.dirname(root), `${repoName}-worktrees`, id),
  }
}

/**
 * Create a worktree on a new branch from the base branch. Never overwrites:
 * an existing branch or path is `worktree-exists` and nothing is created.
 * @param {{ root: string, branch: string, path: string, baseBranch: string }} target
 * @param {GitOptions} [opts]
 * @returns {Promise<{ branch: string, path: string }>}
 */
export async function addWorktree({ root, branch, path: dir, baseBranch }, opts = {}) {
  assertDirectory(root, 'root')
  assertDirectory(dir, 'path')
  await assertBaseBranch(baseBranch, root, opts)
  const check = await git(root, ['check-ref-format', '--branch', branch], opts)
  if (!check.ok || check.stdout.trim() !== branch) throw new TypeError(`dsh-roadmap-board: invalid branch: ${JSON.stringify(branch)}`)
  const exists = await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], opts)
  if (exists.ok) throw new RoadmapError('worktree-exists', `Branch ${branch} already exists; nothing was created.`, 409)
  const present = await fs.stat(dir).then(() => true, () => false)
  if (present) throw new RoadmapError('worktree-exists', `Path ${dir} already exists; nothing was created.`, 409)
  await fs.mkdir(path.dirname(dir), { recursive: true })
  const added = await git(root, ['worktree', 'add', '-b', branch, '--', dir, `refs/heads/${baseBranch}`], opts)
  if (!added.ok) throw new Error(`dsh-roadmap-board: git worktree add failed: ${firstLine(added.stderr)}`)
  return { branch, path: dir }
}
```

In `src/errors.mjs`, add these entries to `STATUS_BY_CODE`: `'worktree-exists': 409, 'session-busy': 409, 'session-archived': 409, 'start-unavailable': 503`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test tests/host/git.test.mjs && npm test 2>&1 | grep -E "^ℹ (pass|fail)"`

Expected: all pass, 277 or more in total.

- [ ] **Step 5: Commit**

```bash
git add src/git.mjs src/errors.mjs tests/host/git.test.mjs && git commit -m "Add task worktree naming and creation"
```

---

### Task 2: Start orchestrator and service claimability check

**Files:**
- Create: `src/start.mjs`
- Modify: `src/service.mjs` (add the `checkClaimable` method to the `api` object, next to `claim`)
- Test: `tests/unit/start.test.mjs` (new)

**Interfaces:**
- Consumes: `worktreeTarget` and `addWorktree` from Task 1 (passed in through `git`), and `service.claim(op)` (existing; `op = { sessionId, cwd, taskId }`).
- Produces:
  - `service.checkClaimable({ projectId, taskId, sessionId? }) → Promise<{ task: TaskView, record: { commonDir, repoName, baseBranch } }>`. It refreshes the view (`refresh(projectId, { force: true })`) and throws the same codes and messages as `claim`'s upfront checks. `session-has-claim` applies only when `sessionId` is given.
  - `kickoffMessage(task) → string`. This is the verbatim template from the Global Constraints.
  - `createStarter({ service, git, sessions, gitOptions? }) → { start({ projectId, taskId, mode, sessionId? }) → Promise<{ sessionId, worktree?, branch?, kickoff: { ok, code? } }> }`.
  - The `sessions` port:
    - `available() → boolean`
    - `create(cwd) → Promise<string /*sessionId*/>`, which creates the session in the workspace of `cwd`
    - `setCwd(sessionId, path) → Promise<void>`
    - `isArchived(sessionId) → boolean`
    - `isBusy(sessionId) → boolean`
    - `cwdOf(sessionId) → Promise<string|undefined>`
    - `deliver(sessionId, text) → Promise<{ ok, code? }>`

- [ ] **Step 1: Add `checkClaimable` to `src/service.mjs`**

Refactor the upfront checks of `claim` (the lines from `const target = findTask(view, taskId)` through the `session-has-claim` throw) into a local helper `assertClaimable(view, taskId, sessionId)`. Both `claim` and the new method call it, so the checks are not duplicated:

```js
  /** Upfront claim checks on a view (SPEC §5); `sessionId` optional. @returns {TaskView} */
  function assertClaimable(view, taskId, sessionId) {
    const target = findTask(view, taskId)
    if (target.task.status !== 'todo' || target.task.claim !== null) {
      throw fail('already-claimed', `task ${taskId} is already claimed${target.task.claim ? ` by session ${target.task.claim.sessionId}` : ''} (${target.task.status})`)
    }
    const open = target.task.depends.filter((dep) => findDependency(view, dep) !== 'done')
    if (open.length) throw fail('dependencies-open', `task ${taskId} has open dependencies: ${open.join(', ')}`)
    if (typeof sessionId === 'string') {
      const own = ownTaskOf(view, sessionId)
      if (own !== null) throw fail('session-has-claim', `session ${sessionId} already holds a claim on ${own}`)
    }
    return target.task
  }
```

In `claim`, replace those lines with `assertClaimable(view, taskId, op.sessionId)`. Then add this to `api`:

```js
    async checkClaimable({ projectId, taskId, sessionId }) {
      const record = requireRecord(projectId)
      const view = await refresh(projectId, { force: true })
      const task = assertClaimable(view, String(taskId ?? ''), sessionId)
      return { task, record: { commonDir: record.commonDir, repoName: record.repoName, baseBranch: record.baseBranch } }
    },
```

Run `npm test 2>&1 | grep -E "^ℹ (pass|fail)"`. The pass count must be unchanged, because this is a refactor.

- [ ] **Step 2: Write the failing orchestrator tests, `tests/unit/start.test.mjs`**

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RoadmapError } from '../../src/errors.mjs'
import { createStarter, kickoffMessage } from '../../src/start.mjs'

const TASK = { id: 'M1.1', title: 'Start a task', description: 'Two controls.', doneWhen: 'both work', status: 'todo', depends: [], claim: null }
const RECORD = { commonDir: '/repos/demo/.git', repoName: 'demo', baseBranch: 'main' }

/** Records every port call in order; `fail` names a step that throws. */
function harness({ fail = null, claimable = true, archived = false, busy = false, deliverOk = true } = {}) {
  const calls = []
  const step = (name, value) => {
    calls.push(name)
    if (fail === name) throw new Error(`${name} broke`)
    return value
  }
  const service = {
    checkClaimable: async (op) => {
      calls.push(`check:${op.sessionId ?? '-'}`)
      if (!claimable) throw new RoadmapError('already-claimed', 'task M1.1 is already claimed', 409)
      return { task: TASK, record: RECORD }
    },
    claim: async (op) => step(`claim:${op.sessionId}:${op.cwd}`, { task: { ...TASK, status: 'in_progress' } }),
  }
  const git = {
    worktreeTarget: (input) => ({ root: '/repos/demo', branch: 'task/m1-1-start-a-task', path: '/repos/demo-worktrees/m1-1', input }),
    addWorktree: async (target) => step(`worktree:${target.branch}`, { branch: target.branch, path: target.path }),
  }
  const sessions = {
    available: () => true,
    create: async (cwd) => step(`create:${cwd}`, 'S-new'),
    setCwd: async (id, dir) => step(`cd:${id}:${dir}`),
    isArchived: () => archived,
    isBusy: () => busy,
    cwdOf: async () => '/repos/demo',
    deliver: async (id, text) => { calls.push(`deliver:${id}`); return deliverOk ? { ok: true } : { ok: false, code: 'session/not-found' } },
  }
  return { calls, starter: createStarter({ service, git, sessions }) }
}

test('kickoff text follows the template', () => {
  assert.equal(kickoffMessage(TASK), [
    'Work on roadmap task M1.1: Start a task (claimed for this session).',
    'Description: Two controls.',
    'Done when: both work',
    'Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.',
  ].join('\n'))
  assert.match(kickoffMessage({ ...TASK, description: '', doneWhen: null }), /Description: —\nDone when: —/)
})

test('new: check → worktree → session in main repo → cd → claim → kickoff', async () => {
  const { calls, starter } = harness()
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  assert.deepEqual(calls, [
    'check:-', 'worktree:task/m1-1-start-a-task', 'create:/repos/demo', 'cd:S-new:/repos/demo-worktrees/m1-1',
    'claim:S-new:/repos/demo-worktrees/m1-1', 'deliver:S-new',
  ])
  assert.deepEqual(result, { sessionId: 'S-new', worktree: '/repos/demo-worktrees/m1-1', branch: 'task/m1-1-start-a-task', kickoff: { ok: true } })
})

test('current: check with session → claim at its cwd → kickoff; no worktree', async () => {
  const { calls, starter } = harness()
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(calls, ['check:S1', 'claim:S1:/repos/demo', 'deliver:S1'])
  assert.deepEqual(result, { sessionId: 'S1', kickoff: { ok: true } })
})

test('not claimable: no side effects', async () => {
  const { calls, starter } = harness({ claimable: false })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), { code: 'already-claimed' })
  assert.deepEqual(calls, ['check:-'])
})

test('worktree-exists propagates and nothing else runs', async () => {
  const exists = {}
  exists.starter = createStarter({
    service: { checkClaimable: async () => ({ task: TASK, record: RECORD }), claim: async () => assert.fail('claim') },
    git: { worktreeTarget: () => ({ root: '/r', branch: 'b', path: '/p' }), addWorktree: async () => { throw new RoadmapError('worktree-exists', 'Branch b already exists', 409) } },
    sessions: { available: () => true, create: async () => assert.fail('create'), setCwd: async () => {}, isArchived: () => false, isBusy: () => false, cwdOf: async () => '/r', deliver: async () => assert.fail('deliver') },
  })
  await assert.rejects(exists.starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), { code: 'worktree-exists' })
})

for (const failing of ['create:/repos/demo', 'cd:S-new:/repos/demo-worktrees/m1-1', 'claim:S-new:/repos/demo-worktrees/m1-1']) {
  test(`failure after the worktree (${failing.split(':')[0]}): worktree kept, path in message, no kickoff`, async () => {
    const { calls, starter } = harness({ fail: failing })
    await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), (error) => {
      assert.match(error.message, /\/repos\/demo-worktrees\/m1-1/)
      return true
    })
    assert.ok(!calls.some((call) => call.startsWith('deliver')))
    assert.ok(!calls.some((call) => /remove|delete|prune/.test(call)))
  })
}

test('kickoff failure keeps the claim and reports it', async () => {
  const { calls, starter } = harness({ deliverOk: false })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(result.kickoff, { ok: false, code: 'session/not-found' })
  assert.ok(calls.includes('claim:S1:/repos/demo'))
})

test('current: archived or busy session rejected before any side effect', async () => {
  for (const [flags, code] of [[{ archived: true }, 'session-archived'], [{ busy: true }, 'session-busy']]) {
    const { calls, starter } = harness(flags)
    await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' }), { code })
    assert.deepEqual(calls, [])
  }
})

test('unavailable sessions port → start-unavailable', async () => {
  const starter = createStarter({ service: {}, git: {}, sessions: { available: () => false } })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), { code: 'start-unavailable' })
})

test('bad mode or missing sessionId → bad-request', async () => {
  const { starter } = harness()
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'x' }), { code: 'bad-request' })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current' }), { code: 'bad-request' })
})
```

In the `worktree-exists` test, the `assert.fail` stubs prove that no `create`, `claim` or `deliver` ran.

- [ ] **Step 3: Run the tests and confirm they fail**

Run: `node --test tests/unit/start.test.mjs 2>&1 | grep -E "^not ok|Cannot find module" | head`

Expected: they fail because the module is missing.

- [ ] **Step 4: Implement `src/start.mjs`**

```js
/**
 * Start a task from the board (spec 2026-11-26-start-and-activity §1).
 * Pure orchestration over injected ports; the Host builds the real ones.
 * Order: check → (worktree → session → cd) → claim → kickoff. Never deletes.
 */
import { RoadmapError, fail } from './errors.mjs'

/** @param {{ id: string, title: string, description?: string|null, doneWhen?: string|null }} task */
export function kickoffMessage(task) {
  const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '—')
  return [
    `Work on roadmap task ${task.id}: ${task.title} (claimed for this session).`,
    `Description: ${text(task.description)}`,
    `Done when: ${text(task.doneWhen)}`,
    'Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.',
  ].join('\n')
}

/** Wrap a failure after the worktree exists: keep the code, name the kept path. */
function afterWorktree(error, worktree) {
  const code = typeof error?.code === 'string' ? error.code : 'start-failed'
  const status = typeof error?.status === 'number' ? error.status : 500
  return new RoadmapError(code, `${String(error?.message ?? error)} (worktree kept at ${worktree})`, status)
}

/**
 * @param {{ service: any, git: any, sessions: any, gitOptions?: object }} deps
 */
export function createStarter({ service, git, sessions, gitOptions = {} }) {
  return {
    async start({ projectId, taskId, mode, sessionId }) {
      if (sessions?.available?.() !== true) throw new RoadmapError('start-unavailable', 'Starting a session needs the DSH session controller.', 503)
      if (mode !== 'new' && mode !== 'current') throw new RoadmapError('bad-request', '"mode" must be "new" or "current".', 400)
      if (mode === 'current') {
        if (typeof sessionId !== 'string' || sessionId === '') throw new RoadmapError('bad-request', '"sessionId" is required for mode "current".', 400)
        if (sessions.isArchived(sessionId)) throw new RoadmapError('session-archived', `Session ${sessionId} is archived.`, 409)
        if (sessions.isBusy(sessionId)) throw new RoadmapError('session-busy', `Session ${sessionId} is running a turn; try again when it is idle.`, 409)
        const { task } = await service.checkClaimable({ projectId, taskId, sessionId })
        const cwd = await sessions.cwdOf(sessionId)
        if (typeof cwd !== 'string' || cwd === '') throw new RoadmapError('unknown-session', `No working directory for session ${sessionId}.`, 404)
        await service.claim({ sessionId, cwd, taskId })
        return { sessionId, kickoff: await deliver(sessionId, task) }
      }
      const { task, record } = await service.checkClaimable({ projectId, taskId })
      const target = git.worktreeTarget({ commonDir: record.commonDir, repoName: record.repoName, taskId, title: task.title })
      const created = await git.addWorktree({ root: target.root, branch: target.branch, path: target.path, baseBranch: record.baseBranch }, gitOptions)
      let newSession
      try {
        newSession = await sessions.create(target.root)
        await sessions.setCwd(newSession, created.path)
        await service.claim({ sessionId: newSession, cwd: created.path, taskId })
      } catch (error) {
        throw afterWorktree(error, created.path)
      }
      return { sessionId: newSession, worktree: created.path, branch: created.branch, kickoff: await deliver(newSession, task) }
    },
  }

  async function deliver(id, task) {
    try {
      const result = await sessions.deliver(id, kickoffMessage(task))
      return result?.ok === true ? { ok: true } : { ok: false, code: String(result?.code ?? 'unknown') }
    } catch (error) {
      return { ok: false, code: String(error?.code ?? error?.message ?? 'delivery-error') }
    }
  }
}
```

`fail` is imported for symmetry with other modules. If it ends up unused, remove it from the import.

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --test tests/unit/start.test.mjs && npm test 2>&1 | grep -E "^ℹ (pass|fail)"`

Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/start.mjs src/service.mjs tests/unit/start.test.mjs && git commit -m "Add start orchestrator and claimability check"
```

---

### Task 3: Host ports, running-turn tracker, HTTP routes

**Files:**
- Modify: `src/lifecycle.mjs` (add `createTurnTracker`, `createSessionsPort`)
- Modify: `src/api.mjs` (routes `GET /capabilities` and `POST /tasks/:id/start`; new option `starter`)
- Modify: `index.mjs` (build the tracker, the port and the starter, and pass `starter` to `createApiHandler`)
- Test: `tests/unit/lifecycle.test.mjs`, `tests/host/api.test.mjs`

**Interfaces:**
- Consumes: `createStarter` and `kickoffMessage` from Task 2, `worktreeTarget` and `addWorktree` from Task 1, and the existing `createFeedbackDelivery(ctx, log)`. That function already does `resolveAgent` plus `followup`, and it is reused as `deliver`.
- Produces:
  - `createTurnTracker() → { onEvent(session, event), isBusy(sessionId) }`. A `turn/start` adds the session id to the busy set; a `turn/end` removes it.
  - `createSessionsPort(ctx, { tracker, deliver, cwdOf }) → sessions port` (shape defined in Task 2).
  - HTTP:
    - `GET /capabilities` → `{ start: boolean }`
    - `POST /tasks/:id/start` with body `{ projectId, mode, sessionId? }` → `200 { sessionId, worktree?, branch?, kickoff }`

- [ ] **Step 1: Write the failing tests**

In `tests/unit/lifecycle.test.mjs`:

```js
import { createSessionsPort, createTurnTracker } from '../../src/lifecycle.mjs'

test('turn tracker: busy between turn/start and turn/end', () => {
  const tracker = createTurnTracker()
  const session = { header: { id: 'S1' } }
  assert.equal(tracker.isBusy('S1'), false)
  tracker.onEvent(session, { type: 'turn/start', data: {} })
  assert.equal(tracker.isBusy('S1'), true)
  tracker.onEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal(tracker.isBusy('S1'), false)
})

test('sessions port: create in the workspace of the repo root, cd through workingDirectory', async () => {
  const calls = []
  const agent = { id: 'S-new' }
  const ctx = {
    get: (name) => ({
      sessionController: {
        create: async (request) => { calls.push(['create', request]); return { sessionId: 'S-new' } },
        resolveAgent: async (id) => { calls.push(['resolve', id]); return { agent } },
      },
      workspaceRegistry: {
        archivedSessionIds: ['S-old'],
        create: async (dir) => { calls.push(['workspace', dir]); return { id: 'W1' } },
      },
      workingDirectory: { set: async (a, dir) => { calls.push(['cd', a.id, dir]); return dir } },
    })[name],
  }
  const port = createSessionsPort(ctx, { tracker: createTurnTracker(), deliver: async () => ({ ok: true }), cwdOf: async () => '/repo' })
  assert.equal(port.available(), true)
  assert.equal(await port.create('/repo'), 'S-new')
  await port.setCwd('S-new', '/repo-worktrees/m1-1')
  assert.deepEqual(calls, [
    ['workspace', '/repo'], ['create', { workspaceId: 'W1' }], ['resolve', 'S-new'], ['cd', 'S-new', '/repo-worktrees/m1-1'],
  ])
  assert.equal(port.isArchived('S-old'), true)
  assert.equal(port.isArchived('S-new'), false)
})

test('sessions port: unavailable without sessionController', () => {
  const port = createSessionsPort({ get: () => undefined }, { tracker: createTurnTracker(), deliver: async () => ({ ok: true }), cwdOf: async () => undefined })
  assert.equal(port.available(), false)
})
```

In `tests/host/api.test.mjs`, add a `starter` option to `startServer` and pass it through to `createApiHandler`. Then add tests:
- `GET /capabilities` returns `{ start: true }` when a starter is given, and `{ start: false }` without one.
- `POST /tasks/M1.1/start` with `{ projectId:'p', mode:'new' }` calls `starter.start` with `{ projectId:'p', taskId:'M1.1', mode:'new', sessionId: undefined }` and returns its result with status 200.
- A `RoadmapError('worktree-exists', …, 409)` thrown by the starter comes back as `409 { code:'worktree-exists' }`.
- `POST /tasks/M1.1/start` without a starter returns `503 { code:'start-unavailable' }`.
- `GET` on the start route returns 405.

Follow the existing `request(origin, method, path, body)` helper style in that file.

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test tests/unit/lifecycle.test.mjs tests/host/api.test.mjs 2>&1 | grep -E "^not ok" | head`

- [ ] **Step 3: Implement**

`src/lifecycle.mjs`:

```js
/** Sessions with a running turn, from `turn/start` / `turn/end` (best effort: unknown after a restart = idle). */
export function createTurnTracker() {
  const running = new Set()
  return {
    onEvent(session, event) {
      const id = session?.header?.id ?? session?.id
      if (typeof id !== 'string') return
      if (event?.type === 'turn/start') running.add(id)
      else if (event?.type === 'turn/end') running.delete(id)
    },
    isBusy: (id) => running.has(id),
  }
}

/**
 * The sessions port for src/start.mjs, built from DSH services (docs/DSH-API.md).
 * A new session joins the workspace of the repository root (created or reused,
 * so it is listed with the project), then moves into the task worktree.
 */
export function createSessionsPort(ctx, { tracker, deliver, cwdOf }) {
  const controller = () => ctx.get?.('sessionController')
  return {
    available: () => typeof controller()?.create === 'function' && typeof controller()?.resolveAgent === 'function',
    async create(root) {
      const registry = ctx.get?.('workspaceRegistry')
      const workspace = typeof registry?.create === 'function' ? await registry.create(root) : undefined
      const created = await controller().create(workspace === undefined ? { cwd: root } : { workspaceId: workspace.id })
      return created.sessionId
    },
    async setCwd(sessionId, dir) {
      const found = await controller().resolveAgent(sessionId)
      if (found === undefined || 'error' in found) throw new Error(`cannot resolve session ${sessionId}: ${String(found?.error?.code ?? 'session/not-found')}`)
      const wd = ctx.get?.('workingDirectory')
      if (typeof wd?.set !== 'function') throw new Error('the workingDirectory service is unavailable')
      await wd.set(found.agent, dir)
    },
    isArchived: (id) => [...(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])].includes(id),
    isBusy: (id) => tracker.isBusy(id),
    cwdOf,
    deliver,
  }
}
```

In `wireLifecycle(ctx, { service, config, log, tracker })`, add the subscription unconditionally, after the auto-release block:

```js
  if (tracker !== undefined) ctx.on('session/event', (session, event) => tracker.onEvent(session, event), { global: true })
```

`src/api.mjs`:
- Change the signature to `createApiHandler({ service, rejection, cwdOfSession, starter } = {})`.
- In `dispatch`, before the `task` regex block, add:

```js
    if (rest === '/capabilities') {
      if (method !== 'GET') return methodNotAllowed('GET')
      return sendJson(res, 200, { start: starter !== undefined && starter !== null })
    }
    const startRoute = /^\/tasks\/([^/]+)\/start$/.exec(rest)
    if (startRoute !== null) {
      if (method !== 'POST') return methodNotAllowed('POST')
      if (starter === undefined || starter === null) throw new RoadmapError('start-unavailable', 'Starting a session is not available on this Host.', 503)
      const taskId = pathParam(startRoute[1])
      const body = await readBody(req)
      const projectId = requiredString(body, 'projectId')
      const mode = requiredString(body, 'mode')
      const sessionId = optionalString(body, 'sessionId')
      return sendJson(res, 200, await starter.start({ projectId, taskId, mode, sessionId }))
    }
```

`index.mjs`, inside `host.ready`:
1. Create `const tracker = lifecycle.createTurnTracker()` and pass `tracker` into `wireLifecycle`.
2. Inside the `whenAvailable(ctx, ['webServer', 'connection'], …)` callback, before `createApiHandler`, build the starter:

```js
      const deliver = lifecycle.createFeedbackDelivery(ctx, log)
      const sessionsPort = lifecycle.createSessionsPort(ctx, { tracker, deliver, cwdOf: (id) => cwdOfSession(ctx, id) })
      const { createStarter } = await import('./src/start.mjs')
      const gitModule = await import('./src/git.mjs')
      const starter = sessionsPort.available()
        ? createStarter({ service, git: gitModule, sessions: sessionsPort, gitOptions: { timeoutMs: config.gitTimeoutMs } })
        : null
```

If the callback is not async, make it async, or hoist the two imports to the top of `host.ready`, next to the existing `Promise.all`. Then pass `starter` to `createApiHandler`.

Because `available()` is read at registration time, a `sessionController` that shows up later is not noticed. To fix that, return a lazy starter whose `start` throws `start-unavailable` when `sessionsPort.available()` is false, and make `/capabilities` report `sessionsPort.available()`. Implement it this way: always pass `starter`, plus a `startAvailable: () => sessionsPort.available()` option that `/capabilities` uses (`{ start: startAvailable?.() ?? Boolean(starter) }`).

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm run check && npm test 2>&1 | grep -E "^ℹ (pass|fail)"`

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle.mjs src/api.mjs index.mjs tests/unit/lifecycle.test.mjs tests/host/api.test.mjs && git commit -m "Wire start: sessions port, turn tracker, HTTP routes"
```

---

### Task 4: Client controls

**Files:**
- Modify: `client.js`:
  - `en` and `vi` dictionaries
  - request helpers near `taskRequest`
  - `TaskCard`
  - `RoadmapBoard` handlers
  - CSS
  - `testHooks.requests`
- Modify: `locale/en.json`, `locale/vi.json`
- Test: `tests/unit/client.test.mjs`

**Interfaces:**
- Consumes: `GET /capabilities` → `{ start }`; `POST /tasks/:id/start` → `{ sessionId, worktree?, branch?, kickoff }`.
- Produces:
  - `startRequest(store, taskId, { mode, sessionId }, projectId)`, using the same `request()` helper as `taskRequest`.
  - `loadCapabilities()`, which caches `{ start }` per page load and falls back to `{ start: false }` on failure.
  - `testHooks.requests.start(taskId, body, sessionId)` and `testHooks.requests.capabilities()`.

**New locale keys** (same keys in `en` and `vi`, in both `client.js` dictionaries and both `locale/*.json`):

| key | en | vi |
|---|---|---|
| `task.start` | Start | Bắt đầu |
| `task.startHint` | New session in a new worktree, task claimed | Phiên mới trong worktree mới, đã nhận nhiệm vụ |
| `task.starting` | Starting… | Đang bắt đầu… |
| `task.claimHere` | Claim here | Nhận tại đây |
| `task.claimHereHint` | Claim in this session and start the agent | Nhận trong phiên này và cho agent bắt đầu |
| `task.claimHereHasClaim` | This session already holds {id} | Phiên này đang giữ {id} |
| `task.started` | {id} started in session {session} | Đã bắt đầu {id} trong phiên {session} |
| `task.kickoffFailed` | Claimed, but the kickoff message was not delivered ({code}) | Đã nhận, nhưng chưa gửi được tin nhắn bắt đầu ({code}) |
| `error.worktree-exists` | A worktree or branch for this task already exists. | Worktree hoặc nhánh cho nhiệm vụ này đã tồn tại. |
| `error.session-busy` | This session is running; try again when it is idle. | Phiên này đang chạy; thử lại khi rảnh. |
| `error.session-archived` | This session is archived. | Phiên này đã lưu trữ. |
| `error.start-unavailable` | Starting sessions is not available on this Host. | Host này không hỗ trợ bắt đầu phiên. |

- [ ] **Step 1: Write the failing client tests**

Add these to `tests/unit/client.test.mjs`, using the file's existing render and fetch-stub helpers (`renderSnapshot` via `face.testHooks()`, `walk`, `textOf`, `requests`, `defaultFetch`):
1. Render a view with one todo task whose dependencies are done, plus capabilities `{ start: true }`. Expect a button with text `Start` (class `rb-btn-primary`) and a link button `Claim here`.
2. Render the same view with capabilities `{ start: false }`. Expect neither control.
3. Make the session `render-session` hold an `in_progress` claim on another task. Expect `Claim here` to be disabled, with title `This session already holds M1.2`.
4. Render a todo task with an open dependency. Expect no controls.
5. `testHooks().requests.start('M1.1', { mode: 'new' }, 's1')` POSTs to `/api/roadmap-board/tasks/M1.1/start` with a JSON body of `{ projectId, mode:'new' }`. Assert this against the recorded `requests`, in the same style as the existing `requests.task` wire-format test.
6. The vi render contains `Bắt đầu` and `Nhận tại đây`, and the term gate still passes.

For capabilities in `renderSnapshot`, extend the hook signature:

```js
renderSnapshot(view, t, sessionId, loadError, openSession, capabilities = { start: true })
```

It seeds the module-level capabilities cache before rendering.

- [ ] **Step 2: Run them and confirm they fail**

Run: `node --test tests/unit/client.test.mjs 2>&1 | grep -E "^not ok" | head`

- [ ] **Step 3: Implement**

- **Capabilities cache:** a module-level `let CAPABILITIES = null` and `async function loadCapabilities()`. It calls `request('/capabilities')`, stores the result, and returns `CAPABILITIES ?? { start: false }`. In `RoadmapBoard`, a `useState` plus `useEffect` loads it once per mount.
- **`startRequest(store, taskId, body, projectId)`:** mirrors `taskRequest`'s `POST /tasks/${encodeURIComponent(taskId)}/start` with `{ projectId, ...body }`. Like `taskRequest`, it reports work through `report()`.
- **`TaskCard`:** compute `claimable = task.status === 'todo' && task.claim === null && depends.every(id => index.get(id)?.status === 'done')`. When `claimable && handlers?.start !== undefined`, render a row after the head:

```js
h('div', { key: 'start', className: 'rb-row rb-start' },
  h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: disabled === true, title: t('task.startHint'),
    onClick: () => handlers.start(task.id, 'new') }, t('task.start')),
  handlers.claimHere === undefined ? null : h('button', {
    type: 'button', className: 'rb-btn rb-btn-link',
    disabled: disabled === true || handlers.ownTaskId !== null,
    title: handlers.ownTaskId !== null ? t('task.claimHereHasClaim', { id: handlers.ownTaskId }) : t('task.claimHereHint'),
    onClick: () => handlers.claimHere(task.id),
  }, t('task.claimHere')))
```

- **`RoadmapBoard` handlers:**
  - `ownTaskId`: the id of the task whose `claim.sessionId === sessionId` and whose status is in `in_progress`, `blocked` or `review`; otherwise `null`.
  - `start`: present only when `capabilities.start === true`. It runs `perform(() => startRequest(store, id, { mode: 'new' }, projectId))`. On success:
    - set the notice to `task.started`, or to `task.kickoffFailed` when `kickoff.ok === false`;
    - then call `openSession(result.sessionId)`, retrying up to 5 times 400 ms apart while the result is `{ ok:false }`, because the new session may not be listed on the client yet.
  - `claimHere`: present only when `capabilities.start === true` and the board has a `sessionId`. It does the same with `{ mode: 'current', sessionId }` and does not navigate.
- **Errors:** they render through the existing `actionError` / `ErrorLine` path. The `error.<code>` locale keys cover the new codes.
- **CSS:** add a small `.rb-start { margin-top: 6px; gap: 8px; }` next to the existing `.rb-row` rules.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm run check && npm test 2>&1 | grep -E "^ℹ (pass|fail)"`

- [ ] **Step 5: Commit**

```bash
git add client.js locale/en.json locale/vi.json tests/unit/client.test.mjs && git commit -m "Start and Claim here controls on claimable task cards"
```

---

### Task 5: Docs, the gate, and submit

**Files:**
- Modify: `SPEC.md` (the §10 HTTP routes table and the §6 error codes), `CONTRACTS.md` (the `src/start.mjs`, `src/git.mjs` and `src/lifecycle.mjs` entries), and `README.md` (a "Start a task" usage paragraph)

- [ ] **Step 1: Update the docs**
  - Document `GET /capabilities`, `POST /tasks/:id/start`, the four new error codes, the branch and path naming, and the "never deletes" rule.
  - Add one README paragraph on Start and Claim here.
  - Run `npm test` to confirm the term gate is still green.
- [ ] **Step 2: Commit.** Use the message `git commit -am "Document Start a task"`.
- [ ] **Step 3: Run the whole-branch code review.** Use the `requesting-code-review` skill on `git merge-base main HEAD..HEAD`. Fix Critical and Important findings, then review again.
- [ ] **Step 4: Run the QA loop.** QA verifies every Done-when item:
  - **Offline:** all unit and host tests; an e2e run in a temp repo with real git, the real service, and fake DSH ports (both modes and every failure path); `/capabilities` and `/tasks/:id/start` over real HTTP; client render in en and vi.
  - **Live GUI:** needs a plugin reload after merge. QA lists the exact click script for the human.
- [ ] **Step 5: After QA approves, call `roadmap_submit`.** Include the review verdict, the QA report path, and the cutover steps: merge, reload the plugin, then the live click check for both controls.
