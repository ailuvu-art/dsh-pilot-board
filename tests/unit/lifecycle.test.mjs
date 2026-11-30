import test from 'node:test'
import assert from 'node:assert/strict'
import { releaseCauseForTurnEnd, feedbackMessage, createFeedbackDelivery, wireLifecycle, createSessionsPort, createTurnTracker } from '../../src/core/lifecycle.mjs'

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

test('turn tracker: busy between turn/start and turn/end', () => {
  const tracker = createTurnTracker()
  const session = { header: { id: 'S1' } }
  assert.equal(tracker.isBusy('S1'), false)
  tracker.onEvent(session, { type: 'turn/start', data: {} })
  assert.equal(tracker.isBusy('S1'), true)
  tracker.onEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal(tracker.isBusy('S1'), false)
})

test('wireLifecycle feeds session events to the tracker even without auto-release', () => {
  const handlers = {}
  const ctx = { on: (name, fn) => { handlers[name] = fn } }
  const tracker = createTurnTracker()
  wireLifecycle(ctx, { service: { releaseSession: async () => 0 }, config: { autoReleaseOnError: false }, log: () => {}, tracker })
  handlers['session/event']({ header: { id: 'S1' } }, { type: 'turn/start', data: {} })
  assert.equal(tracker.isBusy('S1'), true)
})

test('sessions port: create in the workspace of the repo root, cd through workingDirectory', async () => {
  const calls = []
  const agent = { id: 'S-new' }
  const ctx = {
    get: (name) => ({
      sessionController: {
        create: async (request) => { calls.push(['create', request]); return { sessionId: 'S-new' } },
        resolveAgent: async (id) => { calls.push(['resolve', id]); return { agent } },
      },
      workspaceRegistry: {
        archivedSessionIds: ['S-old'],
        create: async (dir) => { calls.push(['workspace', dir]); return { id: 'W1' } },
      },
      workingDirectory: { set: async (a, dir) => { calls.push(['cd', a.id, dir]); return dir } },
    })[name],
  }
  const port = createSessionsPort(ctx, { tracker: createTurnTracker(), deliver: async () => ({ ok: true }), cwdOf: async () => '/repo' })
  assert.equal(port.available(), true)
  assert.equal(await port.create('/repo'), 'S-new')
  await port.setCwd('S-new', '/repo-worktrees/m1-1')
  assert.deepEqual(calls, [
    ['workspace', '/repo'], ['create', { workspaceId: 'W1' }], ['resolve', 'S-new'], ['cd', 'S-new', '/repo-worktrees/m1-1'],
  ])
  assert.equal(port.isArchived('S-old'), true)
  assert.equal(port.isArchived('S-new'), false)
})

test('sessions port: unavailable without sessionController', () => {
  const port = createSessionsPort({ get: () => undefined }, { tracker: createTurnTracker(), deliver: async () => ({ ok: true }), cwdOf: async () => undefined })
  assert.equal(port.available(), false)
})

test('sessions port: unavailable without workingDirectory.set (a start would orphan the session)', () => {
  const services = { sessionController: { create: async () => ({ sessionId: 'S' }), resolveAgent: async () => ({ agent: {} }) } }
  const port = createSessionsPort({ get: n => services[n] }, { tracker: createTurnTracker(), deliver: async () => ({ ok: true }), cwdOf: async () => undefined })
  assert.equal(port.available(), false)
  services.workingDirectory = { get: () => '/x' }
  assert.equal(port.available(), false)
  services.workingDirectory.set = async (a, dir) => dir
  assert.equal(port.available(), true)
})
