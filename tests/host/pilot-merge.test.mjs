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
  return { cwd, service, pilot, projectId, merger, confirmation: pilotConfirmationToken(project, pilot), git, calls, base }
}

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
