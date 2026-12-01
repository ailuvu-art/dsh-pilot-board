import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RoadmapError } from '../../src/core/errors.mjs'
import { createStarter, kickoffMessage } from '../../src/features/start/service.mjs'

const TASK = { id: 'M1.1', title: 'Start a task', description: 'Two controls.', doneWhen: 'both work', status: 'todo', depends: [], claim: null }
const RECORD = { commonDir: '/repos/demo/.git', repoName: 'demo', baseBranch: 'main' }
const WORKTREE = '/repos/demo-worktrees/m1-1'

/**
 * Records every port call in order; `fail` names a step that throws a plain
 * Error, `claimError` makes claim throw that error instead.
 */
function harness({
  fail = null, claimError = null, claimable = true, archived = false, busy = false,
  deliverOk = true, deliverThrows = false, project = { projectId: 'p' }, feedback = [], rosterText = null, ...rest
} = {}) {
  // `cwd: undefined` must reach cwdOf as undefined, so no default parameter.
  const cwd = Object.hasOwn(rest, 'cwd') ? rest.cwd : '/repos/demo'
  const calls = []
  const delivered = []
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
    claim: async (op) => {
      const result = step(`claim:${op.sessionId}:${op.cwd}`, { view: {}, task: { ...TASK, status: 'in_progress' }, feedback })
      if (claimError) throw claimError
      return result
    },
  }
  const git = {
    resolveProject: async (dir) => step(`resolve:${dir}`, project),
    worktreeTarget: (input) => ({ root: '/repos/demo', branch: 'task/m1-1-start-a-task', path: WORKTREE, input }),
    addWorktree: async (target) => step(`worktree:${target.branch}`, { branch: target.branch, path: target.path }),
  }
  const sessions = {
    available: () => true,
    create: async (dir) => step(`create:${dir}`, 'S-new'),
    setCwd: async (id, dir) => step(`cd:${id}:${dir}`),
    isArchived: () => archived,
    isBusy: () => busy,
    cwdOf: async () => cwd,
    deliver: async (id, text) => {
      calls.push(`deliver:${id}`)
      delivered.push(text)
      if (deliverThrows) throw new Error('transport down')
      return deliverOk ? { ok: true } : { ok: false, code: 'session/not-found' }
    },
  }
  return { calls, delivered, starter: createStarter({ service, git, sessions, rosterText }) }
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

test('kickoff lists earlier review feedback, clamped to 400 characters, before the AGENTS.md line', () => {
  const long = 'y'.repeat(450)
  assert.equal(kickoffMessage(TASK, ['Fix the retry.\nAlso the log line.', long]), [
    'Work on roadmap task M1.1: Start a task (claimed for this session).',
    'Description: Two controls.',
    'Done when: both work',
    'Earlier review feedback on this task (2) — address all of it:',
    '  1. Fix the retry.',
    '     Also the log line.',
    `  2. ${'y'.repeat(399)}…`,
    'Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.',
  ].join('\n'))
  assert.equal(kickoffMessage(TASK, []), kickoffMessage(TASK))
})

test('both modes pass the claim feedback into the delivered kickoff', async () => {
  for (const start of [{ mode: 'new' }, { mode: 'current', sessionId: 'S1' }]) {
    const { delivered, starter } = harness({ feedback: ['fix X'] })
    await starter.start({ projectId: 'p', taskId: 'M1.1', ...start })
    assert.equal(delivered.length, 1)
    assert.match(delivered[0], /Earlier review feedback on this task \(1\)/)
    assert.match(delivered[0], /  1\. fix X/)
  }
})

test('the kickoff carries the agent roster before the AGENTS.md rule', () => {
  const text = kickoffMessage(TASK, [], 'Project agents — delegate with roadmap_delegate; …\n- reviewer — Reviews diffs. (omni/codex)')
  const lines = text.split('\n')
  assert.ok(lines.indexOf('- reviewer — Reviews diffs. (omni/codex)') < lines.findIndex(line => line.startsWith('Follow AGENTS.md')))
  assert.equal(kickoffMessage(TASK, []).includes('Project agents'), false, 'no roster without a roster source')
})

test('both modes read the roster of the project and deliver it in the kickoff', async () => {
  const seen = []
  const { delivered, starter } = harness({ rosterText: async (projectId) => { seen.push(projectId); return 'Project agents:\n- reviewer — Reviews diffs. (omni/codex)' } })
  await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(seen, ['p', 'p'])
  for (const text of delivered) assert.match(text, /- reviewer — Reviews diffs\. \(omni\/codex\)/)
})

test('a roster read failure is said in the kickoff, not thrown', async () => {
  const { delivered, starter } = harness({ rosterText: async () => { const error = new Error('no catalog'); error.code = 'models-unavailable'; throw error } })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  assert.deepEqual(result.kickoff, { ok: true })
  assert.match(delivered[0], /Project agents could not be read \(models-unavailable\)/)
})

test('new: check → worktree → session in main repo → cd → claim → kickoff', async () => {
  const { calls, starter } = harness()
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  assert.deepEqual(calls, [
    'check:-', 'worktree:task/m1-1-start-a-task', 'create:/repos/demo', `cd:S-new:${WORKTREE}`,
    `claim:S-new:${WORKTREE}`, 'deliver:S-new',
  ])
  assert.deepEqual(result, { sessionId: 'S-new', worktree: WORKTREE, branch: 'task/m1-1-start-a-task', kickoff: { ok: true } })
})

test('current: resolve project → check with session → claim at its cwd → kickoff; no worktree', async () => {
  const { calls, starter } = harness()
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(calls, ['resolve:/repos/demo', 'check:S1', 'claim:S1:/repos/demo', 'deliver:S1'])
  assert.deepEqual(result, { sessionId: 'S1', kickoff: { ok: true } })
})

test('current: a session in a different project is rejected before check or claim', async () => {
  for (const project of [{ projectId: 'other' }, null]) {
    const { calls, starter } = harness({ project })
    await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' }), (error) => {
      assert.equal(error.code, 'not-a-project')
      assert.equal(error.status, 400)
      assert.equal(error.message, 'Session S1 works in a different project than p.')
      return true
    })
    assert.deepEqual(calls, ['resolve:/repos/demo'])
  }
})

test('current: unknown-session when the session has no working directory', async () => {
  const { calls, starter } = harness({ cwd: undefined })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' }), { code: 'unknown-session', status: 404 })
  assert.deepEqual(calls, [])
})

test('current: not claimable → no claim, no kickoff', async () => {
  const { calls, starter } = harness({ claimable: false })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' }), { code: 'already-claimed' })
  assert.deepEqual(calls, ['resolve:/repos/demo', 'check:S1'])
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

const NEW_STEPS = ['check:-', 'worktree:task/m1-1-start-a-task', 'create:/repos/demo', `cd:S-new:${WORKTREE}`, `claim:S-new:${WORKTREE}`]
for (const failing of NEW_STEPS.slice(2)) {
  test(`failure after the worktree (${failing.split(':')[0]}): start-failed/500, worktree kept, later steps skipped`, async () => {
    const { calls, starter } = harness({ fail: failing })
    const sessionMade = !failing.startsWith('create')
    await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), (error) => {
      assert.ok(error instanceof RoadmapError)
      assert.equal(error.code, 'start-failed')
      assert.equal(error.status, 500)
      assert.ok(error.message.includes(`worktree kept at ${WORKTREE}`), error.message)
      assert.equal(error.message.includes('session S-new kept'), sessionMade, error.message)
      return true
    })
    assert.deepEqual(calls, NEW_STEPS.slice(0, NEW_STEPS.indexOf(failing) + 1))
  })
}

test('claim race after the worktree keeps the RoadmapError code and status and names path and session', async () => {
  const { calls, starter } = harness({ claimError: new RoadmapError('already-claimed', 'task M1.1 is already claimed by session S9', 409) })
  await assert.rejects(starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' }), (error) => {
    assert.equal(error.code, 'already-claimed')
    assert.equal(error.status, 409)
    assert.ok(error.message.includes(WORKTREE), error.message)
    assert.ok(error.message.includes('session S-new kept'), error.message)
    return true
  })
  assert.ok(!calls.some((call) => call.startsWith('deliver')))
})

test('kickoff failure keeps the claim and reports it', async () => {
  const { calls, starter } = harness({ deliverOk: false })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(result.kickoff, { ok: false, code: 'session/not-found' })
  assert.ok(calls.includes('claim:S1:/repos/demo'))
})

test('new: kickoff failure still returns the session, worktree and branch', async () => {
  const { calls, starter } = harness({ deliverOk: false })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  assert.deepEqual(result, { sessionId: 'S-new', worktree: WORKTREE, branch: 'task/m1-1-start-a-task', kickoff: { ok: false, code: 'session/not-found' } })
  assert.ok(calls.includes(`claim:S-new:${WORKTREE}`))
})

test('deliver throwing is reported as kickoff.ok false, not thrown', async () => {
  const { starter } = harness({ deliverThrows: true })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.equal(result.kickoff.ok, false)
  assert.equal(typeof result.kickoff.code, 'string')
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
