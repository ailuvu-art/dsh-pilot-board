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
