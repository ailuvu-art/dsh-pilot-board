import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveKey, feedbackKey, feedbackTable, memoryTable, newProjectRecord, fromDomain, DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC, FEEDBACK_DOMAIN_SPEC } from '../../src/store.mjs'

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

test('feedbackKey is deterministic, injective, and valid on the per-record JSON backend', () => {
  assert.equal(feedbackKey('p', 'a'), feedbackKey('p', 'a'))
  assert.notEqual(feedbackKey('p/a', 'b'), feedbackKey('p', 'a/b'))
  assert.match(feedbackKey('p 1/x', 'fb_ü'), /^[a-zA-Z0-9_-]+$/)
})

test('feedbackTable keeps rows per project and round-trips them', async () => {
  const t = feedbackTable(memoryTable())
  const row = { id: 'a', projectId: 'p1', text: 'x' }
  await t.put(row)
  await t.put({ id: 'a', projectId: 'p2', text: 'y' })
  assert.deepEqual(await t.get('p1', 'a'), row)
  assert.equal(await t.get('p1', 'missing'), undefined)
  assert.deepEqual((await t.list('p1')).map(r => r.text), ['x'])
  assert.deepEqual((await t.list('p2')).map(r => r.text), ['y'])
})

test('the feedback domain opens lazily on first use, retries a failed open, and closes with the store', async () => {
  const opened = []
  let failNext = true
  let closed = 0
  const kv = memoryTable()
  const h = fromDomain({ table: () => ({}), close: async () => {} }, undefined, {
    spec: () => ({ name: FEEDBACK_DOMAIN_SPEC.name }),
    open: async (spec) => {
      opened.push(spec.name)
      if (failNext) { failNext = false; throw new Error('busy') }
      return { table: name => (name === 'feedback' ? kv : null), close: async () => { closed += 1 } }
    },
  })
  assert.deepEqual(opened, [])
  assert.equal(h.feedback.isOpen(), false)
  await assert.rejects(h.feedback.list('p'), /busy/)
  await h.feedback.put({ id: 'a', projectId: 'p' })
  assert.deepEqual(opened, [FEEDBACK_DOMAIN_SPEC.name, FEEDBACK_DOMAIN_SPEC.name])
  assert.equal(kv.get(feedbackKey('p', 'a')).id, 'a')
  await h.close()
  assert.equal(closed, 1)
})
