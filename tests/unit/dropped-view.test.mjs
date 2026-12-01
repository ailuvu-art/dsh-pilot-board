/**
 * Dropped milestones in the board view and the claim refusal (M10.1).
 * Git is a minimal fake serving ROADMAP.md from memory.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../../src/core/config.mjs'
import { dropView } from '../../src/core/dropped.mjs'
import { memoryTable, newProjectRecord } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'

test('dropView marks only todo tasks dropped and keeps the reason', () => {
  const tasks = [{ id: 'M2.1', status: 'todo' }, { id: 'M2.2', status: 'in_progress' }, { id: 'M2.3', status: 'done' }]
  const out = dropView({ date: '2026-12-01', reason: 'scope', line: 4 }, tasks)
  assert.deepEqual(out.dropped, { date: '2026-12-01', reason: 'scope' })
  assert.deepEqual(out.tasks.map(t => t.status), ['dropped', 'in_progress', 'done'])
})

test('dropView leaves a milestone without a marker untouched', () => {
  const tasks = [{ id: 'M1.1', status: 'todo' }]
  const out = dropView(null, tasks)
  assert.equal(out.dropped, null)
  assert.equal(out.tasks, tasks)
})

const ROADMAP = `# Roadmap: Demo

## M1: Kept
### M1.1: one

## M2: Gone
<!-- roadmap-dropped: 2026-12-01 | scope -->
### M2.1: two
`
const REPO = { projectId: 'a1b2c3d4e5f60718', commonDir: '/repos/demo/.git', repoName: 'demo' }
const cwd = '/worktrees/demo-a'

function setup() {
  const git = {
    resolveProject: async (dir) => (dir === cwd ? { ...REPO, toplevel: cwd } : null),
    readBaseFile: async () => ({ commit: 'c0ffee0000000000000000000000000000000001', text: ROADMAP }),
    baseHead: async () => 'c0ffee0000000000000000000000000000000001',
    currentBranch: async () => 'feat/a',
  }
  const config = resolveConfig({})
  const table = memoryTable()
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: config.baseBranch, roadmapPath: config.roadmapPath }, 1))
  const service = createRoadmapService({
    table, config, git, now: () => 1_700_000_000_000, revisions: memoryTable(), decisions: memoryTable(),
    logger: { info() {}, warn() {} },
  })
  return service
}

test('a dropped milestone shows its reason, its todo tasks are dropped and cannot be claimed', async () => {
  const service = setup()
  const status = await service.status({ sessionId: 's1', cwd })
  const view = status.view
  assert.equal(view.milestones[0].dropped, null)
  assert.equal(view.milestones[1].dropped.reason, 'scope')
  assert.equal(view.milestones[1].tasks[0].status, 'dropped')
  assert.ok(!status.claimable.includes('M2.1'))
  assert.deepEqual(status.claimable, ['M1.1'])
  await assert.rejects(service.claim({ sessionId: 's1', cwd, taskId: 'M2.1' }), { code: 'milestone-dropped' })
})
