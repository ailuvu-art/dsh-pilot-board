import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveKey, memoryTable, newProjectRecord, fromDomain, DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC } from '../../src/store.mjs'

test('memory table round-trips records', async () => {
  const t = memoryTable()
  const rec = newProjectRecord({ projectId: 'p', commonDir: '/x/.git', repoName: 'x', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1)
  await t.put('p', rec)
  assert.equal(t.get('p'), rec)
  assert.deepEqual([...t.entries()].map(([k]) => k), ['p'])
  assert.equal(t.size, 1)
})

test('fromDomain binds the project and revision tables separately', () => {
  const projects = memoryTable()
  const revisions = memoryTable()
  const h = fromDomain({ table: n => ({ projects, revisions })[n], close: async () => {} })
  assert.equal(h.table, projects)
  assert.equal(h.revisions, revisions)
  assert.equal(typeof h.close, 'function')
})

test('the archive domain opens lazily: never on load, once on the first put, with the encoded key', async () => {
  const archives = memoryTable()
  const specs = []
  const opened = []
  const h = fromDomain({ table: () => memoryTable(), close: async () => {} }, {
    spec: () => ({ name: `${ARCHIVE_DOMAIN_SPEC.name}`, marker: specs.length++ }),
    open: async (spec) => {
      opened.push(spec)
      return { table: (name) => { assert.equal(name, 'archives'); return archives }, close: async () => {} }
    },
  })
  assert.equal(typeof h.table, 'object', 'the active table handle is exposed directly')
  assert.deepEqual(opened, [], 'opening/wrapping the active domain never opens the archive')
  assert.equal(h.archives.isOpen(), false)

  const event = { seq: 7, taskId: 'M1.1', kind: 'note', actor: 'agent', text: 'x', at: 1 }
  const logical = JSON.stringify(['p1', 'M1.1', 7])
  await h.archives.put(logical, event)
  assert.equal(opened.length, 1, 'the first put opens the archive domain')
  await h.archives.put(logical, event)
  assert.equal(opened.length, 1, 'later puts reuse the open domain')
  const [[physical]] = [...archives.entries()]
  assert.match(physical, /^ev_[A-Za-z0-9_-]+$/, 'physical key is valid on every DSH backend')
  assert.deepEqual(JSON.parse(Buffer.from(physical.slice(3), 'base64url').toString('utf8')), ['p1', 'M1.1', 7])
  assert.deepEqual(h.archives.get(logical), event)
  assert.equal(h.archives.isOpen(), true)
})

test('a failed archive open is not cached; the next put retries it', async () => {
  let attempts = 0
  const h = fromDomain({ table: () => memoryTable(), close: async () => {} }, {
    spec: () => ({}),
    open: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('domain already-open')
      return { table: () => memoryTable(), close: async () => {} }
    },
  })
  await assert.rejects(h.archives.put('["p","M1.1",1]', {}), /already-open/)
  await h.archives.put('["p","M1.1",1]', {})
  assert.equal(attempts, 2)
})

test('archiveKey is deterministic and injective on tuples', () => {
  assert.equal(archiveKey('p', 'M1.1', 1), archiveKey('p', 'M1.1', 1))
  const keys = new Set([
    archiveKey('p', 'M1.1', 1), archiveKey('p', 'M1.1', 2), archiveKey('p', 'M1.2', 1), archiveKey('q', 'M1.1', 1),
    // Tuple-boundary confusions must not collide.
    archiveKey('a","b', 'c', 1), archiveKey('a', 'b","c', 1), archiveKey('a', 'b', 1),
  ])
  assert.equal(keys.size, 7)
  for (const key of keys) assert.match(key, /^ev_[A-Za-z0-9_-]+$/)
})

test('Milestone/Task schema uses fresh v2 domains so old planId records are never opened', () => {
  assert.equal(DOMAIN_SPEC.name, 'dsh_roadmap_board_v2')
  assert.equal(ARCHIVE_DOMAIN_SPEC.name, 'dsh_roadmap_board_archive_v2')
})
