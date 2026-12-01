import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

function fixture({ exists = true, projectForCwd = async () => 'p1', agents, now = () => 5 } = {}) {
  const created = []
  const delivered = []
  const selected = []
  const republished = []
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
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now,
    ports: { sessions, modelsPort, agents: agents === undefined ? { list: async () => [], models: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [{ id: 'high' }] }] }) } : agents ?? undefined, activityOf: () => null },
    port: { rootOf: () => '/repo', projectForCwd, readView: async () => ({ milestones: [] }), serialize: (_p, fn) => fn(), republish: projectId => republished.push(projectId) },
  })
  return { master, created, delivered, selected, republished }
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
  for (const bad of [undefined, null, 'default', {}, { kind: 'route', provider: 'p' }, { kind: 'route', provider: 1, model: 'big' }, { kind: 'other' }]) {
    await assert.rejects(f.master.setModel('p1', bad), { code: 'invalid-master-model', status: 400 }, JSON.stringify(bad))
  }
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

test('open republishes only when it creates a session', async () => {
  const f = fixture()
  await f.master.open('p1')
  await f.master.open('p1')
  assert.deepEqual(f.republished, ['p1'])
})

test('an archived stored session is unavailable and kept', async () => {
  const f = fixture()
  await f.master.open('p1')
  f.master.__ports.sessions.isArchived = () => true
  const info = await f.master.open('p1')
  assert.deepEqual([info.sessionId, info.state, info.reason], ['s1', 'unavailable', 'The Master session is archived.'])
  assert.equal(f.created.length, 1)
})

test('a stored session without DSH sessions is unavailable for info and open', async () => {
  const f = fixture()
  await f.master.open('p1')
  delete f.master.__ports.sessions
  for (const info of [await f.master.info('p1'), await f.master.open('p1')]) {
    assert.deepEqual([info.sessionId, info.state], ['s1', 'unavailable'])
  }
  assert.equal(f.created.length, 1)
})

test('a failed New conversation keeps the old Master and its pending proposals', async () => {
  const f = fixture()
  await f.master.open('p1')
  await f.master.proposals.create({ projectId: 'p1', sessionId: 's1', kind: 'milestone-drop', payload: {}, summary: 's', diff: '' })
  f.master.__ports.sessions.create = async () => { throw new Error('host down') }
  await assert.rejects(f.master.newConversation('p1'), /host down/)
  assert.equal((await f.master.info('p1')).sessionId, 's1')
  assert.equal(f.master.proposals.list('p1')[0].status, 'pending')
})

test('undelivered rules reject with the code and store nothing', async () => {
  const f = fixture()
  f.master.__ports.sessions.deliver = async () => ({ ok: false, code: 'x' })
  await assert.rejects(f.master.open('p1'), err => err.code === 'master-session-unavailable' && /s1/.test(err.message) && /\bx\b/.test(err.message))
  assert.equal((await f.master.info('p1')).sessionId, null)
})

test('a setup failure after create names the orphaned session and keeps the cause', async () => {
  for (const step of ['selectModel', 'deliver']) {
    const f = fixture()
    await f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big' })
    const boom = new Error(`${step} broke`)
    f.master.__ports.sessions[step] = async () => { throw boom }
    await assert.rejects(f.master.open('p1'), err => err.code === 'master-session-unavailable' && /s1/.test(err.message) && err.cause === boom)
    assert.equal((await f.master.info('p1')).sessionId, null)
  }
})

test('reasoning effort must be one the catalog offers; no agents port is master-unavailable', async () => {
  const f = fixture()
  const info = await f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'high' })
  assert.deepEqual(info.model, { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'high' })
  await assert.rejects(f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'max' }), { code: 'master-model-unavailable' })
  await assert.rejects(f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 3 }), { code: 'master-model-unavailable' })
  const bare = fixture({ agents: null })
  await assert.rejects(bare.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big' }), { code: 'master-unavailable' })
})

test('info lists every pending proposal and only the 10 most recent closed ones', async () => {
  let clock = 0
  const f = fixture({ now: () => (clock += 1) })
  await f.master.open('p1')
  const store = f.master.proposals
  const rows = []
  for (let i = 0; i < 15; i += 1) rows.push(await store.create({ projectId: 'p1', sessionId: 's1', kind: 'milestone-drop', payload: { i }, summary: `c${i}`, diff: '' }))
  for (const row of rows.slice(0, 12)) await store.close('p1', row.id, { status: 'rejected' })
  const info = await f.master.info('p1')
  assert.deepEqual(info.proposals.map(p => p.summary), ['c14', 'c13', 'c12', 'c11', 'c10', 'c9', 'c8', 'c7', 'c6', 'c5', 'c4', 'c3', 'c2'])
  assert.equal(info.proposals.filter(p => p.status === 'pending').length, 3)
  assert.equal(info.proposals.filter(p => p.status !== 'pending').length, 10)
  assert.equal(store.list('p1').length, 15)
})
