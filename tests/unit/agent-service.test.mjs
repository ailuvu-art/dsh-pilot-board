/** Agent directory service (spec 2026-11-28-agent-directory §3; M12.4 stored definitions). */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { createAgentService } from '../../src/features/agents/service.mjs'
import { RoadmapError, fail } from '../../src/core/errors.mjs'
import { agentTables, memoryTable } from '../../src/core/store.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function setup(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agent-service-'))
  roots.push(root)
  const rootOf = (projectId) => {
    if (projectId !== 'p1') throw fail('unknown-project', `unknown project: ${projectId}`)
    return root
  }
  return { root, agents: createAgentService({ rootOf, ...options }) }
}
const code = expected => error => error instanceof RoadmapError && error.code === expected
const REVIEWER = { name: 'reviewer', description: '  Reviews diffs.  ', body: '\nFind bugs.\n' }
const version = async agents => (await agents.directory('p1')).version

test('create, list, update and remove an agent; each write bumps the version and touches no file', async () => {
  const { root, agents } = await setup()
  assert.equal(await version(agents), 0)
  const created = await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  assert.deepEqual(created, {
    name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', extra: [], fileHash: null, error: null, model: null, version: 1, status: 'not-assigned',
  })
  assert.deepEqual((await agents.list('p1')).map(a => a.name), ['reviewer'])
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews diffs and tests.', body: 'Find bugs.', baseVersion: 1 })
  assert.deepEqual([updated.description, updated.version], ['Reviews diffs and tests.', 2])
  assert.deepEqual(await agents.remove('p1', 'reviewer', { baseVersion: 2 }), { removed: 'reviewer', version: 3 })
  assert.deepEqual(await agents.list('p1'), [])
  await assert.rejects(readFile(path.join(root, '.agent/agents/reviewer.md'), 'utf8'), { code: 'ENOENT' })
})

test('writes need baseVersion; a stale one is 409 agent-conflict with the latest state', async () => {
  const { agents } = await setup()
  await assert.rejects(agents.create('p1', REVIEWER), code('invalid-agent'))
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  await assert.rejects(agents.update('p1', 'reviewer', { description: 'x', body: 'y' }), code('invalid-agent'))
  await assert.rejects(agents.remove('p1', 'reviewer', {}), code('invalid-agent'))
  const stale = await agents.update('p1', 'reviewer', { description: 'x', body: 'y', baseVersion: 0 }).catch(error => error)
  assert.equal(stale.code, 'agent-conflict')
  assert.equal(stale.status, 409)
  assert.equal(stale.details.version, 1)
  assert.deepEqual(stale.details.agents.map(a => a.description), ['Reviews diffs.'])
  await assert.rejects(agents.list('nope'), code('unknown-project'))
})

test('a bare repository lists and edits agents; only file sync needs a working tree', async () => {
  const bare = createAgentService({ rootOf: () => null })
  assert.deepEqual(await bare.directory('p1'), { version: 0, agents: [], invalid: [], syncStatus: 'no-worktree' })
  await bare.create('p1', { ...REVIEWER, baseVersion: 0 })
  assert.deepEqual((await bare.list('p1')).map(a => a.name), ['reviewer'])
  await assert.rejects(bare.exportFiles('p1'), code('no-working-tree'))
  await assert.rejects(bare.importFiles('p1', { baseVersion: 1 }), code('no-working-tree'))
})

test('two creates of the same name: one wins, the other is a conflict', async () => {
  const { agents } = await setup()
  const results = await Promise.allSettled([agents.create('p1', { ...REVIEWER, baseVersion: 0 }), agents.create('p1', { ...REVIEWER, baseVersion: 0 })])
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'agent-conflict')
})

test('the derived directory reads .agent/agents at version 0; the first write materializes it', async () => {
  const { root, agents } = await setup()
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  await writeFile(path.join(root, '.agent/agents/qa.md'), '---\nname: qa\ndescription: Checks.\ntools: Read\n---\n\nCheck.\n')
  await writeFile(path.join(root, '.agent/agents/broken.md'), 'no frontmatter')
  const before = await agents.directory('p1')
  assert.deepEqual([before.version, before.syncStatus], [0, 'synced'])
  assert.deepEqual(before.agents.map(a => [a.name, a.status]), [['broken', 'invalid'], ['qa', 'not-assigned']])
  assert.deepEqual(before.invalid.map(i => i.name), ['broken'])
  assert.deepEqual(before.agents.find(a => a.name === 'qa').extra, ['tools: Read'])
  assert.equal(await version(agents), 0, 'a read never writes')
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  const after = await agents.directory('p1')
  assert.deepEqual([after.version, after.syncStatus], [1, 'unsynced'])
  assert.deepEqual(after.agents.map(a => a.name), ['broken', 'qa', 'reviewer'])
})

const CATALOG = {
  default: { provider: 'omni', model: 'codex' },
  choices: [
    { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
    { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' },
  ],
  failures: [],
}
function fakeModels({ catalog = CATALOG, defaultRoute = { provider: 'omni', model: 'codex' }, refuse = new Map(), available = true } = {}) {
  const state = { catalog, defaultRoute, refuse, available }
  return {
    state,
    available: () => state.available,
    catalog: async () => state.catalog,
    defaultSelection: () => state.defaultRoute,
    check: async route => state.refuse.get(`${route.provider}/${route.model}`) ?? null,
  }
}
async function mapped(models = fakeModels(), extra = {}) {
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() })
  const { root, agents } = await setup({ mappings, models, now: () => 42, ...extra })
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  return { root, agents, mappings, models }
}

test('a new agent is not assigned; a route mapping makes it ready and is stored', async () => {
  const { agents, mappings } = await mapped()
  assert.equal((await agents.list('p1'))[0].status, 'not-assigned')
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' } })
  assert.deepEqual([ready.status, ready.model, ready.route], ['ready', { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' }, { provider: 'omni', model: 'claude', reasoningEffort: 'low' }])
  assert.deepEqual(await mappings.getMapping('p1', 'reviewer'), { projectId: 'p1', agent: 'reviewer', kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low', updatedAt: 42 })
  assert.equal((await agents.list('p1'))[0].status, 'ready')
  assert.equal(await version(agents), 1, 'a mapping does not change the definitions version')
})

test('a model can be assigned before the first write (derived directory)', async () => {
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() })
  const { root, agents } = await setup({ mappings, models: fakeModels() })
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  await writeFile(path.join(root, '.agent/agents/qa.md'), '---\nname: qa\ndescription: Checks.\n---\n\nCheck.\n')
  const ready = await agents.setModel('p1', 'qa', { selection: { kind: 'default' } })
  assert.deepEqual([ready.status, ready.version], ['ready', 0])
  assert.equal(await mappings.getDirectory('p1'), undefined)
})

test('"DSH default" follows the default model', async () => {
  const { agents, models } = await mapped()
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  assert.deepEqual([ready.status, ready.route], ['ready', { provider: 'omni', model: 'codex' }])
  models.state.defaultRoute = null
  const [row] = await agents.list('p1')
  assert.deepEqual([row.status, row.reason], ['model-unavailable', 'DSH has no default model'])
})

test('a route outside the catalog or with an unknown effort is refused and nothing is stored', async () => {
  const { agents, mappings } = await mapped()
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'gone' } }), code('model-unavailable'))
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'max' } }), code('model-unavailable'))
  assert.equal(await mappings.getMapping('p1', 'reviewer'), undefined)
})

test('a stored route that stops resolving shows model unavailable with the reason', async () => {
  const { agents, models } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  models.state.refuse.set('omni/codex', 'quota exhausted')
  const [row] = await agents.list('p1')
  assert.deepEqual([row.status, row.reason], ['model-unavailable', 'quota exhausted'])
  models.state.catalog = { ...CATALOG, choices: CATALOG.choices.slice(1) }
  assert.match((await agents.list('p1'))[0].reason, /not in the live model catalog/)
})

test('selection null clears the mapping; bad selections and agents are refused', async () => {
  const { agents } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  assert.equal((await agents.setModel('p1', 'reviewer', { selection: null })).status, 'not-assigned')
  for (const selection of [undefined, 'default', { kind: 'other' }, { kind: 'route', provider: 'omni' }, { kind: 'route', provider: 'omni', model: 'codex', reasoningEffort: '' }]) {
    await assert.rejects(agents.setModel('p1', 'reviewer', { selection }), code('invalid-model'), JSON.stringify(selection))
  }
  await assert.rejects(agents.setModel('p1', 'nobody', { selection: { kind: 'default' } }), code('agent-not-found'))
})

test('removing an agent removes its mapping; a re-create starts unassigned', async () => {
  const { agents, mappings } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await agents.remove('p1', 'reviewer', { baseVersion: 1 })
  assert.equal(await mappings.getMapping('p1', 'reviewer'), undefined)
  assert.equal((await agents.create('p1', { ...REVIEWER, baseVersion: 2 })).status, 'not-assigned')
})

test('an orphan mapping left behind is not inherited by a new agent of that name', async () => {
  const { agents, mappings } = await mapped()
  await mappings.putMapping({ projectId: 'p1', agent: 'writer', kind: 'default', updatedAt: 1 })
  assert.equal((await agents.create('p1', { name: 'writer', description: 'Writes.', body: 'Write.', baseVersion: 1 })).status, 'not-assigned')
  assert.equal(await mappings.getMapping('p1', 'writer'), undefined)
})

test('without the DSH catalog, mapped agents are unavailable and models() is refused', async () => {
  const { agents } = await mapped(fakeModels({ available: false }))
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } }), code('model-unavailable'))
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  const [row] = await agents.list('p1')
  assert.equal(row.status, 'model-unavailable')
  assert.match(row.reason, /not available on this Host/)
  await assert.rejects(agents.models('p1'), code('models-unavailable'))
})

test('models() answers the normalised catalog', async () => {
  const { agents } = await mapped()
  assert.deepEqual(await agents.models('p1'), CATALOG)
})

test('a mapped agent keeps its model through an update', async () => {
  const { agents } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews.', body: 'Find bugs.', baseVersion: 1 })
  assert.deepEqual([updated.status, updated.model], ['ready', { kind: 'default' }])
})

test('every write bumps the revision and republishes; reads do not', async () => {
  const calls = []
  const { agents } = await mapped(fakeModels(), { revision: id => calls.push(['revision', id]), republish: id => calls.push(['republish', id]) })
  assert.deepEqual(calls, [['revision', 'p1'], ['republish', 'p1']])
  await agents.list('p1')
  await agents.directory('p1')
  assert.equal(calls.length, 2)
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await agents.update('p1', 'reviewer', { description: 'R.', body: 'B.', baseVersion: 1 })
  await agents.remove('p1', 'reviewer', { baseVersion: 2 })
  assert.equal(calls.length, 8)
})

test('the shared write slot is used when given; unlocked methods never take it', async () => {
  const taken = []
  const serialize = (projectId, fn) => { taken.push(projectId); return fn() }
  const { agents } = await setup({ serialize })
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  assert.deepEqual(taken, ['p1'])
  await agents.updateUnlocked('p1', 'reviewer', { description: 'R.', body: 'B.', baseVersion: 1 })
  await agents.removeUnlocked('p1', 'reviewer', { baseVersion: 2 })
  assert.deepEqual(taken, ['p1'])
})

test('a document the storage schema rejects is never written', async () => {
  const { agents } = await setup({ parseDirectory: () => { throw new Error('too big') } })
  await assert.rejects(agents.create('p1', { ...REVIEWER, baseVersion: 0 }), code('agent-invalid'))
  assert.equal(await version(agents), 0)
})

test('the link action exports first and reports a hand-written Codex copy instead of hiding it', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'reviewer.toml')
  await writeFile(file, 'name = "manual"\n')
  const result = await agents.applyLinks('p1')
  assert.deepEqual(result.links.map(link => link.state), ['linked', 'linked', 'linked', 'linked'])
  assert.match(result.warning, /hand-written.*reviewer\.toml/)
  assert.equal(await readFile(file, 'utf8'), 'name = "manual"\n')
  assert.match(await readFile(path.join(root, '.agent/agents/reviewer.md'), 'utf8'), /^name: reviewer$/m)
  const clean = await setup()
  assert.equal('warning' in await clean.agents.applyLinks('p1'), false)
})
