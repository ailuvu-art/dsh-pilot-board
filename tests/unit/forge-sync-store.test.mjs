/** Storage of the forge-sync rows (M17.2; src/core/store.mjs). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CHANGE_REQUESTS_DOMAIN_SPEC, fromDomain, lazyChangeRequestsTable, memoryChangeRequestsTable, memoryTable } from '../../src/core/store.mjs'
import { crKey, emptyRow } from '../../src/features/forge-sync/model.mjs'

const row = (projectId, subject, subjectId) =>
  emptyRow({ projectId, subject, subjectId, label: subjectId, branch: 'b', baseBranch: 'main', sessionId: null, now: 1 })

test('the change-request domain name is accepted by DSH storage domains', () => {
  assert.match(CHANGE_REQUESTS_DOMAIN_SPEC.name, /^[a-z][a-z0-9_]*$/)
  assert.equal(CHANGE_REQUESTS_DOMAIN_SPEC.version, 1)
})

test('memory rows round-trip per tuple and list by project', async () => {
  const kv = memoryTable()
  const table = memoryChangeRequestsTable(kv)
  await table.put(row('p1', 'task', 'M1.1'))
  await table.put(row('p1', 'pilot', 'pilot-1'))
  await table.put(row('p2', 'task', 'M1.1'))
  assert.equal((await table.get('p1', 'task', 'M1.1')).projectId, 'p1')
  assert.equal(await table.get('p1', 'task', 'M9.9'), undefined)
  assert.deepEqual((await table.listByProject('p1')).map(entry => entry.subjectId).sort(), ['M1.1', 'pilot-1'])
  assert.ok(kv.get(crKey('p2', 'task', 'M1.1')), 'the physical key is crKey')
})

test('a row stored under a foreign key is never returned', async () => {
  const kv = memoryTable()
  await kv.put(crKey('p1', 'task', 'M1.1'), row('p1', 'task', 'M1.2'))
  const table = memoryChangeRequestsTable(kv)
  assert.equal(await table.get('p1', 'task', 'M1.1'), undefined)
  assert.deepEqual(await table.listByProject('p1'), [])
})

test('the lazy table opens its domain on first use and maps failures to a retryable 503', async () => {
  const kv = memoryTable()
  let opens = 0
  const lazy = lazyChangeRequestsTable({ spec: () => CHANGE_REQUESTS_DOMAIN_SPEC, open: async (spec) => {
    opens += 1
    assert.equal(spec.name, CHANGE_REQUESTS_DOMAIN_SPEC.name)
    return { table: name => (name === 'change_requests' ? kv : assert.fail(name)), close: async () => {} }
  } })
  assert.equal(lazy.isOpen(), false)
  await lazy.put(row('p1', 'task', 'M1.1'))
  assert.equal((await lazy.get('p1', 'task', 'M1.1')).subjectId, 'M1.1')
  assert.equal((await lazy.listByProject('p1')).length, 1)
  assert.equal(opens, 1)
  await lazy.close()

  const broken = lazyChangeRequestsTable({ spec: () => ({}), open: async () => { throw new Error('disk gone') } })
  await assert.rejects(broken.listByProject('p1'), error => error.code === 'roadmap-store-unavailable' && error.status === 503)
})

test('fromDomain exposes a lazy changeRequests table only when its opener is given', async () => {
  const active = { table: () => memoryTable(), close: async () => {} }
  assert.equal(fromDomain(active).changeRequests, undefined)
  const opener = { spec: () => CHANGE_REQUESTS_DOMAIN_SPEC, open: async () => ({ table: () => memoryTable() }) }
  const store = fromDomain(active, undefined, undefined, undefined, undefined, undefined, undefined, opener)
  assert.equal(store.changeRequests.isOpen(), false)
  assert.deepEqual(await store.changeRequests.listByProject('p1'), [])
  assert.equal(store.changeRequests.isOpen(), true)
  await store.close()
})
