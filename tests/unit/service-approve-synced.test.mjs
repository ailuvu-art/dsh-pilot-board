import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'
import { memoryTable, newProjectRecord } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = `# Roadmap: Guard

## M1: One

### M1.1: Synced review
- Depends: —
`

const PROJECT = { projectId: 'p1', commonDir: '/repos/demo/.git', repoName: 'demo', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }

/** A project record whose only task is in review on a branch claimed by another machine. */
function syncedReviewTable() {
  const table = memoryTable()
  const record = {
    ...newProjectRecord(PROJECT, 1),
    events: [
      { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'synced:M1.1', synced: true, branch: 'task/m1-1', at: 1000 },
      { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'synced:M1.1', text: 'Ready', at: 1100 },
    ],
    updatedAt: 1100,
  }
  table.put(PROJECT.projectId, record)
  return table
}

/** Fake git; `branchHead` stays undefined when `head` is omitted, like older fakes. */
function fakeGit(head) {
  return {
    resolveProject: async () => ({ ...PROJECT, toplevel: '/worktrees/demo' }),
    readBaseFile: async () => ({ commit: 'c0ffee0000000000000000000000000000000001', text: ROADMAP }),
    baseHead: async () => 'c0ffee0000000000000000000000000000000001',
    currentBranch: async () => 'main',
    ...(head === undefined ? {} : { branchHead: async () => head }),
  }
}

function serviceFor(git) {
  return createRoadmapService({ table: syncedReviewTable(), config: resolveConfig({}), git, now: () => 1_700_000_000_000 })
}

test('approving a synced branch without merging is allowed when the git module cannot verify the ref', async () => {
  const service = serviceFor(fakeGit())
  const view = await service.approve({ projectId: PROJECT.projectId, taskId: 'M1.1' })
  assert.equal(view.milestones[0].tasks[0].status, 'done')
})

test('approving a synced branch without merging is refused 409 not-integrable when the local ref is absent', async () => {
  const service = serviceFor(fakeGit(null))
  await assert.rejects(
    () => service.approve({ projectId: PROJECT.projectId, taskId: 'M1.1' }),
    (error) => error instanceof RoadmapError && error.code === 'not-integrable' && error.status === 409 && /task\/m1-1/.test(error.message),
  )
  const view = await service.readView(PROJECT.projectId)
  assert.equal(view.milestones[0].tasks[0].status, 'review', 'the refused approval persisted nothing')
})

test('approving a synced branch without merging succeeds once the local ref exists', async () => {
  const service = serviceFor(fakeGit('d'.repeat(40)))
  const view = await service.approve({ projectId: PROJECT.projectId, taskId: 'M1.1' })
  assert.equal(view.milestones[0].tasks[0].status, 'done')
})
