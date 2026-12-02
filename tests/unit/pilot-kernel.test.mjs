import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRoadmapService } from '../../src/core/service.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { fail } from '../../src/core/errors.mjs'
import { memoryTable } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Piloted
### M1.1: Second in list, depends on M1.2
- Done when: M1.1 works
- Depends: M1.2

### M1.2: First in dep order
- Done when: M1.2 works

## M2: Separate
### M2.1: Independent
- Done when: M2.1 works
`

function makeFakeGit(roadmapText = ROADMAP) {
  return {
    resolveProject: async (cwd) => ({ projectId: 'proj-1', commonDir: `${cwd}/.git`, toplevel: cwd, repoName: 'demo' }),
    currentBranch: async () => 'main',
    baseHead: async () => 'a'.repeat(40),
    readFileAtBranch: async () => roadmapText,
    readBaseFile: async () => ({ text: roadmapText, commit: 'a'.repeat(40) }),
    fileExistsAtBranch: async () => true,
    unmergedBranches: async () => [],
    mainWorktreeRoot: (commonDir) => commonDir.replace(/\/\.git$/, ''),
  }
}

test('addClaimGuard blocks claims and removes guarded tasks from status.claimable', async () => {
  let pilotedMilestone = 'M1'
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({}),
    git: makeFakeGit(),
    extensions: [(kernel) => {
      kernel.addClaimGuard(({ milestone }) => {
        if (milestone?.id === pilotedMilestone) {
          throw fail('milestone-piloted', `Milestone ${milestone.id} is managed by an active pilot.`)
        }
      })
      return {}
    }],
  })

  const status = await service.status({ sessionId: 'sess-a', cwd: '/repo' })
  assert.deepEqual(status.claimable, ['M2.1'])

  await assert.rejects(
    () => service.claim({ sessionId: 'sess-a', cwd: '/repo', taskId: 'M1.2' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )
  await assert.rejects(
    () => service.checkClaimable({ projectId: 'proj-1', taskId: 'M1.2' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )

  pilotedMilestone = null
  const unlocked = await service.status({ sessionId: 'sess-a', cwd: '/repo' })
  assert.deepEqual(unlocked.claimable, ['M1.2', 'M2.1'])
})

test('completeTasks marks tasks done in topological dependency order with pilot session and merge metadata', async () => {
  let kernelRef
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({}),
    git: makeFakeGit(),
    extensions: [(kernel) => {
      kernelRef = kernel
      return {}
    }],
  })

  await service.status({ sessionId: 'sess-observer', cwd: '/repo' })
  const commitSha = 'b'.repeat(40)
  const completion = {
    projectId: 'proj-1',
    taskIds: ['M1.1', 'M1.2'],
    sessionId: 'sess-pilot',
    branch: 'pilot/m1-piloted',
    worktree: '/worktrees/pilot-m1',
    summary: 'Completed via milestone pilot M1.',
    merged: {
      base: 'main',
      commit: commitSha,
      summary: `Merged pilot/m1-piloted into main as ${commitSha.slice(0, 7)}.`,
      detail: 'Removed worktree /worktrees/pilot-m1.',
    },
  }
  const [view, retry] = await Promise.all([kernelRef.completeTasks(completion), kernelRef.completeTasks(completion)])
  assert.deepEqual(retry.milestones, view.milestones)

  const m1 = view.milestones.find((m) => m.id === 'M1')
  assert.deepEqual(m1.progress, { done: 2, total: 2 })
  for (const task of m1.tasks) {
    assert.equal(task.status, 'done')
    assert.deepEqual(task.chatSessionIds, ['sess-pilot'])
    assert.equal(task.lastSummary, 'Completed via milestone pilot M1.')
    assert.deepEqual(task.target, { branch: 'pilot/m1-piloted', worktree: '/worktrees/pilot-m1' })
    assert.equal(task.integration?.outcome, 'merged')
    assert.equal(task.integration?.commit, commitSha)
  }
})

for (const initial of ['blocked', 'review']) {
  test(`completeTasks safely finishes a ${initial} dependency and skips it on retry`, async () => {
    let kernelRef
    const service = createRoadmapService({
      table: memoryTable(), config: resolveConfig({}), git: makeFakeGit(),
      extensions: [kernel => { kernelRef = kernel; return {} }],
    })
    const caller = { sessionId: 'existing-claimant', cwd: '/repo', taskId: 'M1.2' }
    await service.claim(caller)
    if (initial === 'blocked') await service.block({ ...caller, text: 'Waiting' })
    else await service.submit({ ...caller, text: 'Existing summary' })
    const input = {
      projectId: 'proj-1', taskIds: ['M1.1', 'M1.2'], sessionId: 'pilot', branch: 'pilot/m1', summary: 'Pilot summary',
      merged: { base: 'main', commit: 'b'.repeat(40), summary: 'Merged' },
    }
    const view = await kernelRef.completeTasks(input)
    assert.deepEqual(view.milestones[0].progress, { done: 2, total: 2 })
    const dependency = view.milestones[0].tasks.find(task => task.id === 'M1.2')
    assert.deepEqual(dependency.chatSessionIds, ['existing-claimant'])
    assert.equal(dependency.lastSummary, initial === 'blocked' ? 'Pilot summary' : 'Existing summary')
    assert.deepEqual((await kernelRef.completeTasks(input)).milestones, view.milestones)
  })
}
