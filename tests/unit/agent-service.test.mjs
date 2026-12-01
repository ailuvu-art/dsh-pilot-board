/** Agent directory service (spec 2026-11-28-agent-directory §3). */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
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

test('create, list, update and remove an agent', async () => {
  const { agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  assert.deepEqual({ ...created, hash: typeof created.hash }, {
    name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', hash: 'string', error: null, model: null, status: 'not-assigned',
  })
  assert.deepEqual((await agents.list('p1')).map(a => a.name), ['reviewer'])
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews diffs and tests.', body: 'Find bugs.', hash: created.hash })
  assert.equal(updated.description, 'Reviews diffs and tests.')
  assert.deepEqual(await agents.remove('p1', 'reviewer', { hash: updated.hash }), { removed: 'reviewer' })
  assert.deepEqual(await agents.list('p1'), [])
})

test('update and remove need the hash; unknown projects and bare repositories are refused', async () => {
  const { agents } = await setup()
  await agents.create('p1', REVIEWER)
  await assert.rejects(agents.update('p1', 'reviewer', { description: 'x', body: 'y' }), code('invalid-agent'))
  await assert.rejects(agents.remove('p1', 'reviewer', {}), code('invalid-agent'))
  await assert.rejects(agents.list('nope'), code('unknown-project'))
  const bare = createAgentService({ rootOf: () => null })
  await assert.rejects(bare.list('p1'), code('not-a-project'))
})

test('two creates of the same name: one wins, the other is a conflict', async () => {
  const { agents } = await setup()
  const results = await Promise.allSettled([agents.create('p1', REVIEWER), agents.create('p1', REVIEWER)])
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'agent-conflict')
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
async function mapped(models = fakeModels()) {
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  const { root, agents } = await setup({ mappings, models, now: () => 42 })
  await agents.create('p1', REVIEWER)
  return { root, agents, mappings, models }
}

test('a new agent is not assigned; a route mapping makes it ready and is stored', async () => {
  const { agents, mappings } = await mapped()
  assert.equal((await agents.list('p1'))[0].status, 'not-assigned')
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' } })
  assert.deepEqual([ready.status, ready.model, ready.route], ['ready', { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' }, { provider: 'omni', model: 'claude', reasoningEffort: 'low' }])
  assert.deepEqual(await mappings.getMapping('p1', 'reviewer'), { projectId: 'p1', agent: 'reviewer', kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low', updatedAt: 42 })
  assert.equal((await agents.list('p1'))[0].status, 'ready')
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

test('removing an agent removes its mapping', async () => {
  const { agents } = await mapped()
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await agents.remove('p1', 'reviewer', { hash: ready.hash })
  const again = await agents.create('p1', REVIEWER)
  assert.equal(again.status, 'not-assigned')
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

test('creating after external deletion does not inherit the previous mapping', async () => {
  const { root, agents, mappings } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await unlink(path.join(root, '.agent', 'agents', 'reviewer.md'))
  assert.equal((await agents.create('p1', REVIEWER)).status, 'not-assigned')
  assert.equal(await mappings.getMapping('p1', 'reviewer'), undefined)
})

test('a duplicate create does not clear the existing mapping', async () => {
  const { agents } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await assert.rejects(agents.create('p1', REVIEWER), code('agent-conflict'))
  assert.deepEqual((await agents.list('p1'))[0].model, { kind: 'default' })
})

test('an update leaves the file and hash unchanged when mapping storage is unavailable', async () => {
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  const getMapping = mappings.getMapping
  const offline = new Error('mapping storage unavailable')
  let available = true
  mappings.getMapping = (...args) => available ? getMapping(...args) : Promise.reject(offline)
  const { agents } = await setup({ mappings })
  const before = await agents.create('p1', REVIEWER)
  const update = { description: before.description, body: 'Changed.', hash: before.hash }
  available = false
  await assert.rejects(agents.update('p1', 'reviewer', update), offline)
  available = true
  assert.deepEqual((await agents.list('p1'))[0], before)
  assert.equal((await agents.update('p1', 'reviewer', update)).body, 'Changed.')
})

test('create, update and remove keep the Codex copy in step', async () => {
  const { root, agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  const file = path.join(root, '.agent/targets/codex/agents/reviewer.toml')
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews diffs\."$/m)
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews.', body: 'Find bugs.', hash: created.hash })
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews\."$/m)
  await agents.remove('p1', 'reviewer', { hash: updated.hash })
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' })
})

test('a Codex sync failure warns without failing the Markdown save', async () => {
  const { root, agents } = await setup()
  await mkdir(path.join(root, '.agent'))
  await writeFile(path.join(root, '.agent/targets'), 'blocks target directory')
  const created = await agents.create('p1', REVIEWER)
  assert.match(created.warning, /Codex copy not updated/)
  assert.equal((await agents.list('p1'))[0].hash, created.hash)
})

test('a hand-written Codex copy is kept and reported in the save answer', async () => {
  const { root, agents } = await setup()
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'reviewer.toml')
  await writeFile(file, 'name = "manual"\n')
  const created = await agents.create('p1', REVIEWER)
  assert.match(created.warning, /hand-written.*reviewer\.toml/)
  assert.equal(await readFile(file, 'utf8'), 'name = "manual"\n')
})

test('the link action reports a hand-written Codex copy instead of hiding it', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', REVIEWER)
  const file = path.join(root, '.agent/targets/codex/agents/reviewer.toml')
  await writeFile(file, 'name = "manual"\n')
  const result = await agents.applyLinks('p1')
  assert.deepEqual(result.links.map(link => link.state), ['linked', 'linked', 'linked', 'linked'])
  assert.match(result.warning, /hand-written.*reviewer\.toml/)
  assert.equal(await readFile(file, 'utf8'), 'name = "manual"\n')
  const clean = await setup()
  assert.equal('warning' in await clean.agents.applyLinks('p1'), false)
})

test('a mapped agent keeps its model through an update and its Codex copy follows the edit', async () => {
  const { root, agents } = await mapped()
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews.', body: 'Find bugs.', hash: ready.hash })
  assert.deepEqual([updated.status, updated.model], ['ready', { kind: 'default' }])
  assert.match(await readFile(path.join(root, '.agent/targets/codex/agents/reviewer.toml'), 'utf8'), /^description = "Reviews\."$/m)
})

test('roster lists ready agents; resolveForDelegation refuses unknown, unassigned and unavailable agents', async () => {
  const { agents, models } = await mapped()
  await agents.create('p1', { name: 'qa', description: 'Checks.', body: 'Check.' })
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.deepEqual(await agents.roster('p1'), [{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'codex' } }])
  const resolved = await agents.resolveForDelegation('p1', 'reviewer')
  assert.deepEqual(resolved.route, { provider: 'omni', model: 'codex' })
  assert.equal(resolved.agent.body, 'Find bugs.')
  await assert.rejects(agents.resolveForDelegation('p1', 'nobody'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', '../x'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', 'qa'), code('model-not-assigned'))
  models.state.refuse.set('omni/codex', 'quota exhausted')
  await assert.rejects(agents.resolveForDelegation('p1', 'reviewer'), error => code('model-unavailable')(error) && /quota exhausted/.test(error.message))
  assert.deepEqual(await agents.roster('p1'), [])
})
