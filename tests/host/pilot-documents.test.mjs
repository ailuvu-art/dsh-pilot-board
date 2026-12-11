/**
 * M18.1: the pilot view carries the worktree-relative paths of the latest
 * committed spec and plan, and only while the plan gate is open.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createRoadmapService } from '../../src/service.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryPilotsTable, memoryTable } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Ship it
### M1.1: One
- Done when: one works
`

const git = {
  resolveProject: async (cwd) => ({ projectId: 'proj-1', commonDir: `${cwd}/.git`, toplevel: cwd, repoName: 'demo' }),
  currentBranch: async () => 'main',
  baseHead: async () => 'a'.repeat(40),
  readFileAtBranch: async () => ROADMAP,
  readBaseFile: async () => ({ text: ROADMAP, commit: 'a'.repeat(40) }),
  fileExistsAtBranch: async () => true,
  unmergedBranches: async () => [],
  mainWorktreeRoot: (commonDir) => commonDir.replace(/\/\.git$/, ''),
}

function row(overrides = {}) {
  return {
    id: 'run-1', projectId: 'proj-1', milestoneId: 'M1', milestoneTitle: 'Ship it', taskIds: ['M1.1'],
    sessionId: 'sess-pilot', goalId: 'goal-1', branch: 'pilot/m1-ship-it', worktree: '/wt/m1', phase: 'awaiting_approval',
    resumePhase: null, blockerReason: null, draftSpec: null, pendingQuestion: null,
    revisions: [{ number: 1, spec: 'Spec', plan: 'Plan', summary: null, at: 1 }], reviews: [], qaRuns: [],
    decisions: [], taskProgress: {}, lastMerge: null, superpowers: false, history: [], createdAt: 1, updatedAt: 1,
    ...overrides,
  }
}

async function harness(t, documents) {
  const pilots = memoryPilotsTable()
  const service = createRoadmapService({
    table: memoryTable(), pilots, documents,
    config: resolveConfig({}), git, pilotPorts: { goals: { get: async () => null } },
  })
  await service.status({ sessionId: 'observer', cwd: '/repo' })
  await pilots.put(row())
  return { service, pilots }
}

test('an awaiting-approval pilot carries the resolved worktree-relative paths', async t => {
  const calls = []
  const { service } = await harness(t, async input => {
    calls.push(input)
    return { spec: 'docs/superpowers/specs/2026-02-01-design.md', plan: 'docs/superpowers/plans/2026-02-01.md' }
  })

  const [pilot] = (await service.pilotList({ projectId: 'proj-1' })).pilots
  assert.deepEqual(pilot.documents, {
    spec: 'docs/superpowers/specs/2026-02-01-design.md',
    plan: 'docs/superpowers/plans/2026-02-01.md',
  })
  assert.deepEqual(calls, [{ worktree: '/wt/m1', baseBranch: 'main', timeoutMs: 5000 }])
})

test('other steps and a failed resolution leave both paths null', async t => {
  const { service, pilots } = await harness(t, async () => { throw new Error('git is unavailable') })

  const [failed] = (await service.pilotList({ projectId: 'proj-1' })).pilots
  assert.deepEqual(failed.documents, { spec: null, plan: null })

  await pilots.put(row({ phase: 'implementing' }))
  const [implementing] = (await service.pilotList({ projectId: 'proj-1' })).pilots
  assert.equal(implementing.documents, undefined)
})
