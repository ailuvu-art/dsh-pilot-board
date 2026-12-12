import { createHash } from 'node:crypto'
import { fail as coreFail } from '../../core/errors.mjs'
import { remoteNameOf, syncModeOf } from '../../core/sync-settings.mjs'
import { fail } from './errors.mjs'
import { PILOT_PHASES } from './schema.mjs'

export const TERMINAL_PHASES = new Set(['done', 'aborted'])
export const ACTIVE_PILOT_PHASES = new Set(PILOT_PHASES.filter(phase => !TERMINAL_PHASES.has(phase)))
export const HUMAN_WAIT_PHASES = new Set(['asking', 'awaiting_approval', 'awaiting_review', 'merging', 'paused', 'blocked'])
export const isPilotActive = row => ACTIVE_PILOT_PHASES.has(row?.phase)

export function checkMilestoneStartable(view, milestoneId, activePilots) {
  const projectId = view.project?.projectId
  if ([...activePilots].some(row => (!projectId || !row.projectId || row.projectId === projectId) && row.milestoneId === milestoneId && isPilotActive(row))) {
    throw coreFail('milestone-piloted', `${milestoneId} already has an active pilot.`)
  }
  const milestone = view.milestones.find(item => item.id === milestoneId)
  const openTasks = milestone?.tasks.filter(task => task.status !== 'done') ?? []
  if (!milestone || milestone.dropped || !openTasks.length) throw fail('pilot-not-startable', `${milestoneId} needs an undropped milestone with open tasks.`)
  const inside = new Set(milestone.tasks.map(task => task.id))
  const statuses = new Map(view.milestones.flatMap(item => item.tasks.map(task => [task.id, task.status])))
  for (const task of openTasks) {
    if (task.claim || task.status !== 'todo') throw fail('pilot-not-startable', `${task.id} is already active.`)
    for (const id of task.depends ?? []) {
      if (!inside.has(id) && statuses.get(id) !== 'done') throw fail('pilot-not-startable', `Finish ${id} before piloting ${milestoneId}.`)
    }
  }
  return { milestone, openTasks }
}

export function pilotBranchName(milestoneId, title) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '')
  return `pilot/${milestoneId.toLowerCase()}${slug ? `-${slug}` : ''}`
}

/**
 * Consent for one exact final review: the project's merge settings, the pilot's
 * identity and branch, and the review cycle that produced it. The cycle facts
 * matter — a re-review at the same commit (another blind-QA run, another
 * decision, a failed merge attempt) must need a fresh confirmation, or an old
 * token would silently authorise a merge nobody looked at (M14 review fix).
 */
export function pilotConfirmationToken(record, pilot) {
  const latestQa = pilot.qaRuns.at(-1) ?? null
  const facts = [
    record.projectId, record.commonDir, record.baseBranch, record.verifyCommand ?? '',
    // Origin mode merges through this remote's host: switching either needs a new confirmation.
    syncModeOf(record), remoteNameOf(record),
    pilot.id, pilot.phase, pilot.branch, pilot.worktree,
    pilot.reviews.length, pilot.decisions.length, pilot.qaRuns.length,
    latestQa?.commit ?? null, latestQa?.verdict ?? null, latestQa?.at ?? null,
    pilot.lastMerge?.at ?? null,
  ]
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
}

export function expectPhase(row, phases, step) {
  if (!phases.includes(row.phase)) throw fail('pilot-wrong-phase', `Pilot is in ${row.phase}; ${step} requires ${phases.join(' or ')}.`)
}

function change(row, phase, actor, text, at, patch = {}) {
  return { ...row, ...patch, phase, updatedAt: at, history: [...row.history, { phase, actor, text, at }] }
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw fail('pilot-gate-unmet', `${label} is required.`)
  return value
}

export function applyAsk(row, { id, question }, at) {
  expectPhase(row, ['spec'], 'asking a question')
  return change(row, 'asking', 'agent', required(question, 'Question'), at, { pendingQuestion: { id: id ?? `question-${row.history.length}`, question, askedAt: at, answer: null, answeredAt: null } })
}

export function applyAnswer(row, { text }, at) {
  expectPhase(row, ['asking'], 'answering the question')
  if (!row.pendingQuestion) throw fail('pilot-gate-unmet', 'Pilot has no pending question to answer.')
  return change(row, 'spec', 'human', required(text, 'Answer'), at, { pendingQuestion: { ...row.pendingQuestion, answer: text, answeredAt: at } })
}

export function applySubmitSpec(row, { spec }, at) {
  expectPhase(row, ['spec'], 'submitting the spec')
  return change(row, 'planning', 'agent', 'Spec drafted', at, { draftSpec: required(spec, 'Spec') })
}

export function applySubmitPlan(row, { spec, plan, summary = null }, at) {
  expectPhase(row, ['planning'], 'submitting the plan')
  const nextSpec = spec ?? row.draftSpec
  const number = (row.revisions.at(-1)?.number ?? 0) + 1
  const revision = { number, spec: required(nextSpec, 'Spec'), plan: required(plan, 'Plan'), summary, at }
  return change(row, 'awaiting_approval', 'agent', `Submitted revision ${number}`, at, { draftSpec: nextSpec, revisions: [...row.revisions, revision] })
}

function decide(row, gate, { revision = null, decision, text = null }, at, approved, changes) {
  if (!['approve', 'changes'].includes(decision)) throw fail('pilot-gate-unmet', 'Choose approve or changes.')
  if (decision === 'changes') required(text, 'Requested changes')
  return change(row, decision === 'approve' ? approved : changes, 'human', text ?? `Approved ${gate}`, at, {
    decisions: [...row.decisions, { gate, revision, decision, text, at }],
  })
}

export function applyPlanDecision(row, input, at) {
  expectPhase(row, ['awaiting_approval'], 'deciding on the plan')
  const latest = row.revisions.at(-1)?.number
  if (!Number.isInteger(latest) || input.revision !== latest) throw fail('pilot-stale-revision', 'Decide on the latest revision.')
  return decide(row, 'plan', input, at, 'implementing', 'planning')
}

export function applyTaskDone(row, { taskId, note, commit = null }, at) {
  expectPhase(row, ['implementing'], 'marking a task done')
  if (!row.taskIds.includes(taskId)) throw fail('pilot-gate-unmet', `${taskId} is not in this pilot.`)
  return change(row, 'implementing', 'agent', `${taskId}: ${required(note, 'Task note')}`, at, {
    taskProgress: { ...row.taskProgress, [taskId]: { done: true, note, commit, at } },
  })
}

export function applyFinishImplementation(row, { summary }, at) {
  expectPhase(row, ['implementing'], 'finishing implementation')
  const missing = row.taskIds.filter(id => row.taskProgress[id]?.done !== true)
  if (missing.length) throw fail('pilot-gate-unmet', `Mark these tasks done first: ${missing.join(', ')}.`)
  return change(row, 'local_review', 'agent', required(summary, 'Implementation summary'), at)
}

export function applyRecordReview(row, { commit, verdict, summary, deferredMinors = [] }, at) {
  expectPhase(row, ['local_review'], 'recording code review')
  if (!['clean', 'changes'].includes(verdict)) throw fail('pilot-gate-unmet', 'Choose clean or changes.')
  return change(row, verdict === 'clean' ? 'qa' : 'implementing', 'agent', required(summary, 'Review summary'), at, {
    reviews: [...row.reviews, { commit: required(commit, 'Reviewed commit'), verdict, summary, deferredMinors, at }],
  })
}

export function applyStartBlindQa(row, { commit, subagentSessionId = null }, at) {
  expectPhase(row, ['qa'], 'starting blind QA')
  if (row.reviews.at(-1)?.commit !== commit) throw fail('pilot-gate-unmet', 'Blind QA must test the reviewed commit.')
  return change(row, 'qa', 'agent', 'Started blind QA', at, { qaRuns: [...row.qaRuns, { commit, subagentSessionId, verdict: 'pending', summary: null, reportIds: [], at }] })
}

export function applyRecordQa(row, { commit, verdict, summary, reports = [] }, at) {
  expectPhase(row, ['qa'], 'recording QA')
  if (!['approve', 'reject'].includes(verdict)) throw fail('pilot-gate-unmet', 'Choose approve or reject.')
  if (row.reviews.at(-1)?.commit !== commit) throw fail('pilot-gate-unmet', 'QA must test the reviewed commit.')
  // An outcome belongs to a blind-QA run this pilot actually started, so a
  // verdict can never be recorded for a commit nobody was sent to test.
  const pending = row.qaRuns.at(-1)
  if (!pending || pending.commit !== commit || pending.verdict !== 'pending') {
    throw fail('pilot-gate-unmet', `Start blind QA on ${commit} before recording its outcome.`)
  }
  const onCommit = row.taskIds.map(id => reports.find(report =>
    report.taskId === id && report.latest === true && report.commit === commit
    && (!row.sessionId || !report.author || report.author !== row.sessionId)))
  const missing = row.taskIds.filter((_, index) => onCommit[index]?.verdict !== 'pass')
  if (verdict === 'approve' && missing.length) throw fail('pilot-gate-unmet', `Missing passing QA on ${commit}: ${missing.join(', ')}.`)
  const run = { commit, verdict, summary: required(summary, 'QA summary'), subagentSessionId: pending.subagentSessionId, reportIds: onCommit.filter(Boolean).map(report => report.id), at }
  return change(row, verdict === 'approve' ? 'awaiting_review' : 'implementing', 'agent', summary, at, { qaRuns: [...row.qaRuns.slice(0, -1), run] })
}

export function applyReviewDecision(row, input, at) {
  expectPhase(row, ['awaiting_review'], 'deciding on final review')
  const revision = input?.revision === undefined || input?.revision === null
    ? null
    : (Number.isInteger(input.revision) && input.revision > 0 ? input.revision : null)
  if (input?.revision !== undefined && input?.revision !== null && revision === null) {
    throw fail('pilot-gate-unmet', 'Review revision must be null or a positive integer.')
  }
  return decide(row, 'review', { ...input, revision }, at, 'merging', 'implementing')
}

export function applyMergeOutcome(row, { outcome, text, commit = null, detail = null, verificationPending }, at) {
  expectPhase(row, ['merging'], 'recording the merge outcome')
  if (!['merged', 'conflict', 'check-failed', 'blocked'].includes(outcome)) throw fail('pilot-gate-unmet', 'Invalid merge outcome.')
  const lastMerge = { outcome, text: required(text, 'Merge outcome'), commit, detail, at }
  if (verificationPending !== undefined) lastMerge.verificationPending = verificationPending
  return change(row, outcome === 'merged' ? 'done' : 'implementing', 'system', text, at, { lastMerge })
}

function suspend(row, phase, actor, text, at) {
  expectPhase(row, [...ACTIVE_PILOT_PHASES].filter(value => value !== 'paused' && value !== 'blocked'), phase === 'paused' ? 'pausing' : 'blocking')
  return change(row, phase, actor, text, at, { resumePhase: row.phase, blockerReason: phase === 'blocked' ? text : null })
}

export const applyPause = (row, _input, at) => suspend(row, 'paused', 'human', 'Pilot paused', at)
export const applyBlock = (row, { reason }, at) => suspend(row, 'blocked', 'agent', required(reason, 'Block reason'), at)

export function applyResume(row, _input, at) {
  expectPhase(row, ['paused', 'blocked'], 'resuming')
  if (!isPilotActive({ phase: row.resumePhase }) || ['blocked', 'paused'].includes(row.resumePhase)) throw fail('pilot-gate-unmet', 'Pilot has no valid phase to resume.')
  return change(row, row.resumePhase, 'human', 'Pilot resumed', at, { resumePhase: null, blockerReason: null })
}

export function applyAbort(row, _input, at) {
  expectPhase(row, [...ACTIVE_PILOT_PHASES], 'aborting')
  return change(row, 'aborted', 'human', 'Pilot aborted', at, { resumePhase: null, blockerReason: null })
}

/** What a pilot's teardown touches, in the order it reports them. */
export const CLEANUP_ITEMS = ['worktree', 'branch', 'session']
const CLEANUP_WORDS = {
  worktree: { removed: 'worktree removed', kept: 'worktree kept', absent: 'no worktree' },
  branch: { removed: 'branch deleted', kept: 'branch kept', absent: 'no branch' },
  session: { removed: 'session archived', kept: 'session kept', absent: 'no session' },
}

export const cleanupKept = cleanup => CLEANUP_ITEMS.filter(name => cleanup?.[name]?.state === 'kept')

export function cleanupSummary(cleanup) {
  return `Cleanup: ${CLEANUP_ITEMS.map(name => CLEANUP_WORDS[name][cleanup?.[name]?.state] ?? `${name} unknown`).join(', ')}`
}

/** Record the teardown of a merged pilot. The phase stays `done`. */
export function applyCleanup(row, { worktree, branch, session }, at, actor = 'system') {
  expectPhase(row, ['done'], 'recording cleanup')
  const cleanup = { worktree, branch, session, at, dismissedAt: null }
  return change(row, 'done', actor, cleanupSummary(cleanup), at, { cleanup })
}

/** Retry and dismiss apply only to a done pilot that kept something not yet dismissed. */
export function expectCleanupNeeded(row) {
  expectPhase(row, ['done'], 'cleaning up')
  if (!row.cleanup || (row.cleanup.dismissedAt ?? null) !== null || cleanupKept(row.cleanup).length === 0) {
    throw fail('pilot-cleanup-not-needed', 'This pilot has nothing left to clean up.')
  }
}

export function applyCleanupDismiss(row, _input, at) {
  expectCleanupNeeded(row)
  return change(row, 'done', 'human', `Dismissed cleanup of: ${cleanupKept(row.cleanup).join(', ')}`, at, {
    cleanup: { ...row.cleanup, dismissedAt: at },
  })
}
