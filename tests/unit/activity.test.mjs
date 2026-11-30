/**
 * Agent activity on task cards (spec 2026-11-26-start-and-activity §2):
 * the in-memory tracker, its rebuild from sessionQuery, and the view layer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createActivityTracker, decorateView, foldActivity, withActivity } from '../../src/features/activity/service.mjs'

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const header = (id, extra = {}) => ({ id, createdAt: 1, isSeeded: false, ...extra })
const childHeader = (id, parent, createdAt = 2) => header(id, { parentSession: parent, origin: 'subagent', createdAt })
const session = (h) => ({ header: h })
const ev = (type, data = {}) => ({ type, data })
const model = (provider, name, reasoningEffort) => ev('model/selection', reasoningEffort === undefined ? { provider, model: name } : { provider, model: name, reasoningEffort })
const preset = (agentPreset) => ev('agent-preset/selected', { agentPreset })
const descriptor = (label) => ev('subagent/descriptor', { version: 3, mode: 'continuable', provider: 'spawn', label })
const turnStart = () => ev('turn/start', { turn: 1 })
const turnEnd = () => ev('turn/end', { turn: 1, reason: { kind: 'completed' } })

/**
 * A sessionQuery double: `records` are SessionRecords, `logs` the raw events
 * per session id. `inspectSession` hands the read a Session-like object.
 */
function fakeQuery(records, logs, { inspect = true } = {}) {
  const calls = { filter: 0, read: [] }
  const query = {
    calls,
    async filterSessions(filters) {
      calls.filter += 1
      assert.deepEqual(filters, [])
      return records.map(record => structuredClone(record))
    },
    async readSession(id) {
      calls.read.push(id)
      if (!(id in logs)) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      return { session: records.find(r => r.header.id === id)?.header, inheritedEventCount: 0, events: logs[id] }
    },
  }
  if (inspect) {
    query.inspectSession = async (id, read) => {
      calls.read.push(id)
      if (!(id in logs)) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      return read({ header: records.find(r => r.header.id === id)?.header, snapshotEvents: () => logs[id] })
    }
  }
  return query
}

const record = (h, live = false) => ({ header: h, live, persisted: true })

/* ── foldActivity ─────────────────────────────────────────────────────────── */

test('foldActivity keeps the latest model, effort, preset and label, and the open turn', () => {
  assert.deepEqual(foldActivity([]), { working: false })
  const folded = foldActivity([
    model('anthropic', 'claude', 'high'), preset('default'), descriptor('impl-3'),
    turnStart(), turnEnd(), model('deepseek', 'v4'), preset('code'), turnStart(),
  ])
  assert.deepEqual(folded, { provider: 'deepseek', model: 'v4', preset: 'code', label: 'impl-3', working: true })
  assert.equal(foldActivity([turnStart(), turnEnd()]).working, false)
  // Malformed payloads are skipped, never thrown on.
  assert.deepEqual(foldActivity([ev('model/selection', null), ev('agent-preset/selected', { agentPreset: 7 }), null, { type: 'turn/start' }]), { working: true })
})

/* ── live tracking ────────────────────────────────────────────────────────── */

test('a claimant session folds live events into a working/idle root row named main', () => {
  const tracker = createActivityTracker()
  const root = session(header('S1'))
  assert.deepEqual(tracker.activityOf('S1'), { sessionId: 'S1', name: 'main', state: 'idle', children: [] })
  tracker.onEvent(root, model('anthropic', 'claude', 'high'))
  tracker.onEvent(root, preset('default'))
  tracker.onEvent(root, turnStart())
  assert.deepEqual(tracker.activityOf('S1'), {
    sessionId: 'S1', name: 'main', provider: 'anthropic', model: 'claude', effort: 'high', preset: 'default', state: 'working', children: [],
  })
  tracker.onEvent(root, turnEnd())
  assert.equal(tracker.activityOf('S1').state, 'idle')
})

test('sub-agents nest at any depth under the claimant, oldest first, named by their descriptor label', () => {
  const tracker = createActivityTracker()
  tracker.activityOf('S1')
  const review = session(childHeader('C2', 'S1', 5))
  const impl = session(childHeader('C1', 'S1', 3))
  const grand = session(childHeader('G1', 'C1', 4))
  tracker.onEvent(review, descriptor('review-2'))
  tracker.onEvent(impl, descriptor('impl-3'))
  tracker.onEvent(impl, model('anthropic', 'claude'))
  tracker.onEvent(impl, turnStart())
  tracker.onEvent(grand, turnStart())
  const tree = tracker.activityOf('S1')
  assert.deepEqual(tree.children.map(c => c.name), ['impl-3', 'review-2'])
  assert.deepEqual(tree.children[0], {
    sessionId: 'C1', name: 'impl-3', provider: 'anthropic', model: 'claude', state: 'working',
    children: [{ sessionId: 'G1', name: 'G1'.slice(0, 8), state: 'working', children: [] }],
  })
  assert.equal(tree.children[1].state, 'idle')
})

test('a session with a parentSession but no subagent origin is not a sub-agent', () => {
  const tracker = createActivityTracker()
  tracker.activityOf('S1')
  tracker.onEvent(session(header('F1', { parentSession: 'S1' })), turnStart())
  assert.deepEqual(tracker.activityOf('S1').children, [])
})

test('archived sub-agents and their descendants are hidden', () => {
  const archived = new Set()
  const tracker = createActivityTracker({ archived: () => archived })
  tracker.activityOf('S1')
  tracker.onEvent(session(childHeader('C1', 'S1')), descriptor('a'))
  tracker.onEvent(session(childHeader('C2', 'S1')), descriptor('b'))
  tracker.onEvent(session(childHeader('G1', 'C2')), descriptor('c'))
  archived.add('C2')
  assert.deepEqual(tracker.activityOf('S1').children.map(c => c.sessionId), ['C1'])
})

test('listeners hear changes of tracked sessions only', () => {
  const tracker = createActivityTracker()
  let changes = 0
  const off = tracker.subscribe(() => { changes += 1 })
  tracker.onEvent(session(header('X')), turnStart())
  assert.equal(changes, 0, 'an untracked top-level session is ignored')
  tracker.activityOf('S1')
  tracker.onEvent(session(header('S1')), turnStart())
  assert.equal(changes, 1)
  tracker.onEvent(session(header('S1')), ev('message/assistant', {}))
  assert.equal(changes, 1, 'an irrelevant event kind changes nothing')
  tracker.onEvent(session(header('S1')), turnStart())
  assert.equal(changes, 1, 'a repeated state is not a change')
  tracker.onEvent(session(childHeader('C1', 'S1')), descriptor('x'))
  assert.equal(changes, 2, 'a new sub-agent is a change')
  off()
  tracker.onEvent(session(header('S1')), turnEnd())
  assert.equal(changes, 2)
})

test('events without a session id or data are ignored without throwing', () => {
  const tracker = createActivityTracker()
  tracker.activityOf('S1')
  tracker.onEvent(undefined, turnStart())
  tracker.onEvent({ header: {} }, turnStart())
  tracker.onEvent({ header: { id: 'S1' } }, undefined)
  tracker.onEvent({ header: { id: 'S1' } }, { type: 'turn/end' })
  assert.equal(tracker.activityOf('S1').state, 'idle')
})

/* ── rebuild after restart ────────────────────────────────────────────────── */

function corpus() {
  const records = [
    record(header('S1', { agentPreset: 'default' }), true),
    record(childHeader('C1', 'S1', 3), true),
    record(childHeader('C2', 'S1', 5), false),
    record(childHeader('G1', 'C1', 4), true),
    record(header('OTHER'), true),
    record(childHeader('OC', 'OTHER'), true),
  ]
  const logs = {
    S1: [model('anthropic', 'claude', 'high'), turnStart()],
    C1: [preset('code'), descriptor('impl-3'), model('anthropic', 'claude'), turnStart(), turnEnd()],
    C2: [descriptor('review-2'), turnStart()],
    G1: [descriptor('probe'), turnStart()],
    OTHER: [], OC: [],
  }
  return { records, logs }
}

for (const inspect of [true, false]) {
  test(`the tree is rebuilt from sessionQuery on first view (${inspect ? 'inspectSession' : 'readSession'})`, async () => {
    const { records, logs } = corpus()
    const query = fakeQuery(records, logs, { inspect })
    const live = new Set(['S1', 'C1', 'G1'])
    const tracker = createActivityTracker({ query: () => query, isLive: id => live.has(id) })
    let changes = 0
    tracker.subscribe(() => { changes += 1 })
    // First view: nothing known yet, so the root row only.
    assert.deepEqual(tracker.activityOf('S1'), { sessionId: 'S1', name: 'main', state: 'idle', children: [] })
    await tracker.settled()
    assert.ok(changes >= 1, 'the rebuild announces its result')
    assert.deepEqual(tracker.activityOf('S1'), {
      sessionId: 'S1', name: 'main', provider: 'anthropic', model: 'claude', effort: 'high', preset: 'default', state: 'working',
      children: [
        {
          sessionId: 'C1', name: 'impl-3', provider: 'anthropic', model: 'claude', preset: 'code', state: 'idle',
          children: [{ sessionId: 'G1', name: 'probe', state: 'working', children: [] }],
        },
        // Not live: an open turn in the log is a crash leftover, so idle.
        { sessionId: 'C2', name: 'review-2', state: 'idle', children: [] },
      ],
    })
    assert.equal(query.calls.filter, 1)
    assert.deepEqual(query.calls.read.sort(), ['C1', 'C2', 'G1', 'S1'], 'only the claimant tree is read')
    tracker.activityOf('S1')
    await tracker.settled()
    assert.equal(query.calls.filter, 1, 'one rebuild per claimant')
  })
}

test('live events seen during a rebuild win over the stored log', async () => {
  const { records, logs } = corpus()
  let release
  const gate = new Promise(resolve => { release = resolve })
  const query = fakeQuery(records, logs)
  const read = query.inspectSession
  query.inspectSession = async (...args) => { await gate; return read(...args) }
  const tracker = createActivityTracker({ query: () => query, isLive: () => true })
  tracker.activityOf('S1')
  tracker.onEvent(session(header('S1')), turnEnd())
  tracker.onEvent(session(header('S1')), model('deepseek', 'v4'))
  release()
  await tracker.settled()
  const root = tracker.activityOf('S1')
  assert.equal(root.state, 'idle')
  assert.equal(root.model, 'v4')
  assert.equal(root.effort, undefined, 'the live selection replaces the effort too')
})

test('a sub-agent first seen live is filled in from its log', async () => {
  const query = fakeQuery([record(header('S1'), true), record(childHeader('C9', 'S1'), true)], {
    S1: [], C9: [descriptor('late'), model('anthropic', 'claude', 'low'), preset('code')],
  })
  const tracker = createActivityTracker({ query: () => query, isLive: () => true })
  tracker.activityOf('S1')
  await tracker.settled()
  // Its descriptor was appended before the session was published, so only turn/start arrives.
  query.inspectSession = async (id, read) => read({ snapshotEvents: () => [descriptor('new-one'), preset('minimal'), turnStart()] })
  tracker.onEvent(session(childHeader('C10', 'S1', 9)), turnStart())
  await tracker.settled()
  const child = tracker.activityOf('S1').children.find(c => c.sessionId === 'C10')
  assert.deepEqual(child, { sessionId: 'C10', name: 'new-one', preset: 'minimal', state: 'working', children: [] })
})

test('without sessionQuery the tree is live-only, and a later query still rebuilds', async () => {
  let query
  const tracker = createActivityTracker({ query: () => query, isLive: () => true })
  assert.equal(tracker.activityOf('S1').children.length, 0)
  await tracker.settled()
  const { records, logs } = corpus()
  query = fakeQuery(records, logs)
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children.length, 2)
})

test('a failing rebuild is logged, not thrown, and retried after a pause', async () => {
  const logs = []
  let clock = 0
  let fail = true
  const { records, logs: events } = corpus()
  const good = fakeQuery(records, events)
  const query = { ...good, async filterSessions(f) { if (fail) throw new Error('db down'); return good.filterSessions(f) } }
  const tracker = createActivityTracker({ query: () => query, log: m => logs.push(m), now: () => clock })
  tracker.activityOf('S1')
  await tracker.settled()
  assert.match(logs.join('\n'), /db down/)
  fail = false
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children.length, 0, 'no retry storm right after a failure')
  clock = 60_000
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children.length, 2)
})

test('a session that cannot be read keeps its live facts', async () => {
  const { records, logs } = corpus()
  delete logs.C2
  const errors = []
  const tracker = createActivityTracker({ query: () => fakeQuery(records, logs), isLive: () => true, log: m => errors.push(m) })
  tracker.activityOf('S1')
  await tracker.settled()
  const c2 = tracker.activityOf('S1').children.find(c => c.sessionId === 'C2')
  assert.deepEqual(c2, { sessionId: 'C2', name: 'C2', state: 'idle', children: [] })
})

/* ── the view layer ───────────────────────────────────────────────────────── */

function boardView() {
  const task = (id, status, claim = null) => ({ id, title: id, description: '', doneWhen: null, depends: [], status, claim, lastSummary: null, timeline: [] })
  const claim = (sessionId) => ({ sessionId, worktree: '/w', branch: 'b', at: 1 })
  return {
    v: 1, project: { projectId: 'p1' }, title: null, errors: [], updatedAt: 1,
    milestones: [{
      id: 'M1', title: 'M', description: '', progress: { done: 1, total: 5 },
      tasks: [task('T1', 'in_progress', claim('S1')), task('T2', 'blocked', claim('S2')), task('T3', 'review', claim('S3')), task('T4', 'done'), task('T5', 'todo')],
    }],
    removedTasks: [task('R1', 'in_progress', claim('S4'))],
  }
}

test('decorateView adds activity to every claimed task and null elsewhere, without mutating', () => {
  const view = boardView()
  const before = JSON.stringify(view)
  const out = decorateView(view, id => ({ sessionId: id, name: 'main', state: 'idle', children: [] }))
  assert.equal(JSON.stringify(view), before)
  assert.deepEqual(out.milestones[0].tasks.map(t => t.activity?.sessionId ?? null), ['S1', 'S2', 'S3', null, null])
  assert.equal(out.removedTasks[0].activity.sessionId, 'S4')
  assert.equal(decorateView(null, () => null), null)
})

function fakeService(view) {
  const subscribers = new Set()
  return {
    current: view,
    subscribers,
    view: () => view,
    refresh: async () => view,
    approve: async () => view,
    listProjects: () => [{ projectId: 'p1' }],
    subscribe(_id, fn) { subscribers.add(fn); return () => subscribers.delete(fn) },
  }
}

function fakeTimers() {
  let clock = 0
  const timers = []
  return {
    now: () => clock,
    setTimer: (fn, ms) => { const timer = { fn, at: clock + ms }; timers.push(timer); return timer },
    clearTimer: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1) },
    advance(ms) {
      clock += ms
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > clock) continue
        timers.splice(timers.indexOf(timer), 1)
        timer.fn()
      }
    },
    pending: () => timers.length,
  }
}

test('withActivity decorates views from reads, mutations and the service stream', async () => {
  const tracker = createActivityTracker()
  const service = fakeService(boardView())
  const wrapped = withActivity(service, tracker)
  assert.equal(wrapped.view('p1').milestones[0].tasks[0].activity.name, 'main')
  assert.equal((await wrapped.refresh('p1')).milestones[0].tasks[0].activity.sessionId, 'S1')
  assert.equal((await wrapped.approve({})).milestones[0].tasks[1].activity.sessionId, 'S2')
  assert.deepEqual(wrapped.listProjects(), [{ projectId: 'p1' }])
  const got = []
  const off = wrapped.subscribe('p1', v => got.push(v))
  for (const fn of service.subscribers) fn(boardView())
  assert.equal(got.at(-1).milestones[0].tasks[0].activity.sessionId, 'S1')
  off()
  assert.equal(service.subscribers.size, 0)
})

test('activity changes push the view at most once per second per project, and only when activity changed', () => {
  const timers = fakeTimers()
  const tracker = createActivityTracker()
  const service = fakeService(boardView())
  const wrapped = withActivity(service, tracker, timers)
  const got = []
  const off = wrapped.subscribe('p1', v => got.push(v))
  wrapped.view('p1')
  const s1 = session(header('S1'))
  tracker.onEvent(s1, turnStart())
  assert.equal(got.length, 1, 'the first change pushes at once')
  assert.equal(got[0].milestones[0].tasks[0].activity.state, 'working')
  tracker.onEvent(s1, turnEnd())
  tracker.onEvent(s1, turnStart())
  tracker.onEvent(s1, turnEnd())
  assert.equal(got.length, 1, 'later changes wait for the window')
  timers.advance(999)
  assert.equal(got.length, 1)
  timers.advance(1)
  assert.equal(got.length, 2, 'one trailing push carries the latest state')
  assert.equal(got[1].milestones[0].tasks[0].activity.state, 'idle')
  timers.advance(5000)
  tracker.onEvent(session(header('S2')), model('a', 'b'))
  tracker.onEvent(session(header('S2')), model('a', 'b'))
  assert.equal(got.length, 3)
  timers.advance(5000)
  // A change and its undo inside one window: nothing new to push.
  tracker.onEvent(s1, turnStart())
  assert.equal(got.length, 4)
  tracker.onEvent(s1, turnEnd())
  tracker.onEvent(s1, turnStart())
  timers.advance(1000)
  assert.equal(got.length, 4)
  tracker.onEvent(s1, turnEnd())
  assert.equal(got.length, 4, 'the empty check opened a window too')
  timers.advance(1000)
  assert.equal(got.length, 5)
  tracker.onEvent(s1, turnStart())
  assert.equal(timers.pending(), 1)
  off()
  assert.equal(timers.pending(), 0, 'unsubscribing clears the pending push')
  timers.advance(5000)
  assert.equal(got.length, 5)
})

test('a tracker push for an unknown project is dropped quietly', () => {
  const tracker = createActivityTracker()
  const service = fakeService(boardView())
  service.view = () => { throw Object.assign(new Error('unknown project'), { code: 'unknown-project' }) }
  const wrapped = withActivity(service, tracker, fakeTimers())
  const got = []
  wrapped.subscribe('p1', v => got.push(v))
  tracker.activityOf('S1')
  tracker.onEvent(session(header('S1')), turnStart())
  assert.equal(got.length, 0)
})

/* ── review fixes ─────────────────────────────────────────────────────────── */

const requestHeader = (provider, model, reasoningEffort, adapterDefaults) => ev('request/header', {
  header: { config: { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }, ...(adapterDefaults ? { adapterDefaults } : {}) },
})

test('the model of a default-route session comes from its request headers', () => {
  assert.deepEqual(foldActivity([requestHeader('omni', 'claude', 'high')]), { provider: 'omni', model: 'claude', effort: 'high', working: false })
  // An effort the adapter defaulted is not the session's choice.
  assert.deepEqual(foldActivity([requestHeader('omni', 'claude', 'high', { reasoningEffort: true })]), { provider: 'omni', model: 'claude', working: false })
  // The latest of a selection and a request wins.
  assert.equal(foldActivity([requestHeader('a', 'm1'), model('b', 'm2')]).model, 'm2')
  assert.equal(foldActivity([model('b', 'm2'), requestHeader('a', 'm1')]).model, 'm1')
  assert.deepEqual(foldActivity([ev('request/header', { header: null })]), { working: false })
})

test('a live request header sets the model, and a repeated one is not a change', () => {
  const tracker = createActivityTracker()
  let changes = 0
  tracker.subscribe(() => { changes += 1 })
  tracker.activityOf('S1')
  const s = session(header('S1'))
  tracker.onEvent(s, requestHeader('omni', 'claude', 'max'))
  tracker.onEvent(s, requestHeader('omni', 'claude', 'max'))
  assert.equal(changes, 1)
  assert.equal(tracker.activityOf('S1').model, 'claude')
  assert.equal(tracker.activityOf('S1').effort, 'max')
})

test('a forked child is named by its own descriptor, never an inherited one', () => {
  const events = [descriptor('parent-label'), ev('session/end-seed', { inherited: true }), ev('subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'fork' })]
  assert.equal(foldActivity(events, { ownFrom: 2 }).label, undefined)
  assert.equal(foldActivity(events).label, 'parent-label')
})

test('the rebuild folds a seeded session from its own events for the label', async () => {
  const records = [record(header('S1'), true), record(childHeader('F1', 'S1'), true)]
  const logs = { S1: [], F1: [descriptor('parent-label'), requestHeader('p', 'm'), ev('subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'fork' })] }
  for (const inspect of [true, false]) {
    const query = fakeQuery(records, logs, { inspect })
    if (inspect) {
      const read = query.inspectSession
      query.inspectSession = (id, fn) => read(id, s => fn({ ...s, inheritedEventCount: id === 'F1' ? 2 : 0 }))
    } else {
      const read = query.readSession
      query.readSession = async id => ({ ...(await read(id)), inheritedEventCount: id === 'F1' ? 2 : 0 })
    }
    const tracker = createActivityTracker({ query: () => query })
    tracker.activityOf('S1')
    await tracker.settled()
    assert.deepEqual(tracker.activityOf('S1').children[0], { sessionId: 'F1', name: 'F1', provider: 'p', model: 'm', state: 'idle', children: [] })
  }
})

test('sub-agents of untracked sessions are not kept in memory', () => {
  const tracker = createActivityTracker()
  tracker.onEvent(session(childHeader('C1', 'ELSEWHERE')), turnStart())
  tracker.activityOf('ELSEWHERE')
  assert.deepEqual(tracker.activityOf('ELSEWHERE').children, [], 'the dropped child is found again by a rebuild, not kept')
  assert.equal(tracker.size(), 1)
})

test('rebuilds of several claimants share one session listing', async () => {
  const { records, logs } = corpus()
  const query = fakeQuery(records, logs)
  const tracker = createActivityTracker({ query: () => query })
  tracker.activityOf('S1')
  tracker.activityOf('OTHER')
  await tracker.settled()
  assert.equal(query.calls.filter, 1)
  assert.equal(tracker.activityOf('OTHER').children.length, 1)
})

test('a failed log read is retried on a later view after a pause', async () => {
  let clock = 0
  const { records, logs } = corpus()
  const query = fakeQuery(records, logs)
  const read = query.inspectSession
  let fail = true
  query.inspectSession = (id, fn) => (fail && id === 'C2' ? Promise.reject(new Error('busy')) : read(id, fn))
  const tracker = createActivityTracker({ query: () => query, now: () => clock })
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children[1].name, 'C2')
  fail = false
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children[1].name, 'C2', 'not retried at once')
  clock = 60_000
  tracker.activityOf('S1')
  await tracker.settled()
  assert.equal(tracker.activityOf('S1').children[1].name, 'review-2')
})

test('a tracker change that leaves a project unchanged still counts toward its window', () => {
  const timers = fakeTimers()
  const tracker = createActivityTracker()
  const service = fakeService(boardView())
  let views = 0
  const realView = service.view
  service.view = (...a) => { views += 1; return realView(...a) }
  const wrapped = withActivity(service, tracker, timers)
  wrapped.subscribe('p1', () => {})
  wrapped.view('p1')
  views = 0
  const other = session(header('UNRELATED-ROOT'))
  tracker.activityOf('UNRELATED-ROOT')
  tracker.onEvent(other, turnStart())
  tracker.onEvent(other, turnEnd())
  tracker.onEvent(other, turnStart())
  assert.equal(views, 1, 'one check per window, not one per event')
  timers.advance(1000)
  assert.equal(views, 2)
  timers.advance(5000)
  // Nothing on this board changes, but each check still opens a window.
  tracker.onEvent(other, turnEnd())
  tracker.onEvent(other, turnStart())
  tracker.onEvent(other, turnEnd())
  assert.equal(views, 3)
})

test('a failing view read still opens the throttle window', () => {
  const timers = fakeTimers()
  const tracker = createActivityTracker()
  const service = fakeService(boardView())
  let calls = 0
  service.view = () => { calls += 1; throw new Error('unknown project') }
  const wrapped = withActivity(service, tracker, timers)
  wrapped.subscribe('p1', () => {})
  tracker.activityOf('S1')
  const s = session(header('S1'))
  tracker.onEvent(s, turnStart())
  tracker.onEvent(s, turnEnd())
  tracker.onEvent(s, turnStart())
  assert.equal(calls, 1)
})

test('a read that keeps failing is logged once per session', async () => {
  let clock = 0
  const lines = []
  const { records, logs } = corpus()
  delete logs.C2
  const tracker = createActivityTracker({ query: () => fakeQuery(records, logs), now: () => clock, log: m => lines.push(m) })
  for (let i = 0; i < 3; i += 1) {
    tracker.activityOf('S1')
    await tracker.settled()
    clock += 60_000
  }
  assert.equal(lines.filter(line => line.includes('C2')).length, 1)
})

test('a rebuild started later does not join an older listing', async () => {
  const { records, logs } = corpus()
  const query = fakeQuery(records, logs)
  const tracker = createActivityTracker({ query: () => query })
  tracker.activityOf('S1')
  await Promise.resolve()
  tracker.activityOf('OTHER')
  await tracker.settled()
  assert.equal(query.calls.filter, 2)
})
