/** The agent service parts delegation consumes (M7.3): roster and checked resolution. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
  const root = await mkdtemp(path.join(tmpdir(), 'rb-delegate-agents-'))
  roots.push(root)
  const rootOf = (projectId) => {
    if (projectId !== 'p1') throw fail('unknown-project', `unknown project: ${projectId}`)
    return root
  }
  return { root, agents: createAgentService({ rootOf, ...options }) }
}
const code = expected => error => error instanceof RoadmapError && error.code === expected
const REVIEWER = { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' }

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
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() })
  const { root, agents } = await setup({ mappings, models, now: () => 42 })
  await agents.create('p1', { ...REVIEWER, baseVersion: 0 })
  return { root, agents, mappings, models }
}

test('roster lists ready agents; resolveForDelegation refuses unknown, unassigned and unavailable agents', async () => {
  const { root, agents, models } = await mapped()
  await agents.create('p1', { name: 'qa', description: 'Checks.', body: 'Check.', baseVersion: 1 })
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.deepEqual(await agents.roster('p1'), [{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'codex' } }])
  const resolved = await agents.resolveForDelegation('p1', 'reviewer')
  assert.deepEqual(resolved.route, { provider: 'omni', model: 'codex' })
  assert.equal(resolved.agent.body, 'Find bugs.')
  await assert.rejects(agents.resolveForDelegation('p1', 'nobody'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', '../x'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', 'qa'), code('model-not-assigned'))
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  await writeFile(path.join(root, '.agent/agents/bad.md'), 'not an agent file\n')
  await assert.rejects(agents.resolveForDelegation('p1', 'bad'), error => code('agent-invalid')(error) && /invalid/.test(error.message))
  models.state.refuse.set('omni/codex', 'quota exhausted')
  await assert.rejects(agents.resolveForDelegation('p1', 'reviewer'), error => code('model-unavailable')(error) && /quota exhausted/.test(error.message))
  assert.deepEqual(await agents.roster('p1'), [])
})
