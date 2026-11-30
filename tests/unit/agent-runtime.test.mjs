/** DSH adapters for project agents (spec 2026-11-28-agent-directory §4–§5). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createModelsPort, normalizeCatalog } from '../../src/features/agents/models-port.mjs'

const RAW = {
  default: { provider: 'omni', model: 'codex' },
  routableProviders: ['omni'],
  groups: [{ id: 'omni', name: 'Omni', models: [
    { id: 'codex', name: 'Codex' },
    { id: 'claude', name: 'Claude', reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' } },
  ] }],
  failures: [{ id: 'other', name: 'Other', message: 'no key' }],
}

test('normalizeCatalog flattens DSH provider groups into choices', () => {
  assert.deepEqual(normalizeCatalog(RAW), {
    default: { provider: 'omni', model: 'codex' },
    choices: [
      { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
      { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' },
    ],
    failures: [{ provider: 'other', message: 'no key' }],
  })
  assert.deepEqual(normalizeCatalog(undefined), { default: null, choices: [], failures: [] })
})

test('the models port reads the catalog, the default model, and checks routes through llm', async () => {
  const calls = []
  const services = {
    sessionController: { modelCatalog: async () => RAW },
    agentDefaultModel: { currentSelection: () => ({ provider: 'omni', model: 'claude', reasoningEffort: 'low' }) },
    llm: { resolveCallConfig: async (route) => { calls.push(route); if (route.model === 'gone') throw new Error('model gone was retired') } },
  }
  const port = createModelsPort({ get: name => services[name] })
  assert.equal(port.available(), true)
  assert.equal((await port.catalog()).choices.length, 2)
  assert.deepEqual(port.defaultSelection(), { provider: 'omni', model: 'claude', reasoningEffort: 'low' })
  assert.equal(await port.check({ provider: 'omni', model: 'codex' }), null)
  assert.equal(await port.check({ provider: 'omni', model: 'gone' }), 'model gone was retired')
  assert.deepEqual(calls, [{ provider: 'omni', model: 'codex' }, { provider: 'omni', model: 'gone' }])
  assert.equal(createModelsPort({ get: () => undefined }).available(), false)
  assert.equal(createModelsPort({ get: () => undefined }).defaultSelection(), null)
})
