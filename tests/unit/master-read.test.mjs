import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'
import { activityText, statusText, supervisable } from '../../src/features/master/read.mjs'

const VIEW = {
  milestones: [
    {
      id: 'M1', title: 'Board', dropped: null, progress: { done: 1, total: 2 },
      tasks: [
        { id: 'M1.1', title: 'Parse', status: 'done', claim: null, needsHumanInput: false, blockerReason: null },
        { id: 'M1.2', title: 'Render', status: 'blocked', claim: { sessionId: 'w1' }, needsHumanInput: true, blockerReason: 'waiting' },
      ],
    },
    {
      id: 'M2', title: 'Old idea', dropped: { date: '2026-12-01', reason: 'out of scope' }, progress: { done: 0, total: 1 },
      tasks: [{ id: 'M2.1', title: 'Never', status: 'dropped', claim: null }],
    },
  ],
}

const ACTIVITY = {
  sessionId: 'w1', name: 'main', model: 'big', state: 'working',
  children: [{ sessionId: 'c1', name: 'reviewer', model: 'small', state: 'idle', children: [] }],
}

const AGENTS = [
  { name: 'reviewer', description: 'Reviews code', error: null, model: { kind: 'route', provider: 'p', model: 'big' }, route: { provider: 'p', model: 'big' }, status: 'ready' },
  { name: 'slow', description: 'Gone model', error: null, model: { kind: 'route', provider: 'p', model: 'old' }, route: { provider: 'p', model: 'old' }, status: 'model-unavailable', reason: 'p/old is not in the live model catalog' },
  { name: 'bad', description: '', error: 'missing description', model: null, status: 'invalid' },
]

function build() {
  return createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 1,
    ports: { agents: { list: async () => AGENTS }, activityOf: id => (id === 'w1' ? ACTIVITY : null) },
    port: { rootOf: () => '/repo', projectForCwd: async () => 'p1', readView: async () => VIEW, serialize: (_p, fn) => fn(), republish: () => {} },
  })
}

test('board status lists progress, task flags and dropped milestones', async () => {
  const master = build()
  const text = await master.statusText('p1')
  assert.match(text, /M1 .* 1\/2 done/)
  assert.match(text, /M1\.2 .*blocked.*needs your input.*waiting/)
  assert.match(text, /Dropped: M2 .*2026-12-01.*scope/)
})

test('activity shows the claimed task tree with sub-agents indented', async () => {
  const master = build()
  assert.match(await master.activityText('p1'), /M1\.2 w1 main big working\n {2}c1 reviewer small idle/)
})

test('agents list shows readiness and invalid files', async () => {
  const master = build()
  const text = await master.agentsText('p1')
  assert.match(text, /reviewer .* ready/)
  assert.match(text, /bad .* invalid/)
  assert.match(text, /slow .* — model-unavailable: p\/old is not in the live model catalog/)
})

test('empty inputs read as plain sentences', async () => {
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(),
    ports: {}, port: { readView: async () => ({ milestones: [] }) },
  })
  assert.equal(await master.statusText('p1'), 'The roadmap has no milestones.')
  assert.equal(await master.activityText('p1'), 'No agent is working on a task.')
  assert.equal(await master.agentsText('p1'), 'No project agents in .agent/agents.')
})

test('supervisable collects every session of the claimed task trees', () => {
  assert.deepEqual([...supervisable(VIEW, id => (id === 'w1' ? ACTIVITY : null))].sort(), ['c1', 'w1'])
})

test('board status lists questions waiting for the human, one line each, clipped', async () => {
  const long = 'x'.repeat(500)
  const questions = [
    { id: 'aaaaaaaa-1111-2222-3333-444444444444', taskId: 'M1.2', sessionId: 'w1', text: 'Which\nAPI?', at: 1, reply: null },
    { id: 'bbbbbbbb-1111-2222-3333-444444444444', taskId: 'M1.2', sessionId: 'w1', text: long, at: 2, reply: { text: 'r', messageId: 'm', status: 'failed', reason: 'x' } },
    { id: 'cccccccc-1111-2222-3333-444444444444', taskId: 'M1.2', sessionId: 'w1', text: 'Answered', at: 3, reply: { text: 'r', messageId: 'm', status: 'delivered', reason: null } },
  ]
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(),
    ports: { questionsOf: async id => (id === 'p1' ? questions : []) }, port: { readView: async () => VIEW },
  })
  const text = await master.statusText('p1')
  assert.match(text, /\nWaiting for you:\n {2}M1\.2 question aaaaaaaa: Which API\?\n {2}M1\.2 question bbbbbbbb: x{199}…/)
  assert.doesNotMatch(text, /Answered|cccccccc/)
  assert.doesNotMatch(text, /x{200}/)
})

test('board status lists blocked tasks needing input under Waiting for you without questions', () => {
  assert.match(statusText(VIEW), /Waiting for you:\n {2}M1\.2 blocked, needs your input: waiting/)
})

test('a dropped milestone still lists its running and finished tasks with their status', () => {
  const view = {
    milestones: [{
      id: 'M3', title: 'Cut', dropped: { date: '2026-12-01', reason: 'later' }, progress: { done: 1, total: 3 },
      tasks: [
        { id: 'M3.1', title: 'Gone', status: 'dropped', claim: null },
        { id: 'M3.2', title: 'Running', status: 'in_progress', claim: { sessionId: 'w9' } },
        { id: 'M3.3', title: 'Shipped', status: 'done', claim: null },
      ],
    }],
  }
  const text = statusText(view)
  assert.match(text, /Dropped: M3 Cut — 2026-12-01: later\n {2}M3\.2 Running — in_progress, session w9\n {2}M3\.3 Shipped — done/)
  assert.doesNotMatch(text, /M3\.1/)
})

test('activity shows provider, preset and effort, and an unknown model as model?', () => {
  const view = { milestones: [{ id: 'M1', tasks: [{ id: 'M1.1', status: 'in_progress', claim: { sessionId: 'w1' } }] }] }
  const tree = {
    sessionId: 'w1', name: 'main', provider: 'deepseek', model: 'chat', effort: 'high', preset: 'coder', state: 'working',
    children: [{ sessionId: 'c1', name: 'helper', state: 'idle', children: [] }],
  }
  assert.equal(activityText(view, () => tree), 'M1.1 w1 main preset coder deepseek/chat/high working\n  c1 helper model? idle')
})
