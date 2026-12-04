import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as m from '../../src/features/pilot/model.mjs'
import { errors } from '../../src/features/pilot/errors.mjs'
import { pilotRowParser } from '../../src/features/pilot/schema.mjs'

const items = {
  worktree: { state: 'kept', path: '/wt', message: 'contains untracked files' },
  branch: { state: 'removed', name: 'pilot/m1' },
  session: { state: 'removed', id: 's1' },
}
const doneRow = () => ({ id: 'p1', phase: 'done', history: [], cleanup: null })

test('the error code is a 409', () => {
  assert.equal(errors['pilot-cleanup-not-needed'], 409)
})

test('applyCleanup records items on a done pilot without changing its phase', () => {
  const row = m.applyCleanup(doneRow(), items, 50)
  assert.equal(row.phase, 'done')
  assert.deepEqual(row.cleanup, { ...items, at: 50, dismissedAt: null })
  assert.deepEqual(row.history.at(-1), { phase: 'done', actor: 'system', text: 'Cleanup: worktree kept, branch deleted, session archived', at: 50 })
  assert.deepEqual(m.cleanupKept(row.cleanup), ['worktree'])
})

test('applyCleanup is refused outside done', () => {
  for (const phase of ['implementing', 'merging', 'aborted']) {
    assert.throws(() => m.applyCleanup({ ...doneRow(), phase }, items, 1), { code: 'pilot-wrong-phase' })
  }
})

test('dismiss marks the record and needs something kept', () => {
  const recorded = m.applyCleanup(doneRow(), items, 50)
  const dismissed = m.applyCleanupDismiss(recorded, {}, 60)
  assert.equal(dismissed.cleanup.dismissedAt, 60)
  assert.equal(dismissed.phase, 'done')
  assert.throws(() => m.applyCleanupDismiss(dismissed, {}, 70), { code: 'pilot-cleanup-not-needed' })
  const clean = m.applyCleanup(doneRow(), { ...items, worktree: { state: 'removed', path: '/wt' } }, 50)
  assert.throws(() => m.expectCleanupNeeded(clean), { code: 'pilot-cleanup-not-needed' })
  assert.throws(() => m.expectCleanupNeeded(doneRow()), { code: 'pilot-cleanup-not-needed' })
  assert.throws(() => m.expectCleanupNeeded({ ...recorded, phase: 'aborted' }), { code: 'pilot-wrong-phase' })
})

test('the stored row accepts a cleanup record, and old rows without one', { skip: pilotRowParser() === undefined }, () => {
  const parse = pilotRowParser()
  const base = {
    id: 'p1', projectId: 'proj', milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1'], sessionId: 's1', goalId: null,
    branch: 'pilot/m1', worktree: '/wt', phase: 'done', resumePhase: null, blockerReason: null, draftSpec: null, pendingQuestion: null,
    revisions: [], reviews: [], qaRuns: [], decisions: [], taskProgress: {}, lastMerge: null, superpowers: false, history: [], createdAt: 1, updatedAt: 1,
  }
  assert.equal(parse(base).cleanup, undefined)
  assert.deepEqual(parse({ ...base, cleanup: { ...items, at: 2, dismissedAt: null } }).cleanup, { ...items, at: 2, dismissedAt: null })
})
