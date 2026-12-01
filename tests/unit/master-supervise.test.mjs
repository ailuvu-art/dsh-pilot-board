/** Unit: master_message_session / master_stop_session reach only this project's activity trees (M10.4). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

const VIEW = {
  milestones: [{
    id: 'M1',
    tasks: [
      { id: 'M1.1', status: 'in_progress', claim: { sessionId: 'w1' } },
      { id: 'M1.2', status: 'done', claim: { sessionId: 'old' } },
      { id: 'M1.3', status: 'todo', claim: null },
    ],
  }],
}
const TREES = {
  w1: { sessionId: 'w1', children: [{ sessionId: 'c1', children: [] }, { sessionId: 'm1', children: [] }] },
  old: { sessionId: 'old', children: [] },
}

function fixture({ deliver, isBusy, cancel } = {}) {
  const delivered = []
  const cancelled = []
  const sessions = {
    available: () => true, create: async () => 'm1',
    deliver: deliver ?? (async (id, text) => { delivered.push({ id, text }); return { ok: true } }),
    isArchived: () => false, exists: async () => true, selectModel: async () => {},
    ...(isBusy ? { isBusy } : {}),
    cancel: cancel ?? (async (id) => { cancelled.push(id) }),
  }
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 5,
    ports: { sessions, activityOf: id => TREES[id] ?? null },
    port: { rootOf: () => '/repo', projectForCwd: async () => 'p1', readView: async () => VIEW, serialize: (_p, fn) => fn(), republish: () => {} },
  })
  return { master, delivered, cancelled }
}
const caller = { sessionId: 'm1', cwd: '/repo' }

test('message and stop reach only sessions in the project activity tree', async () => {
  const f = fixture()
  await f.master.open('p1')
  assert.match(await f.master.message(caller, { sessionId: 'c1', text: ' status? ' }), /^Delivered to c1\./)
  assert.deepEqual(f.delivered.at(-1), { id: 'c1', text: '[Roadmap master] status?' })
  assert.match(await f.master.stop(caller, { sessionId: 'w1' }), /^Stopped the running turn of w1/)
  assert.deepEqual(f.cancelled, ['w1'])
  for (const sessionId of ['stranger', 'old', undefined]) {
    await assert.rejects(f.master.message(caller, { sessionId, text: 'x' }), { code: 'session-not-supervisable' })
    await assert.rejects(f.master.stop(caller, { sessionId }), { code: 'session-not-supervisable' })
  }
  assert.deepEqual(f.cancelled, ['w1'])
})

test('the Master itself is never a target, even when it appears in a tree', async () => {
  const f = fixture()
  await f.master.open('p1')
  const before = f.delivered.length
  await assert.rejects(f.master.stop(caller, { sessionId: 'm1' }), { code: 'session-not-supervisable' })
  await assert.rejects(f.master.message(caller, { sessionId: 'm1', text: 'x' }), { code: 'session-not-supervisable' })
  assert.deepEqual(f.cancelled, [])
  assert.equal(f.delivered.length, before)
})

test('only the Master may supervise; blank text is refused; a failed delivery is reported', async () => {
  const f = fixture()
  await f.master.open('p1')
  await assert.rejects(f.master.message({ sessionId: 'w1', cwd: '/repo' }, { sessionId: 'c1', text: 'x' }), { code: 'not-master' })
  await assert.rejects(f.master.stop({ sessionId: 'w1', cwd: '/repo' }, { sessionId: 'c1' }), { code: 'not-master' })
  await assert.rejects(f.master.message(caller, { sessionId: 'c1', text: '  ' }), { code: 'invalid-master-message' })
  f.master.__ports.sessions.deliver = async () => ({ ok: false, code: 'session-busy' })
  assert.equal(await f.master.message(caller, { sessionId: 'c1', text: 'hi' }), 'Not delivered to c1: session-busy.')
})

test('stop reports what the tracker saw instead of claiming a stop that did not happen', async () => {
  const f = fixture({ isBusy: () => false })
  await f.master.open('p1')
  assert.equal(await f.master.stop(caller, { sessionId: 'w1' }), 'Asked w1 to stop; it did not look busy.')
  assert.deepEqual(f.cancelled, ['w1'], 'an idle-looking target is still asked to stop')
})

test('stop answers a vanished target and an unavailable sessions port with coded results', async () => {
  const f = fixture({ cancel: async () => { throw Object.assign(new Error('gone'), { code: 'session/not-found' }) } })
  await f.master.open('p1')
  assert.equal(await f.master.stop(caller, { sessionId: 'w1' }), 'Nothing to stop: w1 has no running turn (not loaded).')

  const g = fixture()
  await g.master.open('p1')
  delete g.master.__ports.sessions.cancel
  await assert.rejects(g.master.stop(caller, { sessionId: 'w1' }), { code: 'master-unavailable' })
  g.master.__ports.sessions.cancel = async () => {}
  g.master.__ports.sessions.available = () => false
  await assert.rejects(g.master.stop(caller, { sessionId: 'w1' }), { code: 'master-unavailable' })
  assert.deepEqual(g.cancelled, [])
})

test('stop on a sub-agent session that its parent owns answers with a coded result', async () => {
  const f = fixture({ cancel: async () => { throw Object.assign(new Error('owned by subagent routing'), { code: 'session/agent-busy' }) } })
  await f.master.open('p1')
  assert.equal(await f.master.stop(caller, { sessionId: 'c1' }), 'Not stopped: c1 is a sub-agent session owned by its parent; stop the parent session instead.')
})
