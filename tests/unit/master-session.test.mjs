import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

function fixture({ exists = true, projectForCwd = async () => 'p1' } = {}) {
  const created = []
  const delivered = []
  const selected = []
  const sessions = {
    available: () => true,
    create: async (root) => { const id = `s${created.length + 1}`; created.push({ id, root }); return id },
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => exists,
    selectModel: async (id, route) => { selected.push({ id, route }) },
    cancel: async () => {},
  }
  const modelsPort = { defaultSelection: () => ({ provider: 'p', model: 'default' }), check: async () => null }
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 5,
    ports: { sessions, modelsPort, agents: { list: async () => [], models: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [] }] }) }, activityOf: () => null },
    port: { rootOf: () => '/repo', projectForCwd, readView: async () => ({ milestones: [] }), serialize: (_p, fn) => fn(), republish: () => {} },
  })
  return { master, created, delivered, selected }
}

test('open creates one session at the project root, sends the rules, and reuses it', async () => {
  const f = fixture()
  const first = await f.master.open('p1')
  assert.deepEqual([first.sessionId, first.state], ['s1', 'ready'])
  assert.deepEqual(f.created, [{ id: 's1', root: '/repo' }])
  assert.match(f.delivered[0].text, /\[Roadmap master\]/)
  const again = await f.master.open('p1')
  assert.equal(again.sessionId, 's1')
  assert.equal(f.created.length, 1)
})

test('an unavailable stored session is reported, never replaced silently', async () => {
  const f = fixture()
  await f.master.open('p1')
  f.master.__ports.sessions.exists = async () => false
  const info = await f.master.open('p1')
  assert.deepEqual([info.sessionId, info.state], ['s1', 'unavailable'])
  assert.equal(f.created.length, 1)
})

test('new conversation replaces the session, keeps the old one in previous, and stales its proposals', async () => {
  const f = fixture()
  await f.master.open('p1')
  await f.master.proposals.create({ projectId: 'p1', sessionId: 's1', kind: 'milestone-drop', payload: {}, summary: 's', diff: '' })
  const info = await f.master.newConversation('p1')
  assert.deepEqual([info.sessionId, info.previous], ['s2', ['s1']])
  assert.equal(f.master.proposals.list('p1')[0].status, 'stale')
})

test('the master model is pinned on new sessions only and pending until New conversation', async () => {
  const f = fixture()
  await f.master.open('p1')
  const info = await f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big' })
  assert.equal(info.modelPending, true)
  await f.master.newConversation('p1')
  assert.deepEqual(f.selected, [{ id: 's2', route: { provider: 'p', model: 'big' } }])
  assert.equal((await f.master.info('p1')).modelPending, false)
  await assert.rejects(f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'nope' }), { code: 'master-model-unavailable' })
})

test('the gate admits only the registered Master session of the caller project', async () => {
  const f = fixture()
  await f.master.open('p1')
  assert.deepEqual(await f.master.gate({ sessionId: 's1', cwd: '/repo' }), { projectId: 'p1', sessionId: 's1' })
  await assert.rejects(f.master.gate({ sessionId: 'other', cwd: '/repo' }), { code: 'not-master' })
})

test('the gate turns a cwd outside any project into not-master', async () => {
  const f = fixture({ projectForCwd: async () => { throw Object.assign(new Error('not a repo'), { code: 'not-a-project' }) } })
  await assert.rejects(f.master.gate({ sessionId: 's1', cwd: '/tmp' }), { code: 'not-master' })
})
