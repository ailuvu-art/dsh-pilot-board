import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../../src/core/config.mjs'
import * as gitModule from '../../src/core/git.mjs'
import { memoryBlobTable, memoryPilotsTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Pilot Tools Demo

## M1: Piloted Milestone
Deliver M1 end-to-end.

### M1.1: Core storage
- Done when: storage persists rows
- Depends: —

### M1.2: Tool surface
- Done when: tools enforce gates
- Depends: M1.1

## M2: Independent Milestone

### M2.1: Unrelated task
- Done when: M2.1 works
- Depends: —
`

async function makeRepo(t) {
  const root = await mkdtemp(join(tmpdir(), 'pilot-tools-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' })
  git('init', '-qb', 'main')
  await writeFile(join(cwd, 'ROADMAP.md'), ROADMAP)
  git('add', 'ROADMAP.md')
  const commit = (msg) => {
    git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', msg)
    return git('rev-parse', 'HEAD').trim()
  }
  const initialSha = commit('Initial roadmap')
  return { cwd, git, commit, initialSha }
}

function makeHarness(cwd, { pilots = memoryPilotsTable(), pilotPorts = {} } = {}) {
  const config = resolveConfig({})
  const parents = new Map([['sess-blind-qa', 'sess-pilot']])
  const service = createRoadmapService({
    table: memoryTable(),
    qaReports: memoryTable(),
    qaEvidence: memoryTable(),
    qaBlobs: memoryBlobTable(),
    pilots,
    pilotPorts,
    git: gitModule,
    config,
    sessionParent: id => parents.get(id),
  })
  const definitions = createTools({ service, config, cwdOf: (exec) => exec?.agent?.session?.cwd ?? cwd })
  const byName = new Map(definitions.map(def => [def.name, def]))

  const call = (name, args = {}, sessionId = 'sess-pilot', { parentSession } = {}) => {
    const tool = byName.get(name)
    assert.ok(tool, `expected tool ${name} to be registered`)
    const header = parentSession
      ? { id: sessionId, origin: 'subagent', parentSession }
      : { id: sessionId }
    return tool.execute(args, { agent: { id: sessionId, session: { id: sessionId, header, cwd } } })
  }
  return { service, definitions, byName, call, pilots }
}

/** A stored pilot row with every field the schema requires. */
function pilotRow(projectId, overrides = {}) {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    projectId,
    milestoneId: 'M1',
    milestoneTitle: 'Piloted Milestone',
    taskIds: ['M1.1', 'M1.2'],
    sessionId: 'sess-pilot',
    goalId: 'goal-m1',
    branch: 'pilot/m1-seeded',
    worktree: '/tmp/seed',
    phase: 'merging',
    resumePhase: null,
    blockerReason: null,
    draftSpec: 'Spec',
    pendingQuestion: null,
    revisions: [{ number: 1, spec: 'Spec', plan: 'Plan', summary: null, at: 1 }],
    reviews: [],
    qaRuns: [],
    decisions: [{ gate: 'plan', revision: 1, decision: 'approve', text: null, at: 2 }],
    taskProgress: {},
    lastMerge: null,
    superpowers: false,
    history: [{ phase: 'merging', actor: 'human', text: 'Seeded', at: 2 }],
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

test('pilot_* tools enforce ownership, claim guard, state gates, blind QA prompt isolation, and M5 QA reports on HEAD', async (t) => {
  const repo = await makeRepo(t)
  const spawned = []
  const pausedGoals = []
  const resumedGoals = []
  const delivered = []
  const harness = makeHarness(repo.cwd, {
    pilotPorts: {
      spawner: {
        available: () => true,
        start: async (spec) => {
          spawned.push(spec)
          return { childId: 'sess-blind-qa', name: 'blind-qa-m1' }
        },
      },
      goals: {
        pause: async (sessionId, goalId) => { pausedGoals.push([sessionId, goalId]) },
        resume: async (sessionId, goalId) => { resumedGoals.push([sessionId, goalId]) },
        clear: async () => {},
      },
      sessions: {
        deliver: async (sessionId, text) => { delivered.push([sessionId, text]) },
      },
    },
  })
  const { service, call } = harness

  // Bootstrap project record via status, then seed active pilot row for M1 owned by sess-pilot.
  const initialStatus = await service.status({ sessionId: 'sess-observer', cwd: repo.cwd })
  const projectId = initialStatus.view.project.projectId

  const created = await service.pilotCreateRow({
    projectId,
    milestoneId: 'M1',
    milestoneTitle: 'Piloted Milestone',
    taskIds: ['M1.1', 'M1.2'],
    sessionId: 'sess-pilot',
    branch: 'pilot/m1-piloted-milestone',
    worktree: repo.cwd,
    superpowers: false,
  })
  const attached = await service.pilotAttachGoal(created.id, 'goal-m1')
  assert.equal(attached.goalId, 'goal-m1')

  // 2. Claim guard: M1.1 fails with milestone-piloted (409), M1 tasks hidden from claimable, M2.1 remains claimable.
  const guardedStatus = await service.status({ sessionId: 'sess-other', cwd: repo.cwd })
  assert.deepEqual(guardedStatus.claimable, ['M2.1'])
  await assert.rejects(
    () => service.claim({ sessionId: 'sess-other', cwd: repo.cwd, taskId: 'M1.1' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )
  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 'sess-other'), /^Error milestone-piloted:/)
  assert.match(await call('roadmap_claim', { task_id: 'M2.1' }, 'sess-worker'), /^Claimed M2\.1/)

  // 3. Ownership: every pilot_* tool called by sess-other fails with pilot-not-owner (403).
  await assert.rejects(
    () => service.pilotStatus({ sessionId: 'sess-other', cwd: repo.cwd }),
    (err) => err.code === 'pilot-not-owner' && err.status === 403,
  )
  const sampleCalls = [
    ['pilot_status', {}],
    ['pilot_ask', { question: 'What?' }],
    ['pilot_submit_spec', { spec: 'Spec' }],
    ['pilot_submit_plan', { plan: 'Plan' }],
    ['pilot_task_done', { task_id: 'M1.1', note: 'Done' }],
    ['pilot_finish_implementation', { summary: 'Done' }],
    ['pilot_record_review', { commit: repo.initialSha, verdict: 'clean', summary: 'Ok' }],
    ['pilot_start_blind_qa', { commit: repo.initialSha }],
    ['pilot_record_qa', { commit: repo.initialSha, verdict: 'approve', summary: 'Ok' }],
    ['pilot_block', { reason: 'Blocked' }],
  ]
  for (const [toolName, args] of sampleCalls) {
    const out = await call(toolName, args, 'sess-other')
    assert.match(out, /^Error pilot-not-owner:/, `${toolName} must reject non-owner with pilot-not-owner`)
  }

  // 4. Drive sess-pilot through pilot_status -> pilot_ask -> pilotAnswer -> pilot_submit_spec -> pilot_submit_plan.
  const statusSpec = await call('pilot_status', {}, 'sess-pilot')
  assert.match(statusSpec, /M1/)
  assert.match(statusSpec, /spec/)

  assert.match(await call('pilot_ask', { question: 'Should we keep v1 format?' }, 'sess-pilot'), /asking/i)
  assert.equal((await service.pilotGetById(created.id)).phase, 'asking')
  assert.deepEqual(pausedGoals.at(-1), ['sess-pilot', 'goal-m1'])

  const answered = await service.pilotAnswer({ pilotId: created.id, text: 'Yes, keep v1.' })
  assert.equal(answered.phase, 'spec')
  assert.deepEqual(resumedGoals.at(-1), ['sess-pilot', 'goal-m1'])
  assert.match(delivered.at(-1)[1], /Yes, keep v1\./)

  assert.match(await call('pilot_submit_spec', { spec: 'PRIVATE SPEC REASONING' }, 'sess-pilot'), /planning/i)
  assert.match(await call('pilot_submit_plan', { plan: 'PRIVATE PLAN STEPS', summary: 'Initial plan' }, 'sess-pilot'), /awaiting_approval/i)
  assert.equal((await service.pilotGet({ projectId, milestoneId: 'M1' })).phase, 'awaiting_approval')

  // 5. Human approves plan revision 1 -> transitions to implementing.
  const decided = await service.pilotDecide({ pilotId: created.id, gate: 'plan', revision: 1, decision: 'approve' })
  assert.equal(decided.phase, 'implementing')

  // 6. pilot_finish_implementation fails with pilot-gate-unmet until both M1.1 and M1.2 are marked done.
  assert.match(await call('pilot_finish_implementation', { summary: 'Too early' }, 'sess-pilot'), /^Error pilot-gate-unmet:/)

  await writeFile(join(repo.cwd, 'm1.txt'), 'implemented M1.1 and M1.2\n')
  repo.git('add', 'm1.txt')
  const headSha = repo.commit('Implement M1 tasks')
  // Blind QA is recorded against the pilot branch head, so the branch must
  // exist and point at the reviewed commit.
  execFileSync('git', ['-C', repo.cwd, 'branch', '-f', 'pilot/m1-piloted-milestone', headSha], { stdio: 'pipe' })

  assert.match(await call('pilot_task_done', { task_id: 'M1.1', note: 'Storage done', commit: headSha.slice(0, 7) }, 'sess-pilot'), /M1\.1/)
  assert.match(await call('pilot_finish_implementation', { summary: 'Still missing M1.2' }, 'sess-pilot'), /^Error pilot-gate-unmet:/)
  assert.match(await call('pilot_task_done', { task_id: 'M1.2', note: 'Tools done', commit: headSha }, 'sess-pilot'), /M1\.2/)
  assert.match(await call('pilot_finish_implementation', { summary: 'All M1 tasks implemented and tested' }, 'sess-pilot'), /local_review/i)

  // 7. Record clean local review -> transitions to qa, then start blind QA and verify prompt has NO private spec/plan.
  assert.match(
    await call('pilot_record_review', { commit: headSha.slice(0, 7), verdict: 'clean', summary: '0 Critical/Important', deferred_minors: ['minor naming nit'] }, 'sess-pilot'),
    /qa/i,
  )
  const startedQa = await call('pilot_start_blind_qa', { commit: headSha.slice(0, 7) }, 'sess-pilot')
  assert.match(startedQa, /blind-qa-m1|Blind QA/i)
  assert.equal(spawned.length, 1)
  assert.match(spawned[0].prompt, /M1\.1/)
  assert.match(spawned[0].prompt, /M1\.2/)
  assert.doesNotMatch(spawned[0].prompt, /PRIVATE/)

  // 8. pilot_record_qa(approve) fails with pilot-gate-unmet before M5 QA reports exist on headSha; succeeds once filed per task.
  assert.match(await call('pilot_record_qa', { commit: headSha, verdict: 'approve', summary: 'Premature approve' }, 'sess-pilot'), /^Error pilot-gate-unmet:/)

  // Invalid commit format is rejected with pilot-gate-unmet before git lookup.
  assert.match(await call('pilot_record_qa', { commit: 'not-a-hex-sha!', verdict: 'approve', summary: 'Bad sha' }, 'sess-pilot'), /^Error pilot-gate-unmet:/)

  // Main pilot session (sess-pilot) cannot self-file M5 QA reports without delegating a blind QA subagent!
  assert.match(
    await call('roadmap_report_qa', {
      task_id: 'M1.1',
      commit: headSha,
      results: [{ criterion: 'storage persists rows', result: 'pass', evidence: [{ title: 'self', text: 'nope' }] }],
    }, 'sess-pilot'),
    /^Error not-claim-holder:/,
  )

  // Blind QA subagent cannot file for M2.1 (outside M1 pilot).
  assert.match(
    await call('roadmap_report_qa', {
      task_id: 'M2.1',
      commit: headSha,
      results: [{ criterion: 'M2.1 works', result: 'pass', evidence: [{ title: 'test', text: 'ok' }] }],
    }, 'sess-blind-qa', { parentSession: 'sess-pilot' }),
    /^Error (pilot-gate-unmet|not-claim-holder):/,
  )

  // Blind QA subagent files M5 QA reports on headSha for M1.1 and M1.2.
  const qa1 = await call('roadmap_report_qa', {
    task_id: 'M1.1',
    commit: headSha.slice(0, 7),
    results: [{ criterion: 'storage persists rows', result: 'pass', evidence: [{ title: 'unit test', text: 'pass 1' }] }],
  }, 'sess-blind-qa', { parentSession: 'sess-pilot' })
  assert.match(qa1, /^Filed QA report .* on M1\.1/)

  // Still missing M1.2 -> gate still unmet!
  assert.match(await call('pilot_record_qa', { commit: headSha, verdict: 'approve', summary: 'Only M1.1 filed' }, 'sess-pilot'), /^Error pilot-gate-unmet:/)

  const qa2 = await call('roadmap_report_qa', {
    task_id: 'M1.2',
    commit: headSha,
    results: [{ criterion: 'tools enforce gates', result: 'pass', evidence: [{ title: 'host test', text: 'pass 2' }] }],
  }, 'sess-blind-qa', { parentSession: 'sess-pilot' })
  assert.match(qa2, /^Filed QA report .* on M1\.2/)

  const approvedQa = await call('pilot_record_qa', { commit: headSha.slice(0, 7), verdict: 'approve', summary: 'All M1 criteria verified' }, 'sess-pilot')
  assert.match(approvedQa, /awaiting_review/i)

  const inReview = await service.pilotGetById(created.id)
  assert.equal(inReview.phase, 'awaiting_review')
  assert.equal(inReview.qaRuns.at(-1).reportIds.length, 2)
  // The third human gate pauses the goal too, as the question and plan gates do.
  assert.deepEqual(pausedGoals.at(-1), ['sess-pilot', 'goal-m1'])
})

test('seeded memoryPilotsTable blocks claims immediately and lifecycle pause/resume/block/abort work', async (t) => {
  const repo = await makeRepo(t)
  const pilots = memoryPilotsTable()
  const harness = makeHarness(repo.cwd, { pilots })
  const { service, call } = harness

  const initial = await service.status({ sessionId: 'sess-obs', cwd: repo.cwd })
  const projectId = initial.view.project.projectId

  // Seed directly into memoryPilotsTable without calling pilotCreateRow or pilotHydrate.
  await pilots.put({
    id: '00000000-0000-4000-8000-000000000099',
    projectId,
    milestoneId: 'M1',
    milestoneTitle: 'Piloted Milestone',
    taskIds: ['M1.1', 'M1.2'],
    sessionId: 'sess-pilot',
    goalId: null,
    branch: 'pilot/m1-seeded',
    worktree: repo.cwd,
    phase: 'implementing',
    resumePhase: null,
    blockerReason: null,
    draftSpec: 'Spec',
    pendingQuestion: null,
    revisions: [{ number: 1, spec: 'Spec', plan: 'Plan', summary: null, at: 1 }],
    reviews: [],
    qaRuns: [],
    decisions: [{ gate: 'plan', revision: 1, decision: 'approve', text: null, at: 2 }],
    taskProgress: {},
    lastMerge: null,
    superpowers: false,
    history: [{ phase: 'implementing', actor: 'human', text: 'Seeded', at: 2 }],
    createdAt: 1,
    updatedAt: 2,
  })

  // Guard sees seeded memoryPilotsTable synchronously via entriesSync().
  await assert.rejects(
    () => service.claim({ sessionId: 'sess-other', cwd: repo.cwd, taskId: 'M1.1' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )

  // Agent blocks -> human resumes -> human pauses -> human resumes -> human aborts -> M1.1 claimable again!
  assert.match(await call('pilot_block', { reason: 'Missing fixture' }, 'sess-pilot'), /blocked/i)
  assert.equal((await service.pilotGetById('00000000-0000-4000-8000-000000000099')).phase, 'blocked')

  const resumed = await service.pilotResume({ pilotId: '00000000-0000-4000-8000-000000000099' })
  assert.equal(resumed.phase, 'implementing')

  const paused = await service.pilotPause({ pilotId: '00000000-0000-4000-8000-000000000099' })
  assert.equal(paused.phase, 'paused')

  const resumedAgain = await service.pilotResume({ pilotId: '00000000-0000-4000-8000-000000000099' })
  assert.equal(resumedAgain.phase, 'implementing')

  const aborted = await service.pilotAbort({ pilotId: '00000000-0000-4000-8000-000000000099' })
  assert.equal(aborted.phase, 'aborted')

  const listed = await service.pilotList({ projectId })
  assert.equal(listed.active.length, 0)
  assert.equal(listed.pilots.length, 1)

  const hydrated = await service.pilotHydrate()
  assert.equal(hydrated.length, 1)

  // Once aborted, M1.1 is claimable again.
  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 'sess-other'), /^Claimed M1\.1/)
})

test('a pilot cannot be blocked while its merge is running', async (t) => {
  const repo = await makeRepo(t)
  const pilots = memoryPilotsTable()
  const { service, call } = makeHarness(repo.cwd, { pilots })
  const { view } = await service.status({ sessionId: 'sess-obs', cwd: repo.cwd })
  const projectId = view.project.projectId
  await pilots.put(pilotRow(projectId))
  service.setIntegrating(projectId, { taskId: 'M1', step: 'merge' })

  assert.match(await call('pilot_block', { reason: 'stop' }, 'sess-pilot'), /^Error integration-running:/)
  assert.equal((await service.pilotGetById('00000000-0000-4000-8000-0000000000aa')).phase, 'merging')

  // With no merge running, the same call is allowed.
  service.setIntegrating(projectId, null)
  assert.match(await call('pilot_block', { reason: 'stop' }, 'sess-pilot'), /blocked/i)
  assert.equal((await service.pilotGetById('00000000-0000-4000-8000-0000000000aa')).phase, 'blocked')
})
