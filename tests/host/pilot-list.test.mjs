/**
 * The board's pilot list carries what the drawer shows beyond the stored row:
 * the goal's round counter and how many project agents are ready to delegate to.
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
    sessionId: 'sess-pilot', goalId: 'goal-1', branch: 'pilot/m1-ship-it', worktree: '/wt/m1', phase: 'implementing',
    resumePhase: null, blockerReason: null, draftSpec: null, pendingQuestion: null, revisions: [], reviews: [], qaRuns: [],
    decisions: [], taskProgress: {}, lastMerge: null, superpowers: false, history: [], createdAt: 1, updatedAt: 1,
    ...overrides,
  }
}

async function harness({ goal = null, roster } = {}) {
  const pilots = memoryPilotsTable()
  const pilotPorts = { goals: { get: async () => goal } }
  if (roster !== undefined) pilotPorts.agents = { roster }
  const service = createRoadmapService({ table: memoryTable(), pilots, config: resolveConfig({}), git, pilotPorts })
  await service.status({ sessionId: 'observer', cwd: '/repo' })
  await pilots.put(row())
  return service
}

test('a pilot carries the round counter of its own goal', async () => {
  const service = await harness({ goal: { id: 'goal-1', phase: 'active', activation: 'armed', roundsStarted: 17, maxGoalRounds: 200 } })
  const [pilot] = (await service.pilotList({ projectId: 'proj-1' })).pilots
  assert.equal(pilot.roundsStarted, 17)
  assert.equal(pilot.maxGoalRounds, 200)
  assert.equal(pilot.goalDisarmed, false)
})

test('another goal on the session, or no goal, never lends its rounds', async () => {
  for (const goal of [{ id: 'goal-other', phase: 'active', activation: 'armed', roundsStarted: 3, maxGoalRounds: 50 }, null]) {
    const service = await harness({ goal })
    const [pilot] = (await service.pilotList({ projectId: 'proj-1' })).pilots
    assert.equal(pilot.roundsStarted, undefined)
    assert.equal(pilot.maxGoalRounds, undefined)
  }
})

test('the list says how many project agents are ready, or null when it cannot tell', async () => {
  const ready = await harness({ roster: async () => [{ name: 'reviewer' }, { name: 'qa' }] })
  assert.deepEqual((await ready.pilotList({ projectId: 'proj-1' })).roster, { ready: 2 })

  const none = await harness({ roster: async () => [] })
  assert.deepEqual((await none.pilotList({ projectId: 'proj-1' })).roster, { ready: 0 })

  const broken = await harness({ roster: async () => { throw new Error('agents domain closed') } })
  assert.equal((await broken.pilotList({ projectId: 'proj-1' })).roster, null)

  const throwsNow = await harness({ roster: () => { throw new Error('not wired') } })
  assert.equal((await throwsNow.pilotList({ projectId: 'proj-1' })).roster, null)

  const absent = await harness()
  assert.equal((await absent.pilotList({ projectId: 'proj-1' })).roster, null)
})
