import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable, newProjectRecord, fromDomain } from '../../src/store.mjs'

test('memory table round-trips records', async () => {
  const t = memoryTable()
  const rec = newProjectRecord({ projectId: 'p', commonDir: '/x/.git', repoName: 'x', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1)
  await t.put('p', rec)
  assert.equal(t.get('p'), rec)
  assert.deepEqual([...t.entries()].map(([k]) => k), ['p'])
  assert.equal(t.size, 1)
})

test('fromDomain opens the projects table', () => {
  const seen = []
  const h = fromDomain({ table: n => { seen.push(n); return {} }, close: async () => {} })
  assert.deepEqual(seen, ['projects'])
  assert.equal(typeof h.close, 'function')
})
