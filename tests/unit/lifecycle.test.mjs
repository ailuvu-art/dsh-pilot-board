import test from 'node:test'
import assert from 'node:assert/strict'
import { releaseCauseForTurnEnd, feedbackMessage, createFeedbackDelivery, wireLifecycle } from '../../src/lifecycle.mjs'

const turnEnd = reason => ({ type: 'turn/end', data: { turn: 1, reason } })

test('only error turn ends release', () => {
  assert.match(releaseCauseForTurnEnd(turnEnd({ kind: 'error', error: { message: 'boom' } })), /boom/)
  for (const r of [{ kind: 'completed' }, { kind: 'aborted', reason: { kind: 'user' } }, { kind: 'aborted', reason: { kind: 'x' } }, { kind: 'interrupted' }, { kind: 'forked' }, { kind: 'blocked' }]) {
    assert.equal(releaseCauseForTurnEnd(turnEnd(r)), null, r.kind)
  }
  assert.equal(releaseCauseForTurnEnd({ type: 'message' }), null)
})

test('feedback message matches SPEC §7', () => {
  assert.equal(feedbackMessage({ id: 'M1.2', title: 'Database schema' }, 'fix it'),
    '[Roadmap review] Feedback on M1.2 "Database schema":\nfix it\nAddress it, then call roadmap_submit again.')
})

test('delivery: no controller, archived, not found, ok', async () => {
  const log = () => {}
  assert.deepEqual(await createFeedbackDelivery({ get: () => undefined }, log)('s', 'm'), { ok: false, code: 'no-session-controller' })
  const sent = []
  const services = {
    sessionController: { resolveAgent: async id => id === 'gone' ? { error: { code: 'session/not-found' } } : { agent: { followup: m => sent.push(m) } } },
    workspaceRegistry: { archivedSessionIds: ['arch'] },
  }
  const deliver = createFeedbackDelivery({ get: n => services[n] }, log)
  assert.deepEqual(await deliver('arch', 'm'), { ok: false, code: 'session-archived' })
  assert.deepEqual(await deliver('gone', 'm'), { ok: false, code: 'session/not-found' })
  assert.deepEqual(await deliver('live', 'hello'), { ok: true })
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].content, [{ type: 'text', text: 'hello' }])
  assert.deepEqual(sent[0].source, { kind: 'user' })
})

test('wireLifecycle releases on error turn and archive', async () => {
  const handlers = {}
  const calls = []
  const ctx = { on: (name, fn) => { handlers[name] = fn } }
  const service = { releaseSession: async (id, cause) => { calls.push([id, cause]); return 1 } }
  wireLifecycle(ctx, { service, config: { autoReleaseOnError: true }, log: () => {} })
  handlers['session/event']({ header: { id: 's1' } }, turnEnd({ kind: 'error', error: { message: 'x' } }))
  handlers['session/event']({ header: { id: 's2' } }, turnEnd({ kind: 'completed' }))
  handlers['workspace/session-archived']({ sessionId: 's3' })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(calls.map(c => c[0]), ['s1', 's3'])
})
