import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const PILOT_PHASES = /** @type {const} */ ([
  'spec',
  'asking',
  'planning',
  'awaiting_approval',
  'implementing',
  'local_review',
  'qa',
  'awaiting_review',
  'merging',
  'paused',
  'blocked',
  'done',
  'aborted',
])

export function pilotRowSchema(z) {
  const question = z.object({
    id: z.string(),
    question: z.string(),
    askedAt: z.number().int(),
    answer: z.string().nullable(),
    answeredAt: z.number().int().nullable(),
  })
  const revision = z.object({
    number: z.number().int().positive(),
    spec: z.string(),
    plan: z.string(),
    summary: z.string().nullable(),
    at: z.number().int(),
  })
  const review = z.object({
    commit: z.string(),
    verdict: z.enum(['clean', 'changes']),
    summary: z.string(),
    deferredMinors: z.array(z.string()),
    at: z.number().int(),
  })
  const qaRun = z.object({
    commit: z.string(),
    subagentSessionId: z.string().nullable(),
    verdict: z.enum(['pending', 'approve', 'reject']),
    summary: z.string().nullable(),
    reportIds: z.array(z.string()),
    at: z.number().int(),
  })
  const decision = z.object({
    gate: z.enum(['plan', 'review']),
    revision: z.number().int().positive().nullable(),
    decision: z.enum(['approve', 'changes']),
    text: z.string().nullable(),
    at: z.number().int(),
  })
  const taskEntry = z.object({
    done: z.boolean(),
    note: z.string().nullable(),
    commit: z.string().nullable(),
    at: z.number().int(),
  })
  const mergeOutcome = z.object({
    outcome: z.enum(['merged', 'conflict', 'check-failed', 'blocked']),
    text: z.string(),
    commit: z.string().nullable(),
    detail: z.string().nullable(),
    verificationPending: z.boolean().optional(),
    at: z.number().int(),
  })
  const historyEntry = z.object({
    phase: z.enum(PILOT_PHASES),
    actor: z.enum(['agent', 'human', 'system']),
    text: z.string(),
    at: z.number().int(),
  })
  const cleanupState = z.enum(['removed', 'kept', 'absent'])
  const cleanupRecord = z.object({
    worktree: z.object({ state: cleanupState, path: z.string().nullable(), message: z.string().optional() }),
    branch: z.object({ state: cleanupState, name: z.string(), message: z.string().optional() }),
    session: z.object({ state: cleanupState, id: z.string(), message: z.string().optional() }),
    at: z.number().int(),
    dismissedAt: z.number().int().nullable(),
  })
  return z.object({
    id: z.string(),
    projectId: z.string(),
    milestoneId: z.string(),
    milestoneTitle: z.string(),
    taskIds: z.array(z.string()),
    sessionId: z.string(),
    goalId: z.string().nullable(),
    branch: z.string(),
    worktree: z.string(),
    phase: z.enum(PILOT_PHASES),
    resumePhase: z.enum(PILOT_PHASES).nullable(),
    blockerReason: z.string().nullable(),
    draftSpec: z.string().nullable(),
    pendingQuestion: question.nullable(),
    revisions: z.array(revision),
    reviews: z.array(review),
    qaRuns: z.array(qaRun),
    decisions: z.array(decision),
    taskProgress: z.record(z.string(), taskEntry),
    lastMerge: mergeOutcome.nullable(),
    cleanup: cleanupRecord.nullable().optional(),
    superpowers: z.boolean(),
    history: z.array(historyEntry),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
}

export function pilotRowParser() {
  try {
    const zod = require('zod')
    const schema = pilotRowSchema(zod.z ?? zod)
    return row => schema.parse(row)
  } catch {
    return undefined
  }
}
