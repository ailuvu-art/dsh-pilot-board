/**
 * Service tests (CONTRACTS.md `src/service.mjs`, SPEC §3, §5, §7, §9).
 *
 * Git is a fake: no real repository, no processes. The fake maps a working
 * directory to a worktree of one project — all worktrees share one common dir,
 * exactly the situation SPEC §2 describes — and serves ROADMAP.md from memory
 * with a controllable commit id.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'
import { approvalMessage, collectFeedback, createRoadmapService, feedbackMessage } from '../../src/core/service.mjs'
import { memoryTable, newProjectRecord } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Demo project

## M1: Foundation
Goal: get the basics in place.

### M1.1: CI setup
Set up the pipeline.
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
Schema first, then migrations.
- Depends: M1.1

### M1.3: Auth
- Depends: M1.2
`

/** One repository with two worktrees (SPEC §2: agents work in separate worktrees). */
const REPO = { projectId: 'a1b2c3d4e5f60718', commonDir: '/repos/demo/.git', repoName: 'demo' }
const WORKTREES = {
  '/worktrees/demo-a': { toplevel: '/worktrees/demo-a', branch: 'feat/a' },
  '/worktrees/demo-b': { toplevel: '/worktrees/demo-b', branch: 'feat/b' },
}

/**
 * Fake git module with call counters and knobs for the missing-headroadmap case.
 * @param {{ roadmap?: string|null, commits?: string[], head?: (calls: number) => string|null }} [options]
 */
function fakeGit(options = {}) {
  const state = {
    roadmap: options.roadmap === undefined ? ROADMAP : options.roadmap,
    commits: options.commits ?? ['c0ffee0000000000000000000000000000000001'],
    readCalls: 0,
    headCalls: 0,
    head: options.head ?? (() => state.commits.at(-1) ?? null),
    detach: false,
  }
  const git = {
    state,
    resolveProject: async (cwd) => {
      const worktree = WORKTREES[cwd]
      if (worktree === undefined) return null
      return { ...REPO, toplevel: worktree.toplevel }
    },
    readBaseFile: async (_cwd, _branch, _path) => {
      state.readCalls += 1
      if (state.roadmap === null) return null
      return { commit: state.commits.at(-1) ?? null, text: state.roadmap }
    },
    baseHead: async () => {
      state.headCalls += 1
      return state.head(state.headCalls)
    },
    currentBranch: async (cwd) => {
      if (state.detach) return 'HEAD@c0ffee0'
      const branch = WORKTREES[cwd]?.branch
      if (branch === undefined) throw new Error('not a repository')
      return branch
    },
  }
  return git
}

/**
 * Build a service over a fresh memory table and fake git. The project record
 * is registered as a session's first tool call would: on first sight.
 * @param {{ config?: object, git?: ReturnType<typeof fakeGit>, now?: () => number,
 *           deliverFeedback?: Function, sessionExists?: Function, registered?: boolean,
 *           table?: ReturnType<typeof memoryTable>, revisions?: ReturnType<typeof memoryTable>, decisions?: ReturnType<typeof memoryTable>|null, archives?: { get: Function, put: Function } }} [options]
 */
function setup({ config = {}, git = fakeGit(), now, deliverFeedback, sessionExists, registered = true, table = memoryTable(), revisions = memoryTable(), decisions = memoryTable(), archives } = {}) {
  const resolved = resolveConfig(config)
  const record = newProjectRecord({ ...REPO, baseBranch: resolved.baseBranch, roadmapPath: resolved.roadmapPath }, 1)
  if (registered) table.put(REPO.projectId, record)
  const notices = []
  const service = createRoadmapService({
    table,
    config: resolved,
    git,
    now: now ?? (() => 1_700_000_000_000),
    deliverFeedback,
    sessionExists,
    archives,
    revisions,
    decisions: decisions ?? undefined,
    logger: { info() {}, warn: (message) => notices.push(String(message)) },
  })
  return { table, revisions, decisions, service, git, notices, projectId: REPO.projectId }
}

const COMPACT_ROADMAP = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n### M1.2: two\n### M1.3: three\n### M1.4: four\n'
/** @param {string} projectId @param {{ taskId: string, seq: number }} at */
function archiveKey(projectId, { taskId, seq }) {
  return JSON.stringify([projectId, taskId, seq])
}

/**
 * Archive table double: a memory table that records every read, can fail a
 * write once (`failNext`), and can stage a write as applied-but-unacked.
 * @param {{ failNext?: boolean }} [options]
 */
function archiveSpy(options = {}) {
  const stored = memoryTable()
  const archive = { reads: 0, writes: 0, stored, failNext: options.failNext === true }
  archive.readTask = async (projectId, taskId, through) => {
    archive.reads += 1
    return [...stored.entries()].filter(([key]) => {
      const [project, task, seq] = JSON.parse(key)
      return project === projectId && task === taskId && seq <= through
    }).map(([, event]) => event).sort((a, b) => a.seq - b.seq)
  }
  archive.put = async (key, value) => {
    archive.writes += 1
    await stored.put(key, value)
    if (archive.failNext) {
      archive.failNext = false
      throw new Error('archive medium unavailable')
    }
  }
  return archive
}

const A = (sessionId = 'sess-a') => ({ sessionId, cwd: '/worktrees/demo-a' })
const B = (sessionId = 'sess-b') => ({ sessionId, cwd: '/worktrees/demo-b' })

/** @param {import('../../src/core/service.mjs').BoardView} view @param {string} taskId */
function task(view, taskId) {
  for (const milestone of view.milestones) for (const p of milestone.tasks) if (p.id === taskId) return p
  throw new Error(`no task ${taskId}`)
}

/** @param {import('../../src/core/service.mjs').BoardView} view @param {string} branch */
function taskByBranch(view, branch) {
  for (const milestone of view.milestones) for (const p of milestone.tasks) if (p.claim?.branch === branch) return p
  return null
}

/**
 * @param {() => Promise<unknown>} fn @param {string} code
 */
async function rejectsWith(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error instanceof RoadmapError, `expected RoadmapError, got ${error}`)
    assert.equal(error.code, code)
    return true
  })
}

// ── views and project identity ─────────────────────────────────────────────

test('projectForCwd maps every worktree to one project record; not-a-project elsewhere', async () => {
  const { service, table, projectId } = setup()
  assert.equal(await service.projectForCwd('/worktrees/demo-a'), projectId)
  assert.equal(await service.projectForCwd('/worktrees/demo-b'), projectId)
  assert.equal(table.size, 1)
  assert.deepEqual(service.listProjects(), [{ projectId, repoName: 'demo' }])
  await rejectsWith(() => service.projectForCwd('/tmp/nowhere'), 'not-a-project')
})

test('refresh derives the view from parser + fold: title, milestones, progress, base commit', async () => {
  const { service, git, projectId } = setup()
  const view = await service.refresh(projectId, { force: true })
  assert.equal(view.v, 1)
  assert.equal(view.title, 'Demo project')
  assert.deepEqual(view.project, {
    projectId,
    repoName: 'demo',
    baseBranch: 'main',
    roadmapPath: 'ROADMAP.md',
    baseCommit: 'c0ffee0000000000000000000000000000000001',
    verifyCommand: '',
  })
  assert.equal(view.integrating, null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.milestones.map((milestone) => milestone.id), ['M1'])
  assert.deepEqual(view.milestones[0].progress, { done: 0, total: 3 })
  assert.deepEqual(view.removedTasks, [])
  assert.deepEqual(task(view, 'M1.1'), {
    id: 'M1.1',
    title: 'CI setup',
    description: 'Set up the pipeline.',
    doneWhen: 'pipeline green on PR',
    depends: [],
    status: 'todo',
    claim: null,
    chatSessionIds: [],
    lastSummary: null,
    blockerReason: null,
    needsHumanInput: false,
    timeline: [],
    target: null,
    integration: null,
    mergeable: false,
  })
  assert.equal(git.state.readCalls, 1)
})

test('status lists claimable tasks by dependency; empty once the session holds a claim', async () => {
  const { service } = setup()
  const first = await service.status(A())
  assert.deepEqual(first.claimable, ['M1.1'])
  assert.equal(first.ownTaskId, null)

  // Somebody else claims M1.1 and M1.2 is not claimable by B either.
  await service.claim({ ...A(), taskId: 'M1.1' })
  const second = await service.status(B())
  assert.equal(second.ownTaskId, null)
  assert.deepEqual(second.claimable, [])

  // SPEC §5 counts `review` as an active claim: A keeps its claim on M1.1
  // while it waits for the human, so it has nothing claimable and cannot take
  // a second task — not even a dependency-free one.
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  const waiting = await service.status(A())
  assert.equal(waiting.ownTaskId, 'M1.1')
  assert.deepEqual(waiting.claimable, [])
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M1.1' }), 'already-claimed')

  // Only once the human approves is the claim gone.
  await service.approve({ projectId: REPO.projectId, taskId: 'M1.1' })
  const free = await service.status(A())
  assert.equal(free.ownTaskId, null)
  assert.deepEqual(free.claimable, ['M1.2'])
})

test('a session waiting for review cannot claim a dependency-free task', async () => {
  const roadmap = '# Roadmap: Two milestones\n## M1: A\n### M1.1: one\n## M2: B\n### M2.1: two\n'
  const { service, projectId } = setup({ git: fakeGit({ roadmap }) })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  // M2.1 is claimable for anybody else...
  assert.deepEqual((await service.status(B())).claimable, ['M2.1'])
  // ...but not for the session whose task is in review.
  assert.deepEqual((await service.status(A())).claimable, [])
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M2.1' }), 'session-has-claim')
})

test('claim records session, worktree, branch and time; detached HEAD is recorded', async () => {
  const git = fakeGit()
  const { service } = setup({ git })
  const { task: claimed } = await service.claim({ ...A(), taskId: 'M1.1' })
  assert.equal(claimed.status, 'in_progress')
  assert.deepEqual(claimed.claim, {
    sessionId: 'sess-a',
    worktree: '/worktrees/demo-a',
    branch: 'feat/a',
    at: 1_700_000_000_000,
  })
  assert.deepEqual(claimed.timeline.map((event) => [event.seq, event.kind, event.actor]), [[1, 'claim', 'agent']])

  git.state.detach = true
  await service.approve({ projectId: REPO.projectId, taskId: 'M1.1' }).catch(() => {})
  const reopened = setup({ git }).service
  await reopened.claim({ ...A(), taskId: 'M1.1' })
  await reopened.reopen({ projectId: REPO.projectId, taskId: 'M1.1' }).catch(() => {})
  const view = await reopened.refresh(REPO.projectId, { force: true })
  assert.equal(task(view, 'M1.1').claim.branch, 'HEAD@c0ffee0')
})

// ── SPEC §2 exit check: two worktrees, two tasks, one board ────────────────

test('two sessions in two worktrees claim different tasks and share one board', async () => {
  const { service, projectId } = setup()
  const first = await service.claim({ ...A(), taskId: 'M1.1' })
  // M1.2 depends on M1.1, which is only in_progress: open dependency.
  await rejectsWith(() => service.claim({ ...B(), taskId: 'M1.2' }), 'dependencies-open')
  // M1.1 is taken anyway.
  await rejectsWith(() => service.claim({ ...B(), taskId: 'M1.1' }), 'already-claimed')

  // Both worktrees see the same board: the claim of A is visible from B.
  const fromB = await service.status(B())
  assert.deepEqual(fromB.view.project, first.view.project)
  assert.equal(task(fromB.view, 'M1.1').status, 'in_progress')
  assert.equal(task(fromB.view, 'M1.1').claim.sessionId, 'sess-a')
  assert.equal(fromB.ownTaskId, null)
})

test('a second claim on the same task fails with already-claimed, naming the holder', async () => {
  const { service } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  await assert.rejects(() => service.claim({ ...B(), taskId: 'M1.1' }), (error) => {
    assert.equal(error.code, 'already-claimed')
    assert.match(error.message, /sess-a/)
    return true
  })
})

test('claim fails with dependencies-open until every dependency is done', async () => {
  const { service, projectId } = setup()
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M1.2' }), 'dependencies-open')
  await service.claim({ ...A(), taskId: 'M1.1' })
  await rejectsWith(() => service.claim({ ...B(), taskId: 'M1.2' }), 'dependencies-open')
  // Approving M1.1 needs it in review first.
  await service.submit({ ...A(), taskId: 'M1.1', text: 'pipeline green' })
  await service.approve({ projectId, taskId: 'M1.1' })
  const { task: claimed } = await service.claim({ ...B(), taskId: 'M1.2' })
  assert.equal(claimed.status, 'in_progress')
})

test('claim fails with session-has-claim when the session already holds another task', async () => {
  const roadmap = `# Roadmap: Two milestones
## M1: A
### M1.1: one
### M1.2: two
## M2: B
### M2.1: three
`
  const { service } = setup({ git: fakeGit({ roadmap }) })
  await service.claim({ ...A(), taskId: 'M1.1' })
  // M1.2 and M2.1 are both claimable on their own, but A already holds M1.1.
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M1.2' }), 'session-has-claim')
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M2.1' }), 'session-has-claim')
  // Another session may still take a free task.
  const { task: other } = await service.claim({ ...B(), taskId: 'M2.1' })
  assert.equal(other.claim.sessionId, 'sess-b')
})

test('unknown task ids are rejected with unknown-task', async () => {
  const { service } = setup()
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M9.9' }), 'unknown-task')
})

test('checkClaimable returns a claimable todo task and the project record fields', async () => {
  const { service, git, projectId } = setup()
  const before = git.state.headCalls
  const result = await service.checkClaimable({ projectId, taskId: 'M1.1' })
  assert.equal(result.task.id, 'M1.1')
  assert.equal(result.task.status, 'todo')
  assert.equal(result.task.title, 'CI setup')
  assert.deepEqual(result.record, { commonDir: '/repos/demo/.git', repoName: 'demo', baseBranch: 'main' })
  assert.ok(git.state.headCalls > before, 'checkClaimable forces a head check')
})

test('checkClaimable rejects an already-claimed task with the claim message', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  await assert.rejects(() => service.checkClaimable({ projectId, taskId: 'M1.1' }), (error) => {
    assert.ok(error instanceof RoadmapError)
    assert.equal(error.code, 'already-claimed')
    assert.equal(error.message, 'task M1.1 is already claimed by session sess-a (in_progress)')
    return true
  })
  await rejectsWith(() => service.checkClaimable({ projectId, taskId: 'M1.2' }), 'dependencies-open')
})

test('checkClaimable checks session-has-claim only when a sessionId is given', async () => {
  const { service, projectId } = setup({ git: fakeGit({ roadmap: COMPACT_ROADMAP }) })
  await service.claim({ ...A(), taskId: 'M1.1' })
  const free = await service.checkClaimable({ projectId, taskId: 'M1.2' })
  assert.equal(free.task.id, 'M1.2')
  await rejectsWith(() => service.checkClaimable({ projectId, taskId: 'M1.2', sessionId: 'sess-a' }), 'session-has-claim')
  const other = await service.checkClaimable({ projectId, taskId: 'M1.2', sessionId: 'sess-b' })
  assert.equal(other.task.id, 'M1.2')
})

// ── review flow ────────────────────────────────────────────────────────────

test('submit -> approve -> done; an agent can never reach done itself', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const submitted = await service.submit({ ...A(), taskId: 'M1.1', text: 'green on PR 12' })
  assert.equal(submitted.task.status, 'review')
  assert.equal(submitted.task.lastSummary, 'green on PR 12')
  assert.equal(submitted.task.claim.sessionId, 'sess-a', 'review keeps the claim')

  // Agents have no operation that reaches `done`: their writes keep the task
  // in review (note is the only one allowed there), and only the human
  // `approve` board action moves it on.
  for (const write of [
    () => service.note({ ...A(), taskId: 'M1.1', text: 'waiting' }),
    () => service.submit({ ...A(), taskId: 'M1.1', text: 'again' }),
    () => service.unblock({ ...A(), taskId: 'M1.1' }),
    () => service.claim({ ...A(), taskId: 'M1.1' }),
  ]) {
    const outcome = await write().then((result) => result.task.status, (error) => error.code)
    assert.notEqual(outcome, 'done')
  }
  assert.equal(task(await service.refresh(projectId, { force: true }), 'M1.1').status, 'review')

  const approved = await service.approve({ projectId, taskId: 'M1.1' })
  const done = task(approved, 'M1.1')
  assert.equal(done.status, 'done')
  assert.equal(done.claim, null)
  assert.deepEqual(approved.milestones[0].progress, { done: 1, total: 3 })
  // Done tasks are not claimable any more.
  await rejectsWith(() => service.claim({ ...B(), taskId: 'M1.1' }), 'already-claimed')
})

test('non-holder tool calls fail with not-claim-holder', async () => {
  const { service } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  await rejectsWith(() => service.submit({ ...B(), taskId: 'M1.1', text: 'mine' }), 'not-claim-holder')
})

test('feedback delivery: claimant gets the SPEC §7 text as a follow-up and keeps the claim', async () => {
  const delivered = []
  const { service, projectId } = setup({ deliverFeedback: async (sessionId, message) => { delivered.push({ sessionId, message }); return { ok: true } } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ready' })
  const view = await service.feedback({ projectId, taskId: 'M1.1', text: 'Add a retry to the deploy step.' })

  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].sessionId, 'sess-a')
  assert.equal(
    delivered[0].message,
    '[Roadmap review] Feedback on M1.1 "CI setup":\nAdd a retry to the deploy step.\nAddress it, then call roadmap_submit again.',
  )
  assert.equal(delivered[0].message, feedbackMessage({ id: 'M1.1', title: 'CI setup' }, 'Add a retry to the deploy step.'))

  const after = task(view, 'M1.1')
  assert.equal(after.status, 'in_progress')
  assert.equal(after.claim.sessionId, 'sess-a', 'the claim is kept')
  assert.deepEqual(after.timeline.map((event) => event.kind), ['claim', 'submit', 'feedback'])
  assert.equal(after.timeline.at(-1).actor, 'human')
})

test('approval is delivered to the claimant session after the task is done', async () => {
  const delivered = []
  const { service, projectId } = setup({ deliverFeedback: async (sessionId, message) => { delivered.push({ sessionId, message }); return { ok: true } } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ready' })
  const view = await service.approve({ projectId, taskId: 'M1.1' })

  assert.equal(task(view, 'M1.1').status, 'done')
  assert.deepEqual(delivered, [{ sessionId: 'sess-a', message: approvalMessage({ id: 'M1.1', title: 'CI setup' }) }])
  assert.match(delivered[0].message, /^\[Roadmap review\] Approved M1\.1 "CI setup"/)
})

test('undeliverable approval keeps the task done', async () => {
  const { service, projectId } = setup({ deliverFeedback: async () => { throw new Error('gone') } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ready' })
  const view = await service.approve({ projectId, taskId: 'M1.1' })
  assert.equal(task(view, 'M1.1').status, 'done')
})

test('feedback on a task that is not in review is refused and not delivered', async () => {
  const delivered = []
  const { service, projectId } = setup({ deliverFeedback: async (sessionId, message) => { delivered.push(message); return { ok: true } } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await rejectsWith(() => service.feedback({ projectId, taskId: 'M1.1', text: 'too early' }), 'invalid-transition')
  assert.deepEqual(delivered, [])
})

test('undeliverable feedback: task released to todo and the next claimant gets the feedback', async () => {
  const delivered = []
  const { service, projectId, notices } = setup({
    deliverFeedback: async (sessionId, message) => { delivered.push({ sessionId, message }); return { ok: false, code: 'session/not-found' } },
  })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ready' })
  const view = await service.feedback({ projectId, taskId: 'M1.1', text: 'Clean up the test names.' })

  const released = task(view, 'M1.1')
  assert.equal(delivered.length, 1, 'delivery was attempted once')
  assert.equal(released.status, 'todo')
  assert.equal(released.claim, null)
  const kinds = released.timeline.map((event) => `${event.actor}:${event.kind}`)
  assert.deepEqual(kinds, ['agent:claim', 'agent:submit', 'human:feedback', 'system:release'])
  assert.match(released.timeline.at(-1).text, /feedback undeliverable: session\/not-found/)
  assert.equal(notices.filter((line) => line.includes('undeliverable')).length, 1)

  // A different session claims it later and receives the earlier feedback.
  const { task: claimed, feedback } = await service.claim({ ...B(), taskId: 'M1.1' })
  assert.equal(claimed.status, 'in_progress')
  assert.deepEqual(feedback, ['Clean up the test names.'])
})

test('collectFeedback lists every feedback text once, oldest first', () => {
  const events = [
    { seq: 1, taskId: 'P', kind: 'claim', actor: 'agent', sessionId: 's1', at: 1 },
    { seq: 2, taskId: 'P', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'v1', at: 2 },
    { seq: 3, taskId: 'P', kind: 'feedback', actor: 'human', text: 'first', at: 3 },
    { seq: 4, taskId: 'P', kind: 'release', actor: 'system', text: 'feedback undeliverable: x (feedback text kept: "first")', at: 4 },
    { seq: 5, taskId: 'P', kind: 'claim', actor: 'agent', sessionId: 's2', at: 5 },
    { seq: 6, taskId: 'P', kind: 'submit', actor: 'agent', sessionId: 's2', text: 'v2', at: 6 },
    { seq: 7, taskId: 'P', kind: 'feedback', actor: 'human', text: 'second', at: 7 },
  ]
  // A hand-built ledger the fold would keep in one state; feed the state shape directly.
  assert.deepEqual(collectFeedback({ events }), ['first', 'second'])
  // The cap removed the feedback event: its text survives on the marker.
  assert.deepEqual(collectFeedback({ events: events.filter((event) => event.seq !== 3) }), ['first', 'second'])
  assert.deepEqual(collectFeedback(undefined), [])
})

test('claim result carries all feedback of the task, and a re-delivered one is not duplicated', async () => {
  const responses = [{ ok: true }, { ok: false, code: 'timeout' }]
  const { service, projectId } = setup({ deliverFeedback: async () => responses.shift() })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'v1' })
  await service.feedback({ projectId, taskId: 'M1.1', text: 'first' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'v2' })
  const view = await service.feedback({ projectId, taskId: 'M1.1', text: 'second' })
  assert.equal(task(view, 'M1.1').status, 'todo')
  const { feedback } = await service.claim({ ...B(), taskId: 'M1.1' })
  assert.deepEqual(feedback, ['first', 'second'])
})

// ── human release / reopen ─────────────────────────────────────────────────

test('reopen: reassigns to the last claimant while it exists and is free, else todo', async () => {
  const alive = new Set(['sess-a'])
  const { service, projectId } = setup({ sessionExists: (sessionId) => alive.has(sessionId) })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  await service.approve({ projectId, taskId: 'M1.1' })

  const assigned = await service.reopen({ projectId, taskId: 'M1.1' })
  const restored = task(assigned, 'M1.1')
  assert.equal(restored.status, 'in_progress')
  assert.equal(restored.claim.sessionId, 'sess-a')
  assert.equal(restored.timeline.at(-1).actor, 'human')

  // Back to done, then the session is gone.
  await service.submit({ ...A(), taskId: 'M1.1', text: 'again' })
  await service.approve({ projectId, taskId: 'M1.1' })
  alive.delete('sess-a')
  const unassigned = await service.reopen({ projectId, taskId: 'M1.1' })
  assert.equal(task(unassigned, 'M1.1').status, 'todo')
  assert.equal(task(unassigned, 'M1.1').claim, null)
})

test('reopen on a done task restores the old claimant worktree and branch from its claim', async () => {
  const { service, projectId } = setup({ sessionExists: () => true })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  await service.approve({ projectId, taskId: 'M1.1' })
  const view = await service.reopen({ projectId, taskId: 'M1.1' })
  assert.deepEqual(task(view, 'M1.1').claim, { sessionId: 'sess-a', worktree: '/worktrees/demo-a', branch: 'feat/a', at: 1_700_000_000_000 })
})

// ── auto-release ───────────────────────────────────────────────────────────

test('releaseSession releases in_progress and blocked claims and leaves finished work alone', async () => {
  // Independent tasks, so two sessions can hold one each at the same time.
  const roadmap = '# Roadmap: Flat\n## M1: A\n### M1.1: one\n### M1.2: two\n### M1.3: three\n'
  const { service, projectId } = setup({ git: fakeGit({ roadmap }) })
  // A: M1.1 submitted (review). B: M1.2 blocked.
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ok' })
  await service.claim({ ...B(), taskId: 'M1.2' })
  const blocked = await service.block({ ...B(), taskId: 'M1.2', text: 'needs a DB' })
  assert.equal(blocked.task.status, 'blocked')

  assert.equal(await service.releaseSession('sess-b', 'workspace/session-archived'), 1)
  const afterB = await service.refresh(projectId, { force: true })
  const releasedTask = task(afterB, 'M1.2')
  assert.equal(releasedTask.status, 'todo')
  assert.equal(releasedTask.claim, null)
  assert.equal(releasedTask.timeline.at(-1).kind, 'release')
  assert.match(releasedTask.timeline.at(-1).text, /workspace\/session-archived/)
  assert.equal(await service.releaseSession('sess-b', 'error'), 0, 'nothing left to release')

  // A's submitted task is a live review: not touched by someone else's end.
  assert.equal(await service.releaseSession('sess-b', 'error'), 0)
  assert.equal(task(await service.refresh(projectId, { force: true }), 'M1.1').status, 'review')
})

test('auto-release never touches a task in review (SPEC §5)', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'ok' })
  assert.equal(await service.releaseSession('sess-a', 'workspace/session-archived'), 0)
  const view = await service.refresh(projectId, { force: true })
  assert.equal(task(view, 'M1.1').status, 'review')
  assert.equal(task(view, 'M1.1').lastSummary, 'ok')
  const last = task(view, 'M1.1').timeline.at(-1)
  assert.equal(last.kind, 'submit')
})

// ── orphan-state in removedTasks ───────────────────────────────────────────

test('a status for a task removed from ROADMAP.md is an orphan-state error and a removedTask', async () => {
  // Four independent tasks, so dropping any of them never breaks a dependency.
  const roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n### M1.2: two\n### M1.3: three\n### M1.4: four\n'
  const git = fakeGit({ roadmap })
  const { service, projectId } = setup({ git })
  // M1.2 is claimed and M1.3 is finished and approved; M1.4 never touched.
  await service.claim({ ...B(), taskId: 'M1.2' })
  await service.claim({ ...A(), taskId: 'M1.3' })
  await service.submit({ ...A(), taskId: 'M1.3', text: 'done' })
  await service.approve({ projectId, taskId: 'M1.3' })

  // M1.3 and M1.4 disappear from the base branch.
  git.state.roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n### M1.2: two\n'
  const view = await service.refresh(projectId, { force: true })

  // Only M1.3 has ledger state, so only it is an orphan (SPEC §4).
  assert.deepEqual(view.errors.map((error) => error.code), ['orphan-state'])
  assert.match(view.errors[0].message, /M1\.3/)
  assert.deepEqual(view.milestones[0].tasks.map((entry) => entry.id), ['M1.1', 'M1.2'])
  assert.equal(view.removedTasks.length, 1)
  const removed = view.removedTasks[0]
  assert.equal(removed.id, 'M1.3')
  assert.equal(removed.status, 'done')
  assert.equal(removed.claim, null)
  assert.deepEqual(removed.timeline.map((event) => event.kind), ['claim', 'submit', 'approve'])

  // Now the claimed task disappears too: status, claim and timeline survive.
  git.state.roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n'
  const trimmed = await service.refresh(projectId, { force: true })
  const claimed = trimmed.removedTasks.find((entry) => entry.id === 'M1.2')
  assert.equal(claimed?.status, 'in_progress')
  assert.equal(claimed?.claim.sessionId, 'sess-b')
  assert.equal(claimed?.timeline.length, 1)
  assert.deepEqual(trimmed.errors.map((error) => error.code), ['orphan-state', 'orphan-state'])
  // The approved task stays done: its dependants would still see it as done.
  assert.equal(trimmed.removedTasks.find((entry) => entry.id === 'M1.3')?.status, 'done')

  // Valid tasks still work while the file has problems (CONTRACTS).
  const { task: now } = await service.claim({ ...A(), taskId: 'M1.1' })
  assert.equal(now.status, 'in_progress')
})

// ── roadmap-missing ────────────────────────────────────────────────────────

test('roadmap-missing: view keeps the error, no milestones, agent ops say unknown-task', async () => {
  const { service, projectId } = setup({ git: fakeGit({ roadmap: null }) })
  const view = await service.refresh(projectId, { force: true })
  assert.deepEqual(view.errors.map((error) => error.code), ['roadmap-missing'])
  assert.deepEqual(view.milestones, [])
  assert.equal(view.project.baseCommit, null)
  assert.equal(view.errors[0].message, 'No ROADMAP.md on branch main.')

  const status = await service.status(A())
  assert.deepEqual(status.claimable, [])
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M1.1' }), 'unknown-task')
})

test('refresh never throws when git itself fails; the board reports missing', async () => {
  const git = fakeGit()
  git.readBaseFile = async () => { throw new Error('git timed out') }
  git.baseHead = async () => { throw new Error('git timed out') }
  const { service, projectId } = setup({ git })
  const view = await service.refresh(projectId, { force: true })
  assert.equal(view.errors[0].code, 'roadmap-missing')
})

// ── subscribe ──────────────────────────────────────────────────────────────

test('subscribe is notified after every mutation and force refresh; unsubscribe stops it', async () => {
  const { service, projectId } = setup()
  await service.refresh(projectId, { force: true })
  /** @type {import('../../src/core/service.mjs').BoardView[]} */
  const seen = []
  const stop = service.subscribe(projectId, (view) => seen.push(view))

  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.note({ ...A(), taskId: 'M1.1', text: 'started' })
  await service.block({ ...A(), taskId: 'M1.1', text: 'waiting for CI' })
  await service.unblock({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'done' })
  await service.release({ projectId, taskId: 'M1.1' })
  await service.refresh(projectId, { force: true })

  // One notification per call (the agent ops also re-read the roadmap, but a
  // re-read that is not a mutation is not announced twice).
  assert.equal(seen.length, 7)
  assert.deepEqual(seen.map((view) => task(view, 'M1.1').status), [
    'in_progress', 'in_progress', 'blocked', 'in_progress', 'review', 'todo', 'todo',
  ])
  // Every published view equals what `view()` returns afterwards.
  assert.equal(service.view(projectId), seen.at(-1))

  stop()
  await service.claim({ ...B(), taskId: 'M1.1' })
  assert.equal(seen.length, 7)
})

test('a throwing subscriber does not break the mutation', async () => {
  const { service, projectId } = setup()
  await service.refresh(projectId, { force: true })
  service.subscribe(projectId, () => { throw new Error('boom') })
  const ok = []
  service.subscribe(projectId, (view) => ok.push(view))
  const { task: claimed } = await service.claim({ ...A(), taskId: 'M1.1' })
  assert.equal(claimed.status, 'in_progress')
  assert.equal(ok.length, 1)
})

test('subscribe on an unknown project is refused', () => {
  const { service } = setup()
  assert.throws(() => service.subscribe('nope', () => {}), (error) => error.code === 'unknown-project')
})

// ── head-check throttling ──────────────────────────────────────────────────

test('refresh waits pollIntervalMs between base-head checks unless forced', async () => {
  let clock = 1_000_000
  const git = fakeGit()
  const { service, projectId } = setup({ git, now: () => clock })

  await service.refresh(projectId)
  assert.equal(git.state.headCalls, 1)
  await service.refresh(projectId)
  assert.equal(git.state.headCalls, 1, 'inside the window: no head check')

  clock += 4000
  await service.refresh(projectId)
  assert.equal(git.state.headCalls, 1)
  clock += 1000 // exactly pollIntervalMs (5000) reached
  await service.refresh(projectId)
  assert.equal(git.state.headCalls, 2)

  clock += 1
  await service.refresh(projectId, { force: true })
  assert.equal(git.state.headCalls, 3, 'force ignores the window')
})

test('a roadmap change on the base branch is picked up once the head moves', async () => {
  let clock = 1_000_000
  const git = fakeGit({ commits: ['1111111111111111111111111111111111111111'] })
  const { service, projectId } = setup({ git, now: () => clock })
  const before = await service.refresh(projectId)
  assert.equal(before.milestones[0].tasks.length, 3)

  git.state.commits.push('2222222222222222222222222222222222222222')
  git.state.roadmap = `${ROADMAP}\n### M1.4: Extra\n`
  clock += 10_000
  const after = await service.refresh(projectId)
  assert.equal(after.project.baseCommit, '2222222222222222222222222222222222222222')
  assert.equal(after.milestones[0].tasks.length, 4)
})

// ── per-project write serialisation ────────────────────────────────────────

test('concurrent writes of one project are serialised; only one claim per task wins', async () => {
  const { service, projectId } = setup()
  const contenders = Array.from({ length: 6 }, (_, index) => service.claim({ sessionId: `s${index}`, cwd: '/worktrees/demo-a', taskId: 'M1.1' }))
  const results = await Promise.allSettled(contenders)
  const wins = results.filter((result) => result.status === 'fulfilled')
  const losses = results.filter((result) => result.status === 'rejected')
  assert.equal(wins.length, 1)
  assert.equal(losses.length, 5)
  for (const loss of losses) assert.equal(loss.reason.code, 'already-claimed')
  const view = await service.refresh(projectId, { force: true })
  assert.deepEqual(task(view, 'M1.1').timeline.map((event) => event.kind), ['claim'])
})

test('concurrent claims from two worktrees serialise on the shared project', async () => {
  const { service } = setup()
  const [a, b] = await Promise.allSettled([
    service.claim({ sessionId: 'sess-a', cwd: '/worktrees/demo-a', taskId: 'M1.1' }),
    service.claim({ sessionId: 'sess-b', cwd: '/worktrees/demo-b', taskId: 'M1.1' }),
  ])
  assert.equal([a, b].filter((result) => result.status === 'fulfilled').length, 1)
})

// ── record, caps and settings ──────────────────────────────────────────────

test('every mutation persists a capped ledger; seq never renumbers', async () => {
  const { service, table, projectId } = setup({ config: { maxEventsPerProject: 10 } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  for (let i = 0; i < 15; i += 1) await service.note({ ...A(), taskId: 'M1.1', text: `note ${i}` })
  const record = table.get(projectId)
  assert.ok(record.events.length <= 15, 'notes are capped (transitions are kept)')
  const seqs = record.events.map((event) => event.seq)
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y))
  assert.equal(new Set(seqs).size, seqs.length)
  assert.equal(record.events[0].kind, 'claim')
  assert.equal(record.events.at(-1).seq, 16)
  assert.equal(task(service.view(projectId), 'M1.1').timeline.length, record.events.length)
})

test('the task timeline is bounded to the last timelineLimit events (default 50)', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  for (let i = 0; i < 60; i += 1) await service.note({ ...A(), taskId: 'M1.1', text: `n${i}` })
  const view = await service.refresh(projectId, { force: true })
  const timeline = task(view, 'M1.1').timeline
  assert.equal(timeline.length, 50)
  assert.equal(timeline.at(-1).text, 'n59')
})

test('setProjectSettings changes base branch / roadmap path and re-reads the board', async () => {
  const seen = []
  const git = fakeGit()
  const read = git.readBaseFile
  git.readBaseFile = async (cwd, branch, path, opts) => { seen.push(`${branch}:${path}`); return read(cwd, branch, path, opts) }
  const { service, projectId, table } = setup({ git })
  const view = await service.setProjectSettings(projectId, { baseBranch: 'trunk', roadmapPath: 'docs/ROADMAP.md' })
  assert.equal(view.project.baseBranch, 'trunk')
  assert.equal(view.project.roadmapPath, 'docs/ROADMAP.md')
  assert.equal(table.get(projectId).baseBranch, 'trunk')
  assert.equal(seen.at(-1), 'trunk:docs/ROADMAP.md')
  await assert.rejects(() => service.setProjectSettings(projectId, { roadmapPath: '/etc/passwd' }), TypeError)
  await assert.rejects(() => service.setProjectSettings('nope', { baseBranch: 'x' }), (error) => error.code === 'unknown-project')
})

test('view of an unknown project is unknown-project; close drops subscribers', async () => {
  const { service, projectId } = setup()
  assert.throws(() => service.view('nope'), (error) => error.code === 'unknown-project')
  await service.refresh(projectId, { force: true })
  let calls = 0
  service.subscribe(projectId, () => { calls += 1 })
  service.close()
  await service.refresh(projectId, { force: true })
  assert.equal(calls, 0)
})

// ── parser errors stay readable ────────────────────────────────────────────

test('parser errors are on the view while valid tasks keep working', async () => {
  const roadmap = `# Roadmap: Broken
## M1: A
### M1.1: one
- Depends: M1.2
### M1.2: two
- Depends: M1.1
`
  const { service, projectId } = setup({ git: fakeGit({ roadmap }) })
  const view = await service.refresh(projectId, { force: true })
  assert.ok(view.errors.some((error) => error.code === 'dependency-cycle'))
  assert.ok(view.errors.every((error) => typeof error.message === 'string' && error.message.length > 0))
  await rejectsWith(() => service.claim({ ...A(), taskId: 'M1.1' }), 'dependencies-open')
})

// ── claim worktree detection ───────────────────────────────────────────────

test('claim from an unknown directory is not-a-project', async () => {
  const { service } = setup()
  await rejectsWith(() => service.claim({ sessionId: 'x', cwd: '/tmp', taskId: 'M1.1' }), 'not-a-project')
})

test('a claim whose session never submitted still shows the branch in the view', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...B(), taskId: 'M1.1' })
  const view = await service.refresh(projectId, { force: true })
  assert.equal(taskByBranch(view, 'feat/b')?.id, 'M1.1')
})

// ── final-review fixes ─────────────────────────────────────────────────────

test('feedback is durable before delivery; undeliverable release gets the next unique seq', async () => {
  let table
  const seenAtDelivery = []
  const { service, projectId, table: t } = setup({
    deliverFeedback: async () => {
      seenAtDelivery.push(table.get(projectId).events.at(-1).kind)
      return { ok: false, code: 'session/not-found' }
    },
  })
  table = t
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'sum' })
  const view = await service.feedback({ projectId, taskId: 'M1.1', text: 'redo' })
  assert.deepEqual(seenAtDelivery, ['feedback'], 'feedback is persisted before the agent is messaged')
  const seqs = table.get(projectId).events.map((event) => event.seq)
  assert.equal(new Set(seqs).size, seqs.length, 'seq values are unique')
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'seq values are monotonic')
  assert.equal(task(view, 'M1.1').status, 'todo')
})

test('a delivery that throws after the feedback was stored still leaves a consistent ledger', async () => {
  const { service, projectId, table } = setup({ deliverFeedback: async () => { throw new Error('boom') } })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submit({ ...A(), taskId: 'M1.1', text: 'sum' })
  await service.feedback({ projectId, taskId: 'M1.1', text: 'redo' })
  assert.deepEqual(table.get(projectId).events.slice(-2).map((event) => [event.kind, event.actor]), [['feedback', 'human'], ['release', 'system']])
})

test('a claimed task removed from ROADMAP.md can be released by the human', async () => {
  const roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n### M1.2: two\n'
  const git = fakeGit({ roadmap })
  const { service, projectId } = setup({ git })
  await service.claim({ ...A(), taskId: 'M1.2' })
  git.state.roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.1: one\n'
  await service.refresh(projectId, { force: true })
  const view = await service.release({ projectId, taskId: 'M1.2' })
  assert.equal(view.removedTasks.find((entry) => entry.id === 'M1.2').status, 'todo')
  // The session is free again.
  const claimed = await service.claim({ ...A(), taskId: 'M1.1' })
  assert.equal(claimed.task.status, 'in_progress')
  // Still no new work on a removed task.
  await assert.rejects(service.claim({ ...B(), taskId: 'M1.2' }), { code: 'unknown-task' })
  await assert.rejects(service.release({ projectId, taskId: 'M9.9' }), { code: 'unknown-task' })
})

test('an open board checks the base head every pollIntervalMs and stops on last unsubscribe', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  try {
    let clock = 0
    const git = fakeGit()
    const { service, projectId } = setup({ git, now: () => clock, config: { pollIntervalMs: 1000 } })
    await service.refresh(projectId, { force: true })
    const views = []
    const off = service.subscribe(projectId, (view) => views.push(view))
    git.state.commits.push('c0ffee0000000000000000000000000000000002')
    clock += 1000
    t.mock.timers.tick(1000)
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.ok(views.some((view) => view.project.baseCommit === 'c0ffee0000000000000000000000000000000002'), 'new base commit is pushed')
    off()
    const before = git.state.headCalls
    clock += 5000
    t.mock.timers.tick(5000)
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(git.state.headCalls, before, 'no head checks after the last unsubscribe')
  } finally {
    t.mock.timers.reset()
  }
})

test('the current blocker reason survives more than 50 subsequent notes', async () => {
  const { service, projectId } = setup()
  const op = { ...A(), taskId: 'M1.1' }
  await service.claim(op)
  await service.block({ ...op, text: 'Previous reason' })
  await service.unblock(op)
  await service.block({ ...op, text: 'Awaiting approval' })
  for (let i = 0; i < 51; i++) await service.note({ ...op, text: `note ${i}` })
  const blocked = task(await service.refresh(projectId, { force: true }), op.taskId)
  assert.equal(blocked.timeline.length, 50)
  assert.ok(blocked.timeline.every(event => event.kind === 'note'))
  assert.equal(blocked.blockerReason, 'Awaiting approval')
  await service.unblock(op)
  assert.equal(task(service.view(projectId), op.taskId).blockerReason, null)
})

test('a block marked as needing human input is exposed on the TaskView only while blocked', async () => {
  const { service, projectId } = setup()
  const op = { ...A(), taskId: 'M1.1' }
  await service.claim(op)
  assert.equal(task(service.view(projectId), op.taskId).needsHumanInput, false)
  // An ordinary technical blocker carries no marker, whatever its reason says.
  await service.block({ ...op, text: 'Needs your input: the CI runner is down' })
  assert.equal(task(service.view(projectId), op.taskId).needsHumanInput, false)
  await service.unblock(op)
  const marked = await service.block({ ...op, text: 'Postgres or SQLite?', needsHumanInput: true })
  assert.equal(marked.task.needsHumanInput, true)
  assert.equal(marked.task.blockerReason, 'Postgres or SQLite?')
  // Notes (e.g. after the human answered in chat) do not clear it; only the owner's unblock does.
  await service.note({ ...op, text: 'human replied in chat' })
  assert.equal(task(service.view(projectId), op.taskId).needsHumanInput, true)
  const resumed = await service.unblock({ ...op, text: 'Going with Postgres' })
  assert.equal(resumed.task.needsHumanInput, false)
  assert.equal(resumed.task.status, 'in_progress')
})

test('a marked block from a session that does not hold the claim is rejected and leaves no badge', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  await rejectsWith(() => service.block({ ...B(), taskId: 'M1.1', text: 'Which option?', needsHumanInput: true }), 'not-claim-holder')
  const view = task(service.view(projectId), 'M1.1')
  assert.equal(view.status, 'in_progress')
  assert.equal(view.needsHumanInput, false)
})

test('a human-input block is cleared when the task is released', async () => {
  const { service, projectId } = setup()
  const op = { ...A(), taskId: 'M1.1' }
  await service.claim(op)
  await service.block({ ...op, text: 'Which option?', needsHumanInput: true })
  await service.release({ projectId, taskId: op.taskId })
  assert.equal(task(service.view(projectId), op.taskId).needsHumanInput, false)
})

// ── task chat links ─────────────────────────────────────────────────────────

test('task chat links follow claim recency across release, reassignment and completion', async () => {
  const { service, projectId } = setup()
  const human = { projectId, taskId: 'M1.1' }
  const first = { ...A(), taskId: human.taskId }
  const next = { ...B(), taskId: human.taskId }
  const links = (taskId = human.taskId) => task(service.view(projectId), taskId).chatSessionIds
  await service.claim(first)
  assert.deepEqual(links(), ['sess-a'])
  await service.release(human)
  assert.deepEqual(links(), ['sess-a'])
  await service.claim(next)
  assert.deepEqual(links(), ['sess-b', 'sess-a'])
  await service.release(human)
  await service.claim(first)
  await service.submit({ ...first, text: 'ready' })
  await service.approve(human)
  assert.deepEqual(links(), ['sess-a', 'sess-b'])
  assert.deepEqual(links('M1.2'), [])
})

test('task chat links ignore invalid claim transitions and arbitrary reopen sessions', async () => {
  const { service, table, projectId } = setup()
  const taskId = 'M1.1'
  const event = (seq, kind, actor, sessionId) => ({ seq, kind, actor, sessionId, taskId, at: seq })
  await table.put(projectId, { ...table.get(projectId), events: [
    event(1, 'claim', 'human', 'wrong-actor'),
    event(2, 'claim', 'agent', 'owner'),
    event(3, 'claim', 'agent', 'occupied'),
    { ...event(4, 'submit', 'agent', 'owner'), text: 'ready' },
    event(5, 'approve', 'human'),
    event(6, 'reopen', 'human', 'forged-reopen'),
  ] })
  assert.deepEqual(task(await service.refresh(projectId), taskId).chatSessionIds, ['owner'])
})

// ── ledger compaction ──────────────────────────────────────────────────────
test('task chat links recover distinct owners from a legacy compacted ledger', async () => {
  const archives = archiveSpy()
  const { service, table, projectId, git } = setup({ archives })
  const human = { projectId, taskId: 'M1.1' }
  const first = { ...A(), taskId: human.taskId }
  const next = { ...B(), taskId: human.taskId }
  await service.claim(first)
  await service.release(human)
  await service.claim(next)
  for (let i = 0; i < 50; i++) await service.note({ ...next, text: 'progress' })
  await service.submit({ ...next, text: 'ready' })
  await service.approve(human)
  const saved = table.get(projectId)
  assert.ok(saved.checkpoints[0].seq >= 3, 'both claim events are archived')
  service.close()
  const restart = (storage) => setup({ table, git, archives: storage, registered: false }).service
  const cold = restart()
  assert.deepEqual(task(await cold.refresh(projectId), human.taskId).chatSessionIds, ['sess-b', 'sess-a'])
  cold.close()

  const legacy = structuredClone(saved)
  delete legacy.checkpoints[0].state.chatSessionIds
  await table.put(projectId, legacy)
  const legacyReader = restart(archives)
  assert.deepEqual(task(await legacyReader.refresh(projectId), human.taskId).chatSessionIds, ['sess-b', 'sess-a'])
  legacyReader.close()
})

/** A done task whose compacted checkpoint predates `chatSessionIds`, owned by sess-b then sess-a. */
async function legacyCompactedProject() {
  const archives = archiveSpy()
  const { service, table, projectId, git } = setup({ archives })
  const human = { projectId, taskId: 'M1.1' }
  await service.claim({ ...A(), taskId: human.taskId })
  await service.release(human)
  await service.claim({ ...B(), taskId: human.taskId })
  for (let i = 0; i < 50; i++) await service.note({ ...B(), taskId: human.taskId, text: 'progress' })
  await service.submit({ ...B(), taskId: human.taskId, text: 'ready' })
  await service.approve(human)
  service.close()
  const legacy = structuredClone(table.get(projectId))
  delete legacy.checkpoints[0].state.chatSessionIds
  await table.put(projectId, legacy)
  const reader = setup({ table, git, archives, registered: false })
  return { ...reader, archives, human }
}

test('saving project settings keeps legacy chat links recovered by refresh', async () => {
  const { service, projectId, human } = await legacyCompactedProject()
  assert.deepEqual(task(await service.refresh(projectId), human.taskId).chatSessionIds, ['sess-b', 'sess-a'])
  const saved = await service.setProjectSettings(projectId, { verifyCommand: 'npm test' })
  assert.deepEqual(task(saved, human.taskId).chatSessionIds, ['sess-b', 'sess-a'])
  service.close()
})

test('legacy chat link recovery failure keeps the board and unrelated writes usable and retries later', async () => {
  const { service, table, projectId, human, archives, notices } = await legacyCompactedProject()
  const readTask = archives.readTask
  archives.readTask = async () => { throw new Error('archive medium unavailable') }
  // Fallback: the checkpoint's known links (its last claimant), not a rejection.
  assert.deepEqual(task(await service.refresh(projectId), human.taskId).chatSessionIds, ['sess-b'])
  assert.deepEqual(task(await service.readView(projectId), human.taskId).chatSessionIds, ['sess-b'])
  await service.claim({ ...A('sess-c'), taskId: 'M1.2' })
  await service.note({ ...A('sess-c'), taskId: 'M1.2', text: 'unrelated progress' })
  assert.equal(table.get(projectId).checkpoints[0].state.chatSessionIds, undefined, 'the degraded fallback is not persisted')
  assert.ok(notices.some(message => /archive medium unavailable/.test(message)))
  archives.readTask = readTask
  // An immediate unforced retry re-attempts recovery instead of serving the stale view.
  assert.deepEqual(task(await service.refresh(projectId), human.taskId).chatSessionIds, ['sess-b', 'sess-a'])
  service.close()
})

test('a write that recompacts an unrecovered legacy task fails without persisting fallback links', async () => {
  const { service, table, projectId, human, archives } = await legacyCompactedProject()
  const readTask = archives.readTask
  archives.readTask = async () => { throw new Error('archive medium unavailable') }
  const before = structuredClone(table.get(projectId))
  const integrate = () => service.recordIntegration({ ...human, outcome: 'conflict', text: 'Rebase stopped.' })
  await rejectsWith(integrate, 'unavailable')
  assert.deepEqual(table.get(projectId), before)
  archives.readTask = readTask
  await integrate()
  assert.deepEqual(table.get(projectId).checkpoints[0].state.chatSessionIds, ['sess-b', 'sess-a'])
  service.close()
})

test('archive failure leaves the active record unchanged; retry preserves recent timeline and reopen metadata', async () => {
  const archives = archiveSpy()
  const git = fakeGit({ roadmap: COMPACT_ROADMAP })
  const { service, table, projectId } = setup({ git, archives, deliverFeedback: async () => ({ ok: true }) })
  const op = { ...A(), taskId: 'M1.1' }
  await service.claim(op)
  await service.submit({ ...op, text: 'draft' })
  await service.feedback({ projectId, taskId: op.taskId, text: 'first review' })
  for (let i = 0; i < 60; i++) await service.note({ ...op, text: `note ${i}` })
  await service.submit({ ...op, text: 'final' })
  const before = structuredClone(table.get(projectId))
  archives.failNext = true
  const approve = () => service.approve({ projectId, taskId: op.taskId })
  await assert.rejects(approve(), /archive medium unavailable/)
  assert.deepEqual(table.get(projectId), before)
  assert.equal(task(await service.refresh(projectId, { force: true }), op.taskId).status, 'review')
  assert.equal(archives.writes, 1, 'the failed archive write is the only one that ran')
  await approve()
  const saved = table.get(projectId)
  const approval = saved.events.at(-1)
  const full = [...before.events, approval]
  assert.equal(approval.kind, 'approve')
  assert.deepEqual(saved.events, full.slice(-50))
  assert.deepEqual([...archives.stored.entries()], full.slice(0, -50).map(event => [archiveKey(projectId, event), event]))
  assert.equal(saved.checkpoints[0].state.events, undefined)
  assert.equal(saved.sequenceFloor, approval.seq)
  service.close()
  const restarted = setup({ git, table, archives, registered: false, sessionExists: () => true }).service
  // An overlapping archived prefix must not replay or appear in any timeline.
  await table.put(projectId, { ...saved, events: [before.events[0], ...saved.events] })
  const view = await restarted.refresh(projectId, { force: true })
  assert.equal(task(view, op.taskId).status, 'done')
  assert.equal(task(view, op.taskId).lastSummary, 'final')
  assert.deepEqual(task(view, op.taskId).timeline, full.slice(-50))
  const rv = await restarted.reopen({ projectId, taskId: op.taskId })
  assert.deepEqual(task(rv, op.taskId).claim, {
    sessionId: 'sess-a', worktree: '/worktrees/demo-a', branch: 'feat/a', at: 1_700_000_000_000,
  })
  await table.put(projectId, { ...table.get(projectId), sequenceFloor: 1000 })
  git.state.roadmap = '# Roadmap: Flat\n\n## M1: A\n### M1.2: two\n'
  assert.equal(await restarted.releaseSession('sess-a', 'session archived'), 1)
  assert.equal(table.get(projectId).events.at(-1).seq, 1001)
  assert.equal(restarted.view(projectId).removedTasks[0].status, 'todo')
  git.state.roadmap = COMPACT_ROADMAP
  const claimed = await restarted.claim({ ...B(), taskId: op.taskId })
  assert.deepEqual(claimed.feedback, ['first review'])
  assert.equal(archives.reads, 1)
})

test('repeated completion cycles bound checkpoint data apart from distinct chat IDs and preserve archived feedback', async () => {
  const archives = archiveSpy()
  const make = (storage) => setup({ git: fakeGit({ roadmap: COMPACT_ROADMAP }), archives: storage,
    sessionExists: () => true, deliverFeedback: async () => ({ ok: false, code: 'missing' }) })
  const compact = make(archives)
  const reference = make()
  const projectId = compact.projectId
  const taskId = 'M1.1'
  const human = { projectId, taskId }
  const step = async (method, op) => {
    const full = await reference.service[method](op)
    const bounded = await compact.service[method](op)
    if (method === 'claim') assert.deepEqual(bounded.feedback, full.feedback)
    else {
      const { timeline: _bounded, ...actual } = task(compact.service.view(projectId), taskId)
      const { timeline: _full, ...expected } = task(reference.service.view(projectId), taskId)
      assert.deepEqual(actual, expected)
    }
    return bounded
  }
  let checkpointBytes
  for (let i = 0; i < 12; i++) {
    const op = { ...A(`owner-${String(i).padStart(2, '0')}`), taskId }
    const next = { ...B(`finisher-${String(i).padStart(2, '0')}`), taskId }
    await step('claim', op)
    await step('submit', { ...op, text: 'draft' })
    await step('feedback', { ...human, text: `review ${i}: ${'x'.repeat(250)}` })
    await step('claim', next)
    for (let j = 0; j < 46; j++) await step('note', { ...next, text: 'progress' })
    await step('submit', { ...next, text: 'final' })
    await step('approve', human)
    const saved = compact.table.get(projectId)
    assert.equal(saved.events.length, 50)
    assert.equal(saved.events[0].kind, 'release', 'first retained event is the boundary marker')
    const { chatSessionIds, ...state } = saved.checkpoints[0].state
    assert.equal(new Set(chatSessionIds).size, chatSessionIds.length)
    const bytes = JSON.stringify({ ...saved.checkpoints[0], state }).length
    checkpointBytes ??= bytes
    assert.ok(bytes <= checkpointBytes + 15, `checkpoint grew from ${checkpointBytes} to ${bytes} bytes`)
    const before = archives.reads
    await compact.service.refresh(projectId, { force: true })
    await step('reopen', human)
    assert.equal(archives.reads, before, 'board refresh and ordinary reopen use no archive reads')
    await step('release', human)
  }
  const checkpoint = compact.table.get(projectId).checkpoints[0]
  await archives.put(JSON.stringify([projectId, taskId, checkpoint.seq + 10_000]),
    { seq: checkpoint.seq + 10_000, taskId, kind: 'feedback', actor: 'human', text: 'unpublished', at: 0 })
  const result = await step('claim', { ...A('final-claimant'), taskId })
  assert.deepEqual(result.feedback, Array.from({ length: 12 }, (_, i) => `review ${i}: ${'x'.repeat(250)}`))
})

const revisionMarkdown = '\r\n# Spec 🧪\r\n\r\n\tIndented with trailing spaces  \r\n'

test('revision submissions preserve exact Markdown, trusted ownership, and independent immutable rows', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const input = { type: 'spec', content: revisionMarkdown, author: 'spoofed', projectId: 'other', taskId: 'M99.1' }
  const first = await service.submitRevision(A(), input)
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(first, { id: first.id, projectId, taskId: 'M1.1', type: 'spec', author: A().sessionId, content: revisionMarkdown, number: 1, at: 1_700_000_000_000 })
  const second = await service.submitRevision(A(), { type: 'spec', content: '# Spec v2' })
  assert.notEqual(second.id, first.id)
  assert.deepEqual(service.getRevision({ projectId, revisionId: first.id }), first)
  second.content = 'tampered'
  const read = service.getRevision({ projectId, revisionId: second.id })
  assert.equal(read.content, '# Spec v2')
  read.author = 'tampered'
  assert.equal(service.getRevision({ projectId, revisionId: second.id }).author, A().sessionId)
})

test('revision submissions require the originating session to hold an in-progress claim', async () => {
  const { service, projectId, revisions } = setup()
  const submit = (caller = A()) => service.submitRevision(caller, { type: 'plan', content: '# Plan' })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await assert.rejects(() => submit({ ...A(), sessionId: 'same-checkout-other-session' }), { code: 'not-claim-holder' })
  await service.block({ ...A(), taskId: 'M1.1', text: 'Waiting' })
  await assert.rejects(() => submit(), { code: 'not-claim-holder' })
  await service.release({ projectId, taskId: 'M1.1' })
  await assert.rejects(() => submit(), { code: 'not-claim-holder' })
  assert.equal(revisions.size, 0)
})

test('revision submissions reject unsupported types and blank or non-string content without writing', async () => {
  const { service, revisions } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  for (const input of [{ type: 'Spec', content: 'valid' }, { type: 'plan', content: '\t\r\n ' }, { type: 'spec', content: 1 }]) {
    await assert.rejects(() => service.submitRevision(A(), input), { status: 400 })
  }
  assert.equal(revisions.size, 0)
})

test('revision reads do not disclose other projects or unknown IDs and reject malformed IDs', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const { id } = await service.submitRevision(A(), { type: 'plan', content: '# Plan' })
  assert.throws(() => service.getRevision({ projectId: 'another-project', revisionId: id }), { status: 404 })
  assert.throws(() => service.getRevision({ projectId, revisionId: '00000000-0000-4000-8000-000000000001' }), { status: 404 })
  assert.throws(() => service.getRevision({ projectId, revisionId: ` ${id}` }), { status: 400 })
})

test('concurrent revision submissions each retain their own plan and ID', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const [first, second] = await Promise.all(['# Plan 1', '# Plan 2'].map(content => service.submitRevision(A(), { type: 'plan', content })))
  assert.notEqual(first.id, second.id)
  assert.equal(service.getRevision({ projectId, revisionId: first.id }).content, '# Plan 1')
  assert.equal(service.getRevision({ projectId, revisionId: second.id }).content, '# Plan 2')
})

test('a failed revision write rejects and does not disturb prior revisions', async () => {
  const revisions = memoryTable()
  const put = revisions.put
  const { service, projectId } = setup({ revisions })
  await service.claim({ ...A(), taskId: 'M1.1' })
  const first = await service.submitRevision(A(), { type: 'plan', content: '# Plan 1' })
  revisions.put = async () => { throw Error('injected write failure') }
  await assert.rejects(() => service.submitRevision(A(), { type: 'plan', content: '# Plan 2' }), /injected write failure/)
  assert.equal(revisions.size, 1)
  assert.deepEqual(service.getRevision({ projectId, revisionId: first.id }), first)
  revisions.put = put
  const second = await service.submitRevision(A(), { type: 'plan', content: '# Plan 2' })
  assert.equal(service.getRevision({ projectId, revisionId: second.id }).content, '# Plan 2')
})

// ── M3.2: human decisions against exact revisions ─────────────────────────

/** Claim M1.1 and submit two successive revisions of one type (v1, v2). */
async function twoRevisions(options) {
  const ctx = setup(options)
  await ctx.service.claim({ ...A(), taskId: 'M1.1' })
  const v1 = await ctx.service.submitRevision(A(), { type: 'plan', content: '# Revision v1' })
  const v2 = await ctx.service.submitRevision(A(), { type: 'plan', content: '# Revision v2' })
  const decide = (revision, input) => ctx.service.decideRevision({ projectId: ctx.projectId, revisionId: revision.id, ...input })
  const decisionOf = revision => ctx.service.getDecision({ projectId: ctx.projectId, revisionId: revision.id })
  return { ...ctx, v1, v2, decide, decisionOf }
}

test('approving v1 records the decision on v1 only and never approves v2', async () => {
  const { v1, v2, decide, decisionOf, projectId } = await twoRevisions({ now: () => 42 })
  const undecided = decisionOf(v2)
  assert.deepEqual(undecided, { revisionId: v2.id, projectId, taskId: 'M1.1', version: 0, current: null, history: [] })

  const approved = await decide(v1, { decision: 'approve', expectedVersion: 0 })
  const entry = { version: 1, decision: 'approve', reason: null, actor: 'human', at: 42 }
  assert.deepEqual(approved, { revisionId: v1.id, projectId, taskId: 'M1.1', version: 1, current: entry, history: [entry] })
  assert.deepEqual(decisionOf(v1), approved)
  assert.deepEqual(decisionOf(v2), undecided)

  await decide(v2, { decision: 'request-changes', reason: 'Split step 2.', expectedVersion: 0 })
  assert.deepEqual(decisionOf(v1), approved)
  assert.equal(decisionOf(v2).current.decision, 'request-changes')
})

test('a change request without a nonblank string reason is rejected without writing', async () => {
  const { v1, decide, decisionOf, decisions } = await twoRevisions()
  for (const reason of [undefined, null, '', '  \n\t', 7, ['why'], 'x'.repeat(10_001)]) {
    await assert.rejects(() => decide(v1, { decision: 'request-changes', reason, expectedVersion: 0 }),
      { code: reason === 7 || Array.isArray(reason) || typeof reason === 'string' && reason.length > 10_000 ? 'invalid-decision' : 'decision-reason-required', status: 400 })
  }
  assert.equal(decisions.size, 0)
  assert.equal(decisionOf(v1).version, 0)
  const reason = '  Keep the\r\nexact text  '
  const view = await decide(v1, { decision: 'request-changes', reason, expectedVersion: 0 })
  assert.equal(view.current.reason, reason)
})

test('a decision from a stale view cannot modify the decision on the newer revision', async () => {
  const { v1, v2, decide, decisionOf } = await twoRevisions()
  // Fresh tab approves v2.
  const approved = await decide(v2, { decision: 'approve', expectedVersion: 0 })
  // A stale tab still shows v2 undecided: its change request is refused.
  await assert.rejects(() => decide(v2, { decision: 'request-changes', reason: 'stale', expectedVersion: 0 }),
    (error) => error.code === 'stale-decision' && error.status === 409 && error.details?.currentVersion === 1)
  assert.deepEqual(decisionOf(v2), approved)
  // A stale tab that only knew v1 can only address v1.
  await decide(v1, { decision: 'request-changes', reason: 'Old view', expectedVersion: 0 })
  assert.deepEqual(decisionOf(v2), approved)
  // A fresh view may supersede the decision; history keeps both.
  const changed = await decide(v2, { decision: 'request-changes', reason: 'Second look', expectedVersion: 1 })
  assert.equal(changed.version, 2)
  assert.deepEqual(changed.history.map(entry => entry.decision), ['approve', 'request-changes'])
})

test('concurrent decisions on the same version: exactly one wins', async () => {
  const { v2, decide, decisionOf } = await twoRevisions()
  const results = await Promise.allSettled([
    decide(v2, { decision: 'approve', expectedVersion: 0 }),
    decide(v2, { decision: 'request-changes', reason: 'No', expectedVersion: 0 }),
  ])
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'stale-decision')
  const winner = results.find(result => result.status === 'fulfilled').value
  assert.deepEqual(decisionOf(v2), winner)
  assert.equal(winner.version, 1)
})

test('decisions reject bad input, unknown or foreign revisions, and keep state on a failed write', async () => {
  const { v1, decide, decisionOf, decisions, service, projectId } = await twoRevisions()
  for (const input of [
    { decision: 'approved', expectedVersion: 0 },
    { decision: undefined, expectedVersion: 0 },
    { decision: 'approve' },
    { decision: 'approve', expectedVersion: -1 },
    { decision: 'approve', expectedVersion: 0.5 },
    { decision: 'approve', expectedVersion: '0' },
    { decision: 'approve', reason: 3, expectedVersion: 0 },
  ]) {
    await assert.rejects(() => decide(v1, input), { code: 'invalid-decision', status: 400 }, JSON.stringify(input))
  }
  const approve = { decision: 'approve', expectedVersion: 0 }
  await assert.rejects(() => service.decideRevision({ projectId, revisionId: 'nope', ...approve }), { code: 'invalid-revision-id' })
  await assert.rejects(() => service.decideRevision({ projectId, revisionId: '00000000-0000-4000-8000-000000000001', ...approve }), { code: 'unknown-revision' })
  await assert.rejects(() => service.decideRevision({ projectId: 'another-project', revisionId: v1.id, ...approve }), { code: 'unknown-revision' })
  assert.throws(() => service.getDecision({ projectId: 'another-project', revisionId: v1.id }), { code: 'unknown-revision' })
  assert.equal(decisions.size, 0)

  const first = await decide(v1, { decision: 'approve', reason: '  ', expectedVersion: 0 })
  assert.equal(first.current.reason, null)
  const put = decisions.put
  decisions.put = async () => { throw Error('injected write failure') }
  await assert.rejects(() => decide(v1, { decision: 'request-changes', reason: 'x', expectedVersion: 1 }), /injected write failure/)
  decisions.put = put
  assert.deepEqual(decisionOf(v1), first)
  // The returned view is a copy: tampering with it changes nothing stored.
  first.current.decision = 'tampered'
  assert.equal(decisionOf(v1).current.decision, 'approve')
})

test('decisions without decision storage are unavailable', async () => {
  const { service, projectId } = setup({ decisions: null })
  await service.claim({ ...A(), taskId: 'M1.1' })
  const { id } = await service.submitRevision(A(), { type: 'spec', content: '# S' })
  await assert.rejects(() => service.decideRevision({ projectId, revisionId: id, decision: 'approve', expectedVersion: 0 }), { code: 'unavailable', status: 503 })
})

// ── M3.3: listing revisions for the board ─────────────────────────────────

test('new revisions carry a per-task, per-type number and a submission time', async () => {
  let clock = 100
  const { service, projectId } = setup({ now: () => clock++ })
  await service.claim({ ...A(), taskId: 'M1.1' })
  const spec = await service.submitRevision(A(), { type: 'spec', content: '# Spec' })
  const plan1 = await service.submitRevision(A(), { type: 'plan', content: '# Plan 1' })
  const plan2 = await service.submitRevision(A(), { type: 'plan', content: '# Plan 2' })
  assert.deepEqual([spec.number, plan1.number, plan2.number], [1, 1, 2])
  assert.ok(Number.isSafeInteger(spec.at) && plan1.at > spec.at && plan2.at > plan1.at)
  assert.deepEqual(service.getRevision({ projectId, revisionId: plan2.id }), plan2)
})

test('concurrent submissions of one type get distinct numbers', async () => {
  const { service } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const rows = await Promise.all(['# A', '# B', '# C'].map(content => service.submitRevision(A(), { type: 'plan', content })))
  assert.deepEqual(rows.map(row => row.number).sort(), [1, 2, 3])
})

test('listRevisions summarizes each revision with its version and decision, spec before plan', async () => {
  const { service, projectId, v1, v2, decide } = await twoRevisions({ now: () => 7 })
  const spec = await service.submitRevision(A(), { type: 'spec', content: '# Spec 🧪' })
  await decide(v1, { decision: 'request-changes', reason: 'Split step 2.', expectedVersion: 0 })
  const { revisions } = service.listRevisions({ projectId })
  assert.deepEqual(revisions.map(row => [row.id, row.type, row.version]), [[spec.id, 'spec', 1], [v1.id, 'plan', 1], [v2.id, 'plan', 2]])
  const [specRow, planRow] = revisions
  assert.equal('content' in specRow, false)
  assert.equal(specRow.length, '# Spec 🧪'.length)
  assert.deepEqual(specRow.decision, { revisionId: spec.id, projectId, taskId: 'M1.1', version: 0, current: null, history: [] })
  assert.equal(planRow.decision.current.reason, 'Split step 2.')
  assert.equal(planRow.author, A().sessionId)
  assert.equal(revisions[2].decision.version, 0)
  // A returned summary is a copy.
  planRow.decision.history.length = 0
  assert.equal(service.listRevisions({ projectId }).revisions[1].decision.history.length, 1)
})

test('listRevisions filters by task, hides other projects, and orders legacy rows without a number first', async () => {
  const revisions = memoryTable()
  const { service, projectId } = setup({ revisions })
  await revisions.put('00000000-0000-4000-8000-0000000000bb', { id: '00000000-0000-4000-8000-0000000000bb', projectId, taskId: 'M1.1', type: 'plan', author: 'old', content: 'legacy' })
  await revisions.put('00000000-0000-4000-8000-0000000000cc', { id: '00000000-0000-4000-8000-0000000000cc', projectId: 'another-project', taskId: 'M1.1', type: 'plan', author: 'x', content: 'foreign', number: 1, at: 1 })
  await service.claim({ ...A(), taskId: 'M1.1' })
  const next = await service.submitRevision(A(), { type: 'plan', content: '# New' })
  assert.equal(next.number, 2, 'a legacy row counts as an earlier revision')
  const list = service.listRevisions({ projectId }).revisions
  assert.deepEqual(list.map(row => [row.id, row.version]), [['00000000-0000-4000-8000-0000000000bb', 1], [next.id, 2]])
  assert.deepEqual(service.listRevisions({ projectId, taskId: 'M1.2' }).revisions, [])
  assert.equal(service.listRevisions({ projectId, taskId: 'M1.1' }).revisions.length, 2)
  assert.throws(() => service.listRevisions({ projectId: 'missing-project' }), { code: 'unknown-project' })
})

test('listRevisions without decision storage lists decisions as null; without revision storage it is unavailable', async () => {
  const { service, projectId } = setup({ decisions: null })
  await service.claim({ ...A(), taskId: 'M1.1' })
  await service.submitRevision(A(), { type: 'spec', content: '# S' })
  assert.equal(service.listRevisions({ projectId }).revisions[0].decision, null)
  const bare = setup({ revisions: null })
  assert.throws(() => bare.service.listRevisions({ projectId }), { code: 'unavailable', status: 503 })
})

test('storing a revision and recording a decision republish the board view', async () => {
  const { service, projectId } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  const seen = []
  service.subscribe(projectId, view => seen.push(view))
  const { id } = await service.submitRevision(A(), { type: 'plan', content: '# P' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].project.projectId, projectId)
  await service.decideRevision({ projectId, revisionId: id, decision: 'approve', expectedVersion: 0 })
  assert.equal(seen.length, 2)
  await assert.rejects(() => service.decideRevision({ projectId, revisionId: id, decision: 'approve', expectedVersion: 0 }), { code: 'stale-decision' })
  assert.equal(seen.length, 2, 'a refused decision publishes nothing')
})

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

test('a task being merged is never released, sent feedback or reopened', async () => {
  const { service, projectId, notices } = setup()
  await service.claim({ ...A(), taskId: 'M1.1' })
  service.setIntegrating(projectId, { taskId: 'M1.1', step: 'check' })
  assert.equal(await service.releaseSession('sess-a', 'workspace/session-archived'), 0)
  assert.ok(notices.some(m => /M1\.1.*being merged/.test(m)), notices.join('\n'))
  const refused = error => error instanceof RoadmapError && error.code === 'integration-running' && error.status === 409
  await assert.rejects(async () => service.release({ projectId, taskId: 'M1.1' }), refused)
  await assert.rejects(async () => service.feedback({ projectId, taskId: 'M1.1', text: 'x' }), refused)
  await assert.rejects(async () => service.reopen({ projectId, taskId: 'M1.1' }), refused)
  assert.equal(task(await service.refresh(projectId, { force: true }), 'M1.1').status, 'in_progress')
  service.setIntegrating(projectId, null)
  assert.equal(await service.releaseSession('sess-a', 'error'), 1, 'released once the merge is over')
})
