import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PILOTS_DOMAIN_SPEC } from '../../src/core/store.mjs'

test('pilot storage uses a name accepted by DSH storage domains', () => {
  assert.match(PILOTS_DOMAIN_SPEC.name, /^[a-z][a-z0-9_]*$/)
})
