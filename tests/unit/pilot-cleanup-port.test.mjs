import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSessionsPort } from '../../src/core/lifecycle.mjs'

const port = registry => createSessionsPort({ get: name => (name === 'workspaceRegistry' ? registry : undefined) }, { tracker: { isBusy: () => false }, deliver: async () => ({ ok: true }), cwdOf: async () => null })

test('archive asks the workspace registry without stopping running work', async () => {
  const calls = []
  const result = await port({ archiveSession: async (...args) => { calls.push(args) } }).archive('s1')
  assert.deepEqual(result, { ok: true, message: '' })
  assert.deepEqual(calls, [['s1']])
})

test('a refused archive is reported, not thrown', async () => {
  const result = await port({ archiveSession: async () => { throw new Error('Session s1 is active: turn') } }).archive('s1')
  assert.deepEqual(result, { ok: false, message: 'Session s1 is active: turn' })
})

test('a Host without the registry reports archiving as unavailable', async () => {
  const result = await port(undefined).archive('s1')
  assert.equal(result.ok, false)
  assert.match(result.message, /cannot archive sessions/)
})
