import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as m from '../../src/features/pilot/model.mjs'
import { PILOT_PHASES } from '../../src/features/pilot/schema.mjs'

test('pilot runs all gates without skipping implementation or QA', () => {
  let row = {
    id: 'p1', projectId: 'proj-1', milestoneId: 'M1', branch: 'pilot/m1', worktree: '/wt',
    phase: 'spec', resumePhase: null, blockerReason: null, draftSpec: null, pendingQuestion: null,
    history: [], taskIds: ['M1.1', 'M1.2'], taskProgress: {}, revisions: [], reviews: [], qaRuns: [], decisions: [],
  }
  const step = (fn, input, phase) => {
    row = fn(row, input, 123)
    assert.equal(row.phase, phase)
    assert.equal(row.history.at(-1).phase, phase)
  }
  step(m.applyAsk, { question: 'Which scope?' }, 'asking')
  step(m.applyAnswer, { text: 'Only M1' }, 'spec')
  step(m.applySubmitSpec, { spec: 'Spec' }, 'planning')
  step(m.applySubmitPlan, { plan: 'Plan' }, 'awaiting_approval')
  assert.throws(() => m.applyPlanDecision(row, { revision: 2, decision: 'approve' }), { code: 'pilot-stale-revision' })
  assert.throws(() => m.applyPlanDecision(row, { revision: 1, decision: 'changes', text: '  ' }), { code: 'pilot-gate-unmet' })
  step(m.applyPlanDecision, { revision: 1, decision: 'changes', text: 'Revise' }, 'planning')
  step(m.applySubmitPlan, { plan: 'Updated' }, 'awaiting_approval')
  step(m.applyPlanDecision, { revision: 2, decision: 'approve' }, 'implementing')
  assert.throws(() => m.applyFinishImplementation(row, { summary: 'Ready' }), { code: 'pilot-gate-unmet' })
  step(m.applyTaskDone, { taskId: 'M1.1', note: 'Done' }, 'implementing')
  assert.throws(() => m.applyFinishImplementation(row, { summary: 'Ready' }), { code: 'pilot-gate-unmet' })
  step(m.applyTaskDone, { taskId: 'M1.2', note: 'Done 2' }, 'implementing')
  step(m.applyFinishImplementation, { summary: 'Ready' }, 'local_review')
  step(m.applyRecordReview, { commit: 'abc', verdict: 'changes', summary: 'Fix' }, 'implementing')
  step(m.applyFinishImplementation, { summary: 'Ready' }, 'local_review')
  step(m.applyRecordReview, { commit: 'abc', verdict: 'clean', summary: 'Clean' }, 'qa')
  step(m.applyPause, {}, 'paused')
  step(m.applyResume, {}, 'qa')
  step(m.applyBlock, { reason: 'Flaky env' }, 'blocked')
  assert.equal(row.resumePhase, 'qa')
  assert.equal(row.blockerReason, 'Flaky env')
  step(m.applyResume, {}, 'qa')
  assert.equal(row.resumePhase, null)
  assert.equal(row.blockerReason, null)
  step(m.applyStartBlindQa, { commit: 'abc', subagentSessionId: 'sub-1' }, 'qa')
  step(m.applyRecordQa, { commit: 'abc', verdict: 'reject', summary: 'M1.2 failed', reports: [] }, 'implementing')
  assert.equal(row.qaRuns.at(-1).subagentSessionId, 'sub-1')
  assert.equal(row.qaRuns.at(-1).verdict, 'reject')
  step(m.applyFinishImplementation, { summary: 'Fixed M1.2' }, 'local_review')
  step(m.applyRecordReview, { commit: 'def', verdict: 'clean', summary: 'Clean 2' }, 'qa')
  // No blind-QA run has started for this commit yet.
  assert.throws(() => m.applyRecordQa(row, { commit: 'def', verdict: 'approve', summary: 'Passed', reports: [] }), { code: 'pilot-gate-unmet' })
  step(m.applyStartBlindQa, { commit: 'def', subagentSessionId: 'sub-2' }, 'qa')
  assert.throws(() => m.applyRecordQa(row, { commit: 'def', verdict: 'approve', summary: 'Passed', reports: [] }), { code: 'pilot-gate-unmet' })
  const reports = [
    { id: 'qa-1', taskId: 'M1.1', commit: 'def', verdict: 'pass', latest: true },
    { id: 'qa-2', taskId: 'M1.2', commit: 'def', verdict: 'pass', latest: true },
  ]
  step(m.applyRecordQa, { commit: 'def', verdict: 'approve', summary: 'Passed', reports }, 'awaiting_review')
  step(m.applyReviewDecision, { decision: 'changes', text: 'Polish copy' }, 'implementing')
  step(m.applyFinishImplementation, { summary: 'Polished' }, 'local_review')
  step(m.applyRecordReview, { commit: 'ghi', verdict: 'clean', summary: 'Clean 3' }, 'qa')
  step(m.applyStartBlindQa, { commit: 'ghi', subagentSessionId: 'sub-3' }, 'qa')
  step(m.applyRecordQa, {
    commit: 'ghi', verdict: 'approve', summary: 'Passed 2',
    reports: [
      { id: 'qa-3', taskId: 'M1.1', commit: 'ghi', verdict: 'pass', latest: true },
      { id: 'qa-4', taskId: 'M1.2', commit: 'ghi', verdict: 'pass', latest: true },
    ],
  }, 'awaiting_review')
  const token = m.pilotConfirmationToken({ projectId: 'proj-1', commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: 'npm test' }, row)
  assert.match(token, /^[0-9a-f]{64}$/)
  step(m.applyReviewDecision, { decision: 'approve' }, 'merging')
  step(m.applyMergeOutcome, { outcome: 'conflict', text: 'Conflict on file.js', detail: 'CONFLICT' }, 'implementing')
  step(m.applyFinishImplementation, { summary: 'Rebased' }, 'local_review')
  step(m.applyRecordReview, { commit: 'jkl', verdict: 'clean', summary: 'Clean 4' }, 'qa')
  step(m.applyStartBlindQa, { commit: 'jkl', subagentSessionId: 'sub-4' }, 'qa')
  step(m.applyRecordQa, {
    commit: 'jkl', verdict: 'approve', summary: 'Passed 3',
    reports: [
      { id: 'qa-5', taskId: 'M1.1', commit: 'jkl', verdict: 'pass', latest: true },
      { id: 'qa-6', taskId: 'M1.2', commit: 'jkl', verdict: 'pass', latest: true },
    ],
  }, 'awaiting_review')
  step(m.applyReviewDecision, { decision: 'approve' }, 'merging')
  step(m.applyMergeOutcome, { outcome: 'merged', text: 'Merged', commit: 'jkl' }, 'done')
  assert.throws(() => m.applyAbort(row, {}), { code: 'pilot-wrong-phase' })
})

test('model guards self-authored QA reports, failing QA reportIds, null spec fallback, pendingQuestion, and revision validation', () => {
  const askingWithoutQuestion = { phase: 'asking', pendingQuestion: null, history: [] }
  assert.throws(() => m.applyAnswer(askingWithoutQuestion, { text: 'Answer' }, 10), { code: 'pilot-gate-unmet' })

  const planningRow = { phase: 'planning', draftSpec: 'Draft Spec', revisions: [], history: [] }
  const submitted = m.applySubmitPlan(planningRow, { spec: null, plan: 'Plan' }, 11)
  assert.equal(submitted.revisions[0].spec, 'Draft Spec')

  const corruptApproval = { phase: 'awaiting_approval', revisions: [], decisions: [], history: [] }
  assert.throws(() => m.applyPlanDecision(corruptApproval, { revision: undefined, decision: 'approve' }, 12), { code: 'pilot-stale-revision' })

  const reviewRow = { phase: 'awaiting_review', decisions: [], history: [] }
  assert.throws(() => m.applyReviewDecision(reviewRow, { revision: 'bad', decision: 'approve' }, 13), { code: 'pilot-gate-unmet' })
  const normalizedReview = m.applyReviewDecision(reviewRow, { decision: 'approve' }, 14)
  assert.equal(normalizedReview.decisions[0].revision, null)

  const qaRow = {
    sessionId: 'sess-pilot',
    phase: 'qa',
    taskIds: ['M1.1'],
    reviews: [{ commit: 'abc1234', verdict: 'clean', summary: 'ok', deferredMinors: [], at: 1 }],
    qaRuns: [{ commit: 'abc1234', subagentSessionId: 'sub-blind', verdict: 'pending', summary: null, reportIds: [], at: 2 }],
    history: [],
  }
  // Self-authored report by sess-pilot is rejected on approve.
  assert.throws(
    () => m.applyRecordQa(qaRow, {
      commit: 'abc1234',
      verdict: 'approve',
      summary: 'Self approved',
      reports: [{ id: 'self-r1', taskId: 'M1.1', commit: 'abc1234', verdict: 'pass', latest: true, author: 'sess-pilot' }],
    }, 15),
    { code: 'pilot-gate-unmet' },
  )

  // A verdict without a started blind-QA run is refused outright.
  assert.throws(
    () => m.applyRecordQa({ ...qaRow, qaRuns: [] }, { commit: 'abc1234', verdict: 'reject', summary: 'No run', reports: [] }, 15),
    { code: 'pilot-gate-unmet' },
  )

  // Rejected QA run records the non-self-authored failing report ID on commit.
  const rejected = m.applyRecordQa(qaRow, {
    commit: 'abc1234',
    verdict: 'reject',
    summary: 'Criterion failed',
    reports: [{ id: 'sub-fail-1', taskId: 'M1.1', commit: 'abc1234', verdict: 'fail', latest: true, author: 'sess-blind-qa' }],
  }, 16)
  assert.equal(rejected.phase, 'implementing')
  assert.deepEqual(rejected.qaRuns.at(-1).reportIds, ['sub-fail-1'])
})

test('only unclaimed milestones with completed outside dependencies can start', () => {
  const task = { id: 'M1.1', status: 'todo', depends: ['M1.2', 'M2.1'] }
  const milestone = { id: 'M1', tasks: [task, { id: 'M1.2', status: 'todo' }] }
  const dependency = { id: 'M2.1', status: 'done' }
  const view = { milestones: [milestone, { id: 'M2', tasks: [dependency] }] }
  assert.equal(m.checkMilestoneStartable(view, 'M1', []).openTasks.length, 2)
  assert.throws(() => m.checkMilestoneStartable(view, 'M1', [{ milestoneId: 'M1', phase: 'spec' }]), { code: 'milestone-piloted' })
  for (const [target, key, value] of [[dependency, 'status', 'todo'], [task, 'claim', {}], [milestone, 'dropped', true], [milestone, 'tasks', [{ status: 'done' }]]]) {
    const old = target[key]
    target[key] = value
    assert.throws(() => m.checkMilestoneStartable(view, 'M1', []), { code: 'pilot-not-startable' })
    target[key] = old
  }
  assert.equal(m.pilotBranchName('M14', 'Milestone pilot!'), 'pilot/m14-milestone-pilot')
})

test('every action runs only in its own phases; every other phase answers pilot-wrong-phase', () => {
  const base = {
    phase: 'spec', resumePhase: null, history: [], draftSpec: 'draft', taskIds: ['M1.1'], taskProgress: { 'M1.1': { done: true } },
    revisions: [{ number: 1, spec: 's', plan: 'p', summary: null, at: 1 }],
    reviews: [{ commit: 'abc', verdict: 'clean', summary: 'ok', deferredMinors: [], at: 1 }],
    qaRuns: [], decisions: [], pendingQuestion: null,
  }
  const ACTIVE = PILOT_PHASES.filter(phase => !['done', 'aborted'].includes(phase))
  const nonSuspendable = ACTIVE.filter(phase => !['paused', 'blocked'].includes(phase))
  const actions = {
    ask: [m.applyAsk, { id: 'q', question: 'Q' }, ['spec']],
    answer: [m.applyAnswer, { text: 'A' }, ['asking']],
    submitSpec: [m.applySubmitSpec, { spec: 'S' }, ['spec']],
    submitPlan: [m.applySubmitPlan, { plan: 'P' }, ['planning']],
    planDecision: [m.applyPlanDecision, { revision: 1, decision: 'approve' }, ['awaiting_approval']],
    taskDone: [m.applyTaskDone, { taskId: 'M1.1', note: 'n' }, ['implementing']],
    finishImplementation: [m.applyFinishImplementation, { summary: 'ok' }, ['implementing']],
    recordReview: [m.applyRecordReview, { commit: 'abc', verdict: 'clean', summary: 'ok' }, ['local_review']],
    startBlindQa: [m.applyStartBlindQa, { commit: 'abc' }, ['qa']],
    recordQa: [m.applyRecordQa, { commit: 'abc', verdict: 'approve', summary: 'ok', reports: [] }, ['qa']],
    reviewDecision: [m.applyReviewDecision, { revision: 1, decision: 'approve' }, ['awaiting_review']],
    mergeOutcome: [m.applyMergeOutcome, { outcome: 'merged', text: 'ok' }, ['merging']],
    pause: [m.applyPause, {}, nonSuspendable],
    block: [m.applyBlock, { reason: 'why' }, nonSuspendable],
    resume: [m.applyResume, {}, ['paused', 'blocked']],
    abort: [m.applyAbort, {}, ACTIVE],
  }
  /** A row suspended from `phase`, as pause and block leave it. */
  const suspended = phase => ({ ...base, phase, resumePhase: 'implementing' })
  /** Phases whose row fixture is not the plain `base` one. */
  const rows = { paused: suspended('paused'), blocked: suspended('blocked') }
  for (const phase of PILOT_PHASES) {
    for (const [name, [apply, args, phases]] of Object.entries(actions)) {
      const allowed = phases.includes(phase)
      let code = null
      try { apply(rows[phase] ?? { ...base, phase }, args, 2) } catch (error) { code = error.code }
      // A later guard (a stale revision, a missing draft) is still a refusal;
      // only `pilot-wrong-phase` separates "allowed phase" from "wrong phase".
      assert.equal(code !== 'pilot-wrong-phase', allowed,
        `${name} in ${phase} should be ${allowed ? 'allowed' : 'refused with pilot-wrong-phase'} but got ${code ?? 'no error'}`)
    }
  }
  // Resuming a suspended pilot lands on the step it left; with nothing to
  // return to, the refusal says so instead of blaming the current step.
  assert.equal(m.applyResume(suspended('paused'), {}, 2).phase, 'implementing')
  assert.throws(() => m.applyResume({ ...base, phase: 'paused' }, {}, 2), error => error.code === 'pilot-gate-unmet' && /no valid phase to resume/.test(error.message))
})

test('merge consent is bound to the review cycle, so a re-review needs a fresh one', () => {
  const record = { projectId: 'proj-1', commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: 'npm test' }
  const row = {
    id: 'p1', phase: 'awaiting_review', branch: 'pilot/m1', worktree: '/wt',
    reviews: [{ commit: 'a' }], decisions: [], qaRuns: [{ commit: 'a', verdict: 'approve', at: 1 }], lastMerge: null,
  }
  const token = m.pilotConfirmationToken(record, row)
  assert.equal(token, m.pilotConfirmationToken(record, { ...row }))
  assert.notEqual(token, m.pilotConfirmationToken(record, { ...row, qaRuns: [...row.qaRuns, { commit: 'a', verdict: 'approve', at: 2 }] }))
  assert.notEqual(token, m.pilotConfirmationToken(record, { ...row, decisions: [{ gate: 'review', decision: 'changes' }] }))
  assert.notEqual(token, m.pilotConfirmationToken(record, { ...row, reviews: [...row.reviews, { commit: 'a' }] }))
  assert.notEqual(token, m.pilotConfirmationToken(record, { ...row, lastMerge: { outcome: 'blocked', at: 9 } }))
  assert.notEqual(token, m.pilotConfirmationToken({ ...record, verifyCommand: '' }, row))
})
