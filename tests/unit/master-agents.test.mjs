/** Unit: agent file and model-map proposals (M10.4) — applied through the agents port only on Confirm. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

const conflict = message => Object.assign(new Error(message), { code: 'agent-conflict' })
const notFound = message => Object.assign(new Error(message), { code: 'agent-not-found' })

/** A versioned agents port like the M12.4 service: every definition write bumps `version`. */
function fixture({ serialize = (_p, fn) => fn() } = {}) {
  const files = new Map()
  const mappings = new Map()
  const invalid = []
  let version = 0
  const put = a => { const row = { name: a.name, description: a.description, body: a.body, extra: [], error: null }; files.set(row.name, row); version += 1; return row }
  put({ name: 'reviewer', description: 'R', body: 'Old.' })
  const calls = []
  const check = base => { if (base !== version) throw conflict(`The agent directory changed (version ${version})`) }
  const agents = {
    directory: async () => ({
      version, invalid: [...invalid], syncStatus: 'synced',
      agents: [...files.values()].map(a => ({ ...a, model: mappings.get(a.name) ?? null, status: 'ready', version })),
    }),
    list: async () => (await agents.directory()).agents,
    models: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [{ id: 'high' }] }, { provider: 'p', model: 'small', efforts: [] }] }),
    async createUnlocked(_p, { name, description, body, baseVersion }) {
      calls.push(['create', name])
      check(baseVersion)
      if (files.has(name)) throw conflict(`Agent ${name} already exists`)
      return put({ name, description, body })
    },
    async updateUnlocked(_p, name, { description, body, baseVersion }) {
      calls.push(['update', name])
      check(baseVersion)
      if (!files.has(name)) throw notFound(`No agent ${name}`)
      return put({ name, description, body })
    },
    async removeUnlocked(_p, name, { baseVersion }) {
      calls.push(['remove', name])
      check(baseVersion)
      if (!files.has(name)) throw notFound(`No agent ${name}`)
      files.delete(name)
      mappings.delete(name)
      version += 1
      return { removed: name, version }
    },
    async setModelUnlocked(_p, name, { selection }) {
      calls.push(['setModel', name])
      if (!files.has(name)) throw notFound(`No agent ${name}`)
      if (selection === null) mappings.delete(name)
      else mappings.set(name, selection)
      return {}
    },
  }
  const remove = name => { files.delete(name); version += 1 }
  const delivered = []
  const sessions = {
    available: () => true, create: async () => 'm1',
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false, exists: async () => true, selectModel: async () => {}, cancel: async () => {},
  }
  const sessionsTable = memoryTable()
  const proposalsTable = memoryTable()
  let ids = 0
  const master = createMaster({
    sessionsTable, proposalsTable, now: () => 5, createId: () => `q${++ids}`,
    ports: { sessions, agents, modelsPort: { check: async () => null }, activityOf: () => null },
    port: { rootOf: () => '/repo', projectForCwd: async () => 'p1', readView: async () => ({ milestones: [] }), serialize: (p, fn) => serialize(p, fn), republish: () => {}, refresh: async () => {} },
  })
  return { master, files, mappings, calls, delivered, put, remove, invalid, sessionsTable, proposalsTable, version: () => version }
}
const caller = { sessionId: 'm1', cwd: '/repo' }

async function opened() {
  const f = fixture()
  await f.master.open('p1')
  return f
}

test('upsert proposes create or update pinned to the directory version with a readable diff; nothing is written', async () => {
  const f = await opened()
  const create = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'qa', description: 'QA', body: 'Verify.' })
  assert.equal(create.status, 'pending')
  assert.deepEqual([JSON.parse(create.payload).create, JSON.parse(create.payload).baseAgentVersion], [true, 1])
  assert.equal(create.summary, 'Create agent qa')
  assert.match(create.diff, /^\+\+\+ b\/\.agent\/agents\/qa\.md$/m)
  assert.match(create.diff, /^\+name: qa$/m)
  assert.match(create.diff, /^\+Verify\.$/m)
  const update = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  assert.deepEqual([JSON.parse(update.payload).create, JSON.parse(update.payload).baseAgentVersion], [false, 1])
  assert.equal(update.summary, 'Edit agent reviewer')
  for (const line of ['-description: "R"', '+description: "R2"', '-Old.', '+New.', ' name: reviewer']) assert.ok(update.diff.split('\n').includes(line), line)
  assert.deepEqual(f.calls, [], 'propose never writes')
  assert.equal(f.files.get('reviewer').description, 'R')
})

test('invalid upserts and an unchanged agent are proposal-invalid with no card', async () => {
  const f = await opened()
  const bad = [
    { name: 'Bad Name', description: 'x', body: 'y' },
    { name: 'qa', description: ' ', body: 'y' },
    { name: 'qa', description: 'line\nbreak', body: 'y' },
    { name: 'qa', description: 'x', body: '  \n ' },
    { name: 'qa', description: 'x'.repeat(1025), body: 'y' },
    { name: 'qa', description: 'x', body: 'y'.repeat(16 * 1024 + 1) },
    { name: 'qa', description: 'x' },
    { name: 'reviewer', description: ' R ', body: '\nOld.\n\n' },
  ]
  for (const input of bad) await assert.rejects(f.master.proposeAgent(caller, { kind: 'agent-upsert', ...input }), { code: 'proposal-invalid' }, JSON.stringify(input).slice(0, 60))
  await assert.rejects(f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'ghost' }), { code: 'proposal-invalid' })
  await assert.rejects(f.master.proposeAgent(caller, { kind: 'nope' }), { code: 'proposal-invalid' })
  assert.deepEqual(f.master.proposals.list('p1'), [])
})

test('only the Master may propose; a missing agents port is master-unavailable', async () => {
  const f = await opened()
  await assert.rejects(f.master.proposeAgent({ sessionId: 'w1', cwd: '/repo' }, { kind: 'agent-remove', name: 'reviewer' }), { code: 'not-master' })
  delete f.master.__ports.agents
  await assert.rejects(f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' }), { code: 'master-unavailable' })
})

test('Confirm applies an edit through the unlocked agents port; another edit first makes it stale and keeps that edit', async () => {
  const f = await opened()
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  f.put({ name: 'reviewer', description: 'Outside', body: 'Edited.' })
  await assert.rejects(f.master.confirm('p1', p.id), { code: 'proposal-stale' })
  assert.equal(f.master.proposals.get('p1', p.id).status, 'stale')
  assert.equal(f.files.get('reviewer').description, 'Outside')
  assert.match(f.delivered.at(-1).text, /is stale: The project agents changed/)
  const q = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R3', body: 'x' })
  const applied = await f.master.confirm('p1', q.id)
  assert.equal(applied.status, 'applied')
  assert.equal(f.files.get('reviewer').description, 'R3')
  assert.match(f.delivered.at(-1).text, /Confirmed: Edit agent reviewer — applied\./)
})

test('a create is stale when the agent appeared after the draft', async () => {
  const f = await opened()
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'qa', description: 'QA', body: 'Verify.' })
  f.put({ name: 'qa', description: 'Other', body: 'Mine.' })
  await assert.rejects(f.master.confirm('p1', p.id), { code: 'proposal-stale' })
  assert.equal(f.files.get('qa').description, 'Other')
})

test('an upsert named like an invalid file on disk creates the agent and warns about the export', async () => {
  const f = await opened()
  f.invalid.push({ name: 'broken', error: 'missing frontmatter' })
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'broken', description: 'Fixed', body: 'Works.' })
  assert.equal(p.summary, 'Create agent broken')
  assert.deepEqual(p.warnings, ['.agent/agents/broken.md on disk is invalid (missing frontmatter); exporting will need force to replace it.'])
  assert.equal((await f.master.confirm('p1', p.id)).status, 'applied')
  assert.equal(f.files.get('broken').description, 'Fixed')
})

test('a pending proposal drafted before stored definitions (hash payload) is stale on Confirm', async () => {
  const f = await opened()
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  const row = f.master.proposals.get('p1', p.id)
  const legacy = { ...row, payload: JSON.stringify({ name: 'reviewer', description: 'R2', body: 'New.', hash: 'abc' }) }
  await f.proposalsTable.put(p.id, legacy)
  await assert.rejects(f.master.confirm('p1', p.id), { code: 'proposal-stale', message: /before agent definitions moved/ })
  assert.deepEqual(f.calls, [])
})

test('model-map is stale when the agent was removed after the draft', async () => {
  const f = await opened()
  const map = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'reviewer', selection: { kind: 'default' } })
  f.remove('reviewer')
  await assert.rejects(f.master.confirm('p1', map.id), { code: 'proposal-stale', message: /The project agents changed/ })
  assert.equal(f.master.proposals.get('p1', map.id).status, 'stale')
})

test('an agent proposal is master-unavailable when the agents feature cannot read the catalog', async () => {
  const f = await opened()
  f.master.__ports.agents.directory = async () => { throw Object.assign(new Error('Agent models are not available on this Host yet.'), { code: 'models-unavailable' }) }
  await assert.rejects(f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' }), { code: 'master-unavailable' })
  assert.deepEqual(f.master.proposals.list('p1'), [])
})

test('remove applies only after Confirm and is stale when the directory changed or the agent vanished', async () => {
  const f = await opened()
  f.mappings.set('reviewer', { kind: 'route', provider: 'p', model: 'big' })
  const rm = await f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' })
  assert.equal(rm.summary, 'Remove agent reviewer')
  assert.match(rm.diff, /^-name: reviewer$/m)
  assert.deepEqual(rm.warnings, ['Its model mapping (p/big) is removed too.', 'An exported .agent/agents/reviewer.md stays on disk; delete it by hand if the CLIs should stop seeing it.'])
  assert.ok(f.files.has('reviewer'))
  assert.equal((await f.master.confirm('p1', rm.id)).status, 'applied')
  assert.ok(!f.files.has('reviewer'))
  assert.equal(f.mappings.has('reviewer'), false)

  f.put({ name: 'reviewer', description: 'R', body: 'Old.' })
  const again = await f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' })
  f.remove('reviewer')
  await assert.rejects(f.master.confirm('p1', again.id), { code: 'proposal-stale' })
})

test('model-map for an agent shows before/after and applies through setModel on Confirm', async () => {
  const f = await opened()
  const map = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'reviewer', selection: { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'high' } })
  assert.equal(map.summary, 'Map reviewer to p/big (high)')
  assert.match(map.diff, /^-not assigned\n\+p\/big \(high\)$/m)
  assert.equal(f.mappings.has('reviewer'), false)
  await f.master.confirm('p1', map.id)
  assert.deepEqual(f.mappings.get('reviewer'), { kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'high' })

  const clear = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'reviewer', selection: null })
  assert.match(clear.diff, /^-p\/big \(high\)\n\+not assigned$/m)
  await f.master.confirm('p1', clear.id)
  assert.equal(f.mappings.has('reviewer'), false)
})

test('model-map refuses unknown agents, unavailable models, bad shapes and no-op mappings', async () => {
  const f = await opened()
  const propose = (agent, selection) => f.master.proposeAgent(caller, { kind: 'model-map', agent, selection })
  await assert.rejects(propose('qa', { kind: 'default' }), { code: 'proposal-invalid', message: /Unknown agent qa/ })
  await assert.rejects(propose('reviewer', { kind: 'route', provider: 'p', model: 'nope' }), { code: 'proposal-invalid', message: /unavailable/ })
  await assert.rejects(propose('reviewer', { kind: 'route', provider: 'p', model: 'small', reasoningEffort: 'high' }), { code: 'proposal-invalid' })
  await assert.rejects(propose('reviewer', { kind: 'weird' }), { code: 'proposal-invalid' })
  await assert.rejects(propose('reviewer', undefined), { code: 'proposal-invalid' })
  await assert.rejects(propose('reviewer', null), { code: 'proposal-invalid', message: /changes nothing/ })
  await assert.rejects(propose('master', { kind: 'default' }), { code: 'proposal-invalid', message: /changes nothing/ })
  f.invalid.push({ name: 'broken', error: 'missing frontmatter' })
  await assert.rejects(propose('broken', { kind: 'default' }), { code: 'proposal-invalid', message: /invalid/ })
  assert.deepEqual(f.master.proposals.list('p1'), [])
})

test('model-map for master writes the master selection on Confirm (next New conversation)', async () => {
  const f = await opened()
  const map = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'master', selection: { kind: 'route', provider: 'p', model: 'big' } })
  assert.match(map.diff, /^-DSH default\n\+p\/big$/m)
  assert.deepEqual(map.warnings, ['Applies to the next New conversation.'])
  assert.equal((await f.master.info('p1')).model.kind, 'default')
  await f.master.confirm('p1', map.id)
  const info = await f.master.info('p1')
  assert.deepEqual(info.model, { kind: 'route', provider: 'p', model: 'big' })
  assert.equal(info.modelPending, true)
  assert.deepEqual(f.calls, [], 'the master mapping never goes through the agents port')
})

test('model-map is stale when the mapping changed after the draft', async () => {
  const f = await opened()
  const map = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'reviewer', selection: { kind: 'default' } })
  f.mappings.set('reviewer', { kind: 'route', provider: 'p', model: 'small' })
  await assert.rejects(f.master.confirm('p1', map.id), { code: 'proposal-stale', message: /mapping changed/ })
  assert.deepEqual(f.mappings.get('reviewer'), { kind: 'route', provider: 'p', model: 'small' })

  const m2 = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'master', selection: { kind: 'route', provider: 'p', model: 'big' } })
  await f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'small' })
  await assert.rejects(f.master.confirm('p1', m2.id), { code: 'proposal-stale' })
  assert.equal((await f.master.info('p1')).model.model, 'small')
})

test('model-map is stale when the model left the catalog before Confirm', async () => {
  const f = await opened()
  const map = await f.master.proposeAgent(caller, { kind: 'model-map', agent: 'master', selection: { kind: 'route', provider: 'p', model: 'big' } })
  f.master.__ports.agents.models = async () => ({ choices: [] })
  await assert.rejects(f.master.confirm('p1', map.id), { code: 'proposal-stale', message: /unavailable/ })
  assert.equal((await f.master.info('p1')).model.kind, 'default')
})

test('Confirm is stale, not stuck pending, when the agents service rejects the draft as invalid-agent', async () => {
  const f = await opened()
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  f.master.__ports.agents.updateUnlocked = async () => { throw Object.assign(new Error('description is longer than 512 characters'), { code: 'invalid-agent' }) }
  await assert.rejects(f.master.confirm('p1', p.id), { code: 'proposal-stale', message: /no longer valid: description is longer than 512 characters/ })
  assert.equal(f.master.proposals.get('p1', p.id).status, 'stale')
  assert.equal(f.files.get('reviewer').description, 'R')
  assert.match(f.delivered.at(-1).text, /is stale: The change is no longer valid/)
})

test('the proposed agent name is trimmed like the agents service does on create', async () => {
  const f = await opened()
  const p = await f.master.proposeAgent(caller, { kind: 'agent-upsert', name: '  qa ', description: 'QA', body: 'Verify.' })
  assert.equal(JSON.parse(p.payload).name, 'qa')
  assert.equal(p.summary, 'Create agent qa')
  await f.master.confirm('p1', p.id)
  assert.ok(f.files.has('qa'))
})

test('proposeAgent re-checks the Master inside the write slot: a replacement queued first wins', async () => {
  let before = null
  const f = fixture({ serialize: async (_p, fn) => { const hook = before; before = null; if (hook) await hook(); return fn() } })
  await f.master.open('p1')
  // A New conversation that ran in the slot ahead of this call made another session the Master.
  before = () => f.sessionsTable.put('p1', { ...f.sessionsTable.get('p1'), sessionId: 'm2', previous: ['m1'] })
  await assert.rejects(f.master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' }), { code: 'not-master' })
  assert.equal(f.master.proposals.list('p1').length, 0)
  assert.deepEqual(f.calls, [])
})
