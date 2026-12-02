/**
 * Manual completion (spec 2026-12-02-mark-task-done-design): a human-only
 * ledger transition from unclaimed To Do to Done, with no claim, review, or
 * merge. Replay keeps the event; agents can never write it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyCommand, fold } from '../../src/core/ledger.mjs'
import { refuseDroppedMilestone } from '../../src/features/manual-completion/guard.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'

let clock = 1_000
const at = () => clock++
const cmd = (kind, actor, taskId = 'M1.1', extra = {}) => ({ kind, actor, taskId, at: at(), ...extra })
const ctx = () => ({ taskExists: () => true, dependsOf: () => [] })

/** Apply commands in order; returns the events. */
function ledger(commands, context = ctx()) {
  const events = []
  for (const command of commands) events.push(applyCommand(events, command, context))
  return events
}

function throwsCode(fn, code) {
  assert.throws(fn, error => error instanceof RoadmapError && error.code === code)
}

test('a human marks an unclaimed To Do task done', () => {
  const events = ledger([cmd('mark-done', 'human')])
  const state = fold(events).get('M1.1')
  assert.equal(state.status, 'done')
  assert.equal(state.claim, null)
  assert.deepEqual(state.events.map(event => event.kind), ['mark-done'])
  assert.equal(state.events[0].actor, 'human')
  assert.equal(state.events[0].sessionId, undefined, 'manual completion invents no claimant')
})

test('manual completion never starts from a claim, review, or done state', () => {
  const claimed = ledger([cmd('claim', 'agent', 'M1.1', { sessionId: 'agent-1' })])
  throwsCode(() => applyCommand(claimed, cmd('mark-done', 'human')), 'invalid-transition')

  const reviewed = ledger([
    cmd('claim', 'agent', 'M1.1', { sessionId: 'agent-1' }),
    cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'ready' }),
  ])
  throwsCode(() => applyCommand(reviewed, cmd('mark-done', 'human')), 'invalid-transition')

  const done = ledger([
    cmd('claim', 'agent', 'M1.1', { sessionId: 'agent-1' }),
    cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'ready' }),
    cmd('approve', 'human'),
  ])
  throwsCode(() => applyCommand(done, cmd('mark-done', 'human')), 'invalid-transition')
})

test('agents and the system can never mark a task done', () => {
  throwsCode(() => ledger([cmd('mark-done', 'agent', 'M1.1', { sessionId: 'agent-1' })]), 'invalid-transition')
  throwsCode(() => ledger([cmd('mark-done', 'system')]), 'invalid-transition')
})

test('repeated completion is refused and the first event survives replay', () => {
  const events = ledger([cmd('mark-done', 'human')])
  throwsCode(() => applyCommand(events, cmd('mark-done', 'human')), 'invalid-transition')
  assert.equal(fold(events).get('M1.1').status, 'done')
  assert.equal(events.length, 1)
})

test('a manual completion reopens like an approved task', () => {
  const events = ledger([cmd('mark-done', 'human'), cmd('reopen', 'human')])
  const state = fold(events).get('M1.1')
  assert.equal(state.status, 'todo')
  assert.equal(state.claim, null)
  assert.deepEqual(state.events.map(event => event.kind), ['mark-done', 'reopen'])
})

test('a hand-written agent mark-done event does not change the state', () => {
  const event = { seq: 1, taskId: 'M1.1', kind: 'mark-done', actor: 'agent', sessionId: 'agent-1', at: at() }
  assert.equal(fold([event]).get('M1.1').status, 'todo')
  assert.deepEqual(fold([event]).get('M1.1').events.map(item => item.kind), ['mark-done'])
})

test('the roadmap guard refuses a dropped milestone and ignores unknown or unknown-shape tasks', () => {
  const index = new Map([['M1.1', { milestoneId: 'M1' }], ['M2.1', { milestoneId: 'M2' }]])
  const milestones = [{ id: 'M1', dropped: null }, { id: 'M2', dropped: { date: '2026-12-01', reason: 'later' } }]
  assert.deepEqual(refuseDroppedMilestone({ milestones, index }, 'M1.1'), { ok: true, milestoneId: null })
  assert.deepEqual(refuseDroppedMilestone({ milestones, index }, 'M2.1'), { ok: false, milestoneId: 'M2' })
  // The ledger owns "unknown task"; the guard does not invent a second refusal.
  assert.deepEqual(refuseDroppedMilestone({ milestones, index }, 'NOPE'), { ok: true, milestoneId: null })
  assert.deepEqual(refuseDroppedMilestone({}, 'M1.1'), { ok: true, milestoneId: null })
})
