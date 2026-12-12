import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../../src/core/config.mjs'
import * as gitModule from '../../src/core/git.mjs'
import { memoryPilotsTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { fail } from '../../src/features/pilot/errors.mjs'

async function fixture(t, options = {}) {
  const { createPilotStarter } = await import('../../src/features/pilot/starter.mjs')
  const root = await mkdtemp(join(tmpdir(), 'pilot-start-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const gitRun = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  gitRun('init', '-qb', 'main')
  gitRun('config', 'user.email', 'test@example.test')
  gitRun('config', 'user.name', 'Test')
  await writeFile(join(cwd, 'ROADMAP.md'), `# Roadmap: Test\n\n## M1: Pilot Demo\n\n### M1.1: First\n- Done when: first works\n\n### M1.2: Second\n- Done when: second works\n- Depends: M1.1\n`)
  gitRun('add', 'ROADMAP.md')
  gitRun('commit', '-qm', 'Initial roadmap')
  const calls = []
  const record = (name, fn = () => undefined) => (...args) => { calls.push([name, ...args]); return fn(...args) }
  const live = new Map()
  const sessions = {
    available: () => options.available !== false,
    create: record('create', root => { live.set('session', root); return 'session' }),
    setCwd: record('setCwd', (id, path) => live.set(id, path)),
    deliver: record('deliver', options.deliver ?? (() => ({ ok: true }))),
  }
  let goal = null
  const goals = {
    available: () => true,
    create: record('goalCreate', options.goalCreate ?? (() => goal = { id: 'goal', phase: 'active', activation: 'armed' })),
    get: record('goalGet', () => { if (options.getError) throw options.getError; return goal }),
    pause: record('pause', () => { goal.phase = 'paused'; goal.activation = 'disarmed' }),
    resume: record('resume', () => { goal.phase = 'active'; goal.activation = 'armed' }),
  }
  const table = memoryTable()
  const pilots = memoryPilotsTable()
  const service = createRoadmapService({ table, pilots, config: resolveConfig({}), git: gitModule, pilotPorts: { sessions, goals } })
  const { view } = await service.status({ sessionId: 'observer', cwd })
  const { projectId } = view.project
  const startService = { ...service }
  for (const name of ['readView', 'pilotList', 'pilotCreateRow', 'pilotAttachGoal']) startService[name] = record(name, service[name])
  const git = { ...gitModule, addWorktree: record('addWorktree', gitModule.addWorktree) }
  const starter = createPilotStarter({ service: startService, git, sessions, goals, rosterText: async () => 'Project roster', installProjectSkills: options.installProjectSkills })
  return { cwd, calls, live, service, startService, starter, projectId, gitRun, table, pilots, options, goal: () => goal,
    start: () => starter.start({ projectId, milestoneId: 'M1' }), names: () => calls.map(([name]) => name) }
}

test('starter provisions and records one worktree, session, goal and kickoff in order', async t => {
  const f = await fixture(t)
  const result = await f.start()
  assert.deepEqual(f.names(), ['readView', 'pilotList', 'addWorktree', 'create', 'setCwd', 'pilotCreateRow', 'goalCreate', 'pilotAttachGoal', 'deliver'])
  assert.equal(result.branch, 'pilot/m1-pilot-demo')
  assert.deepEqual(Object.keys(result).sort(), ['branch', 'pilotId', 'sessionId', 'worktree'])
  assert.equal(f.live.get(result.sessionId), result.worktree)
  await access(join(result.worktree, 'ROADMAP.md'))
  const row = await f.service.pilotGetById(result.pilotId)
  assert.equal(row.goalId, 'goal')
  assert.deepEqual(row.taskIds, ['M1.1', 'M1.2'])
  assert.equal(f.calls[6][2].maxGoalRounds, 200)
  assert.match(f.calls.at(-1)[2], /Done when: first works[\s\S]*Project roster/)
})

test('unavailable and claimed starts refuse before creating a worktree', async t => {
  const unavailable = await fixture(t, { available: false })
  await assert.rejects(unavailable.start(), { code: 'pilot-goal-unavailable' })
  assert.deepEqual(unavailable.calls, [])
  const f = await fixture(t)
  await f.service.claim({ cwd: f.cwd, sessionId: 'claimant', taskId: 'M1.1' })
  await assert.rejects(f.start(), { code: 'pilot-not-startable' })
  assert.deepEqual(f.names(), ['readView', 'pilotList'])
  assert.doesNotMatch(f.gitRun('worktree', 'list', '--porcelain'), /pilot\/m1-/)
})

test('a second active pilot is refused before provisioning', async t => {
  const f = await fixture(t)
  await f.start()
  f.calls.length = 0
  await assert.rejects(f.start(), { code: 'milestone-piloted' })
  assert.deepEqual(f.names(), ['readView', 'pilotList'])
})

test('goal failure keeps and names the worktree and session, with its original status', async t => {
  const f = await fixture(t, { goalCreate() { throw fail('pilot-goal-unavailable', 'Goal service lost') } })
  await assert.rejects(f.start(), error => {
    assert.equal(error.code, 'pilot-goal-unavailable')
    assert.equal(error.status, 503)
    assert.equal(error.message, `Goal service lost (worktree kept at ${f.live.get('session')}; session session kept)`)
    return true
  })
  await access(join(f.live.get('session'), 'ROADMAP.md'))
  assert.equal((await f.service.pilotGet({ projectId: f.projectId, milestoneId: 'M1' })).goalId, null)
})

test('question and plan gates pause, then resume before delivering the decision', async t => {
  const f = await fixture(t)
  const { pilotId, sessionId, worktree: cwd } = await f.start()
  f.calls.length = 0
  await f.service.pilotAsk({ sessionId, cwd, question: 'What is required?' })
  await f.service.pilotAnswer({ pilotId, text: 'Ship safely.' })
  await f.service.pilotSubmitSpec({ sessionId, cwd, spec: 'Spec' })
  await f.service.pilotSubmitPlan({ sessionId, cwd, plan: 'Plan' })
  await f.service.pilotDecide({ pilotId, gate: 'plan', revision: 1, decision: 'approve' })
  assert.deepEqual(f.names(), ['pause', 'resume', 'deliver', 'pause', 'resume', 'deliver'])
  for (const [, ...args] of f.calls.filter(([name]) => name !== 'deliver')) assert.deepEqual(args, [sessionId, 'goal'])
  assert.match(f.calls[2][2], /Ship safely/)
  assert.match(f.calls[5][2], /plan \(approve\)/)
})

test('restart pauses a human-wait goal but never rearms an agent goal', async t => {
  const f = await fixture(t)
  const { pilotId, sessionId, worktree: cwd } = await f.start()
  f.goal().activation = 'disarmed'
  f.calls.length = 0
  assert.deepEqual(await f.starter.reconcile(), [{ pilotId, action: 'needs-resume' }])
  assert.deepEqual(f.names(), ['goalGet'])
  await f.service.pilotAsk({ sessionId, cwd, question: 'What should happen?' })
  f.goal().phase = 'active'
  f.calls.length = 0
  assert.deepEqual(await f.starter.reconcile(), [{ pilotId, action: 'paused' }])
  assert.deepEqual(f.names(), ['goalGet', 'pause'])
  assert.equal(f.goal().phase, 'paused')
  f.options.getError = new Error('Lost goal service')
  assert.deepEqual(await f.starter.reconcile(), [{ pilotId, action: 'error', error: 'Lost goal service' }])
})

test('a skills install or kickoff failure is a typed error that keeps what was created', async t => {
  const skills = await fixture(t, {
    installProjectSkills() { throw new Error('Could not install') },
  })
  await skills.table.put(skills.projectId, { ...skills.table.get(skills.projectId), pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 50 } })
  // The worktree was created before the hook ran and is deliberately kept.
  const startOnce = skills.start()
  await assert.rejects(startOnce, error => {
    assert.equal(error.code, 'pilot-start-failed')
    assert.match(error.message, /Could not install \(worktree kept at /)
    return true
  })
  assert.match(skills.gitRun('worktree', 'list', '--porcelain'), /pilot\/m1-/)

  const delivery = await fixture(t, { deliver() { return { ok: false, code: 'delivery-refused' } } })
  await delivery.table.put(delivery.projectId, { ...delivery.table.get(delivery.projectId), pilotConfig: { superpowers: true, maxGoalRounds: 50 } })
  await assert.rejects(delivery.start(), error => {
    assert.equal(error.code, 'pilot-start-failed')
    assert.match(error.message, /delivery-refused/)
    assert.match(error.message, /; session session kept\)$/)
    return true
  })
  // Everything provisioned before the delivery stays: worktree, row and goal.
  assert.equal(delivery.calls[6][2].maxGoalRounds, 50)
  await access(delivery.live.get('session'))
  const row = await delivery.service.pilotGet({ projectId: delivery.projectId, milestoneId: 'M1' })
  assert.equal(row.goalId, 'goal')
})

test('a queued project skills install commits on the branch before the session starts', async t => {
  const installs = []
  let f
  f = await fixture(t, { installProjectSkills: async info => { installs.push({ ...info, sessions: f.live.size }) } })
  await f.table.put(f.projectId, { ...f.table.get(f.projectId), pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 50 } })

  const result = await f.start()
  assert.equal(installs.length, 1)
  assert.equal(installs[0].projectId, f.projectId)
  assert.equal(installs[0].worktree, result.worktree)
  // No session exists yet: the skills commit belongs to the branch, before the pilot runs.
  assert.equal(installs[0].sessions, 0)
  const row = await f.service.pilotGetById(result.pilotId)
  assert.equal(row.superpowers, true)
})

test('an undeliverable gate message is recorded on the pilot timeline, not dropped', async t => {
  let kickoff = true
  const f = await fixture(t, { deliver() { if (kickoff) { kickoff = false; return { ok: true } } return { ok: false, code: 'delivery-refused' } } })
  const { pilotId, sessionId, worktree: cwd } = await f.start()
  await f.service.pilotAsk({ sessionId, cwd, question: 'What is required?' })
  const answered = await f.service.pilotAnswer({ pilotId, text: 'Ship safely.' })
  assert.equal(answered.phase, 'spec')
  const stored = await f.service.pilotGetById(pilotId)
  const last = stored.history.at(-1)
  assert.equal(last.actor, 'system')
  assert.match(last.text, /^Undelivered: delivery refused \(delivery-refused\)$/)
})

test('a pilot left merging by a crash is recovered into implementation, not left stuck', async t => {
  const f = await fixture(t)
  const { pilotId, sessionId, worktree: cwd } = await f.start()
  await f.service.pilotAsk({ sessionId, cwd, question: 'Scope?' })
  await f.service.pilotAnswer({ pilotId, text: 'M1 only' })
  await f.service.pilotSubmitSpec({ sessionId, cwd, spec: 'Spec' })
  await f.service.pilotSubmitPlan({ sessionId, cwd, plan: 'Plan' })
  await f.service.pilotDecide({ pilotId, gate: 'plan', revision: 1, decision: 'approve' })
  await f.service.pilotTaskDone({ sessionId, cwd, taskId: 'M1.1', note: 'one' })
  await f.service.pilotTaskDone({ sessionId, cwd, taskId: 'M1.2', note: 'two' })
  await f.service.pilotFinishImplementation({ sessionId, cwd, summary: 'done' })
  const head = execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  await f.service.pilotRecordReview({ sessionId, cwd, commit: head, verdict: 'clean', summary: 'clean' })
  // Simulate the crash: the row sits in `merging` with no outcome recorded.
  const stored = await f.service.pilotGetById(pilotId)
  await f.pilots.put({ ...stored, phase: 'merging' })

  f.calls.length = 0
  const results = await f.starter.reconcile()
  assert.deepEqual(results, [{ pilotId, action: 'recovered-merge' }])
  const after = await f.service.pilotGetById(pilotId)
  assert.equal(after.phase, 'implementing')
  assert.equal(after.lastMerge.outcome, 'blocked')
  assert.match(after.lastMerge.text, /restarted during the merge/)
  // DSH disarms goals on restart. Recovery records the outcome but must not
  // resume or message the session, so the board shows Resume instead.
  assert.equal(f.names().filter(name => name === 'resume' || name === 'deliver').length, 0)
})

test('in origin mode a restart keeps a journaled PR/MR merge in merging for Retry; an unjournaled one recovers', async t => {
  const f = await fixture(t)
  const { pilotId, sessionId, worktree: cwd } = await f.start()
  await f.service.pilotAsk({ sessionId, cwd, question: 'Scope?' })
  await f.service.pilotAnswer({ pilotId, text: 'M1 only' })
  await f.service.pilotSubmitSpec({ sessionId, cwd, spec: 'Spec' })
  await f.service.pilotSubmitPlan({ sessionId, cwd, plan: 'Plan' })
  await f.service.pilotDecide({ pilotId, gate: 'plan', revision: 1, decision: 'approve' })
  await f.service.pilotTaskDone({ sessionId, cwd, taskId: 'M1.1', note: 'one' })
  await f.service.pilotTaskDone({ sessionId, cwd, taskId: 'M1.2', note: 'two' })
  await f.service.pilotFinishImplementation({ sessionId, cwd, summary: 'done' })
  const stored = await f.service.pilotGetById(pilotId)
  await f.pilots.put({ ...stored, phase: 'merging' })
  // The forge-sync facade methods the starter reads (origin mode, the pilot's PR/MR row).
  let request = { lastAction: { kind: 'merge', outcome: 'failed', step: 'finalize' }, mergeReceipt: { headSha: 'a'.repeat(40) } }
  f.startService.forgeSyncModeOf = () => 'origin'
  f.startService.forgeRowOf = async () => request

  assert.deepEqual(await f.starter.reconcile(), [{ pilotId, action: 'kept-forge-merge' }])
  assert.equal((await f.service.pilotGetById(pilotId)).phase, 'merging')

  // No retryable journal (the crash came before the first journal write): recover as before.
  request = { lastAction: { kind: 'open', outcome: 'ok', step: null } }
  assert.deepEqual(await f.starter.reconcile(), [{ pilotId, action: 'recovered-merge' }])
  assert.equal((await f.service.pilotGetById(pilotId)).phase, 'implementing')
})
