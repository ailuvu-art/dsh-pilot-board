import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable, memoryPilotsTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { pilotConfirmationToken } from '../../src/features/pilot/model.mjs'

async function fixture(t, scenario) {
  const cwd = await mkdtemp(join(tmpdir(), 'pilot-merge-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const run = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  const git = (...args) => run(cwd, ...args)
  git('init', '-qb', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  await writeFile(join(cwd, 'ROADMAP.md'), '# Roadmap: Demo\n\n## M1: Ship\n\n### M1.1: One\n- Done when: One works\n\n### M1.2: Two\n- Done when: Two works\n- Depends: M1.1\n')
  await writeFile(join(cwd, 'one'), 'base\n')
  git('add', '.')
  git('commit', '-qm', 'Base')
  // Use Git's administrative directory for the fixture worktree so main stays clean.
  const worktree = join(cwd, '.git', 'pilot-tree')
  const branch = 'pilot/m1-ship'
  git('worktree', 'add', '-qb', branch, worktree)
  await writeFile(join(worktree, 'one'), 'pilot\n')
  run(worktree, 'commit', '-qam', 'One')
  await writeFile(join(worktree, 'two'), 'pilot\n')
  run(worktree, 'add', 'two')
  run(worktree, 'commit', '-qm', 'Two')
  await writeFile(join(cwd, scenario === 'conflict' ? 'one' : 'advance'), 'main\n')
  git('add', '.')
  git('commit', '-qm', 'Advance')
  const base = git('rev-parse', 'HEAD')
  const config = resolveConfig({})
  const pilots = memoryPilotsTable()
  const calls = []
  const service = createRoadmapService({ table: memoryTable(), pilots, config, pilotPorts: {
    goals: Object.fromEntries(['pause', 'resume', 'complete'].map(name => [name, (...args) => calls.push([name, ...args])])),
    sessions: { deliver: (...args) => calls.push(['deliver', ...args]) },
  } })
  const { view } = await service.status({ sessionId: 'observer', cwd })
  const { projectId } = view.project
  const row = await service.pilotCreateRow({ projectId, milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1', 'M1.2'], sessionId: 'session', goalId: 'goal', branch, worktree })
  const pilot = { ...row, phase: 'awaiting_review', qaRuns: [{ commit: run(worktree, 'rev-parse', 'HEAD'), verdict: 'approve', summary: 'Pass', subagentSessionId: null, reportIds: [], at: row.updatedAt }] }
  await pilots.put(pilot)
  const verifyCommand = scenario === 'check-failed' ? 'exit 12' : 'test -f advance && test -f two'
  await service.setProjectSettings(projectId, { verifyCommand })
  const project = service.pilotProject(projectId)
  const { createPilotMerger } = await import('../../src/features/pilot/merge.mjs')
  const merger = createPilotMerger({ service, config })
  return { cwd, service, pilots, pilot, projectId, project, merger, confirmation: pilotConfirmationToken(project, pilot), git, calls, base, worktree, branch }
}

test('review approval without the exact confirmation token is refused and changes nothing', async t => {
  const f = await fixture(t, 'merged')
  for (const confirmation of [undefined, '', 'stale']) {
    await assert.rejects(f.service.pilotDecide({ pilotId: f.pilot.id, gate: 'review', decision: 'approve', confirmation }), { code: 'integration-confirmation-required' })
  }
  const pilot = await f.service.pilotGetById(f.pilot.id)
  assert.equal(pilot.phase, 'awaiting_review')
  assert.equal(f.git('rev-parse', 'HEAD'), f.base)
})

test('a failed task completion keeps the branch and worktree, then a retry finishes', async t => {
  const f = await fixture(t, 'merged')
  const realComplete = f.service.completeTasks.bind(f.service)
  let failures = 1
  f.service.completeTasks = async input => {
    if (failures-- > 0) throw new Error('ledger write failed')
    return realComplete(input)
  }
  await f.merger.begin({ pilotId: f.pilot.id, confirmation: f.confirmation })
  await f.merger.settledAll()
  const merged = await f.service.pilotGetById(f.pilot.id)
  const mergeCommit = f.git('rev-parse', 'HEAD')
  // Merged in Git, but not accounted for: still implementing, goal still open.
  assert.equal(f.git('rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3)
  assert.equal(merged.phase, 'implementing')
  assert.equal(merged.lastMerge?.outcome, 'blocked')
  assert.equal(merged.lastMerge?.commit, mergeCommit)
  assert.match(merged.lastMerge?.text, /marking the milestone tasks done failed: ledger write failed/)
  assert.equal(f.calls.some(([name]) => name === 'complete'), false)
  assert.notEqual(f.git('branch', '--list', f.branch), '')
  assert.equal(await readFile(join(f.worktree, 'two'), 'utf8'), 'pilot\n')
  assert.deepEqual((await f.service.readView(f.projectId)).milestones[0].progress, { done: 0, total: 2 })

  // The agent re-runs review and QA, then the human approves again: the retry
  // finds the merge already in the base, completes the tasks and cleans up.
  // The recorded blocked merge is the provenance the retry relies on.
  const reapprove = { ...merged, phase: 'awaiting_review', resumePhase: null, blockerReason: null }
  await f.pilots.put(reapprove)
  f.calls.length = 0
  await f.merger.begin({ pilotId: f.pilot.id, confirmation: pilotConfirmationToken(f.project, reapprove) })
  await f.merger.settledAll()
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'done')
  assert.deepEqual((await f.service.readView(f.projectId)).milestones[0].progress, { done: 2, total: 2 })
  assert.equal(f.git('branch', '--list', f.branch), '')
  await assert.rejects(readFile(join(f.worktree, 'two')), { code: 'ENOENT' })
  assert.deepEqual(f.calls.at(-1), ['complete', 'session', 'goal'])
})

for (const scenario of ['merged', 'conflict', 'check-failed']) {
  test(`pilot merger records ${scenario} against a real Git repository`, async t => {
    const f = await fixture(t, scenario)
    await assert.rejects(f.merger.begin({ pilotId: f.pilot.id, confirmation: 'stale' }), { code: 'integration-confirmation-required' })
    assert.deepEqual(await f.merger.begin({ pilotId: f.pilot.id, confirmation: f.confirmation }), { started: true })
    await f.merger.settledAll()
    const pilot = await f.service.pilotGetById(f.pilot.id)
    assert.equal(pilot.lastMerge?.outcome, scenario)
    const head = f.git('rev-parse', 'HEAD')
    if (scenario === 'merged') {
      assert.equal(pilot.phase, 'done')
      assert.equal(f.git('rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3)
      assert.equal(f.git('rev-parse', 'HEAD^1'), f.base)
      assert.equal(f.git('branch', '--list', f.pilot.branch), '')
      await assert.rejects(readFile(join(f.pilot.worktree, 'two')), { code: 'ENOENT' })
      assert.deepEqual((await f.service.readView(f.projectId)).milestones[0].progress, { done: 2, total: 2 })
      assert.deepEqual(f.calls.at(-1), ['complete', 'session', 'goal'])
    } else {
      assert.equal(head, f.base)
      assert.equal(pilot.phase, 'implementing')
      assert.equal(await readFile(join(f.pilot.worktree, 'two'), 'utf8'), 'pilot\n')
      assert.deepEqual(f.calls.at(-2), ['resume', 'session', 'goal'])
      assert.match(f.calls.at(-1)[2], scenario === 'conflict' ? /conflict: one/ : /exit code 12/)
    }
  })
}

test('a branch force-reset to an older base commit cannot pass as the reviewed work', async t => {
  const f = await fixture(t, 'merged')
  // Simulate a reset of the pilot branch to a commit that the base already
  // contains but that nobody reviewed, after the consent was given.
  const older = f.git('rev-parse', 'HEAD~1')
  // The branch is checked out in the pilot worktree, so reset it there.
  execFileSync('git', ['-C', f.worktree, 'reset', '--hard', older], { stdio: 'pipe' })
  const started = await f.merger.begin({ pilotId: f.pilot.id, confirmation: f.confirmation })
  assert.deepEqual(started, { started: true })
  await f.merger.settledAll()
  const pilot = await f.service.pilotGetById(f.pilot.id)
  assert.equal(pilot.phase, 'implementing')
  assert.equal(pilot.lastMerge?.outcome, 'blocked')
  assert.match(pilot.lastMerge?.text, /missing or no longer points at the reviewed commit/)
  // Nothing was completed and the branch the human did not approve is intact.
  assert.deepEqual((await f.service.readView(f.projectId)).milestones[0].progress, { done: 0, total: 2 })
  assert.notEqual(f.git('branch', '--list', f.branch), '')
})
