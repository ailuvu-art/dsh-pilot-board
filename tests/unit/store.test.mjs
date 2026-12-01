import test from 'node:test'
import { RoadmapError } from '../../src/core/errors.mjs'
import assert from 'node:assert/strict'
import { agentTables, lazyAgentTables, archiveKey, feedbackKey, feedbackTable, memoryTable, newProjectRecord, fromDomain, DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC, FEEDBACK_DOMAIN_SPEC } from '../../src/core/store.mjs'

test('memory table round-trips records', async () => {
  const t = memoryTable()
  const rec = newProjectRecord({ projectId: 'p', commonDir: '/x/.git', repoName: 'x', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1)
  await t.put('p', rec)
  assert.equal(t.get('p'), rec)
  assert.deepEqual([...t.entries()].map(([k]) => k), ['p'])
  assert.equal(t.size, 1)
})

test('fromDomain binds projects without exposing or requesting legacy table handles', () => {
  const projects = memoryTable()
  const requested = []
  const h = fromDomain({ table: name => { requested.push(name); return projects }, close: async () => {} })
  assert.equal(h.table, projects)
  for (const name of ['revisions', 'decisions', 'artifacts', 'revisionFeedback']) assert.equal(Object.hasOwn(h, name), false)
  for (const name of ['revisions', 'decisions', 'artifacts', 'revision_feedback']) assert.equal(requested.includes(name), false)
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

/** A feedback domain double whose open and table calls can be made to fail. */
function failingFeedbackDomain() {
  const state = { opens: 0, closes: 0, openError: null, opError: null }
  const kv = memoryTable()
  const opener = {
    spec: () => ({ name: FEEDBACK_DOMAIN_SPEC.name }),
    open: async () => {
      state.opens += 1
      if (state.openError) throw state.openError
      const fail = () => { if (state.opError) throw state.opError }
      return {
        table: () => ({
          get: key => { fail(); return kv.get(key) },
          entries: () => { fail(); return kv.entries() },
          put: async (key, value) => { fail(); await kv.put(key, value) },
        }),
        close: async () => { state.closes += 1 },
      }
    },
  }
  return { state, opener }
}

const storageError = (code) => Object.assign(new Error(`storage says ${code}`), { code })

const unavailable = (error) => {
  assert.ok(error instanceof RoadmapError, `expected RoadmapError, got ${error}`)
  assert.equal(error.code, 'feedback-unavailable')
  assert.equal(error.status, 503)
  return true
}

test('feedback storage: a failed open is a retryable feedback-unavailable 503', async () => {
  const { state, opener } = failingFeedbackDomain()
  const h = fromDomain({ table: () => ({}), close: async () => {} }, undefined, opener)
  state.openError = storageError('already-open')
  await assert.rejects(h.feedback.list('p'), unavailable)
  state.openError = null
  assert.deepEqual(await h.feedback.list('p'), [])
  assert.equal(state.opens, 2)
})

test('feedback storage: a table failure is 503; closed or unknown-state drops the handle so the next call reopens', async () => {
  const { state, opener } = failingFeedbackDomain()
  const h = fromDomain({ table: () => ({}), close: async () => {} }, undefined, opener)
  await h.feedback.put({ id: 'a', projectId: 'p' })
  assert.equal(state.opens, 1)

  state.opError = storageError('io-error')
  await assert.rejects(h.feedback.get('p', 'a'), unavailable)
  state.opError = null
  assert.equal((await h.feedback.get('p', 'a')).id, 'a')
  assert.equal(state.opens, 1, 'an ordinary failure keeps the open handle')

  for (const code of ['closed', 'unknown-state']) {
    const before = state.opens
    state.opError = storageError(code)
    await assert.rejects(h.feedback.put({ id: 'b', projectId: 'p' }), unavailable)
    state.opError = null
    assert.equal(h.feedback.isOpen(), false, `${code} drops the cached handle`)
    assert.deepEqual((await h.feedback.list('p')).map(row => row.id), ['a'])
    assert.equal(state.opens, before + 1, `${code}: the next call reopens`)
  }
  assert.equal(state.closes, 2, 'each dropped handle is closed before reopening')
})

test('feedback storage: after close, calls are feedback-unavailable and never reopen the domain', async () => {
  const { state, opener } = failingFeedbackDomain()
  const h = fromDomain({ table: () => ({}), close: async () => {} }, undefined, opener)
  await h.feedback.put({ id: 'a', projectId: 'p' })
  await h.close()
  assert.equal(state.closes, 1)
  await assert.rejects(h.feedback.list('p'), unavailable)
  await assert.rejects(h.feedback.put({ id: 'b', projectId: 'p' }), unavailable)
  assert.equal(state.opens, 1, 'no new open after close')
  assert.equal(h.feedback.isOpen(), false)
})

test('agent tables: mappings per project and agent; delegations by child session', async () => {
  const tables = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  await tables.putMapping({ projectId: 'p1', agent: 'qa', kind: 'default', updatedAt: 1 })
  await tables.putMapping({ projectId: 'p2', agent: 'qa', kind: 'route', provider: 'omni', model: 'codex', updatedAt: 2 })
  assert.equal((await tables.getMapping('p1', 'qa')).kind, 'default')
  assert.equal((await tables.getMapping('p2', 'qa')).model, 'codex')
  assert.deepEqual((await tables.listMappings('p1')).map(row => row.agent), ['qa'])
  await tables.deleteMapping('p1', 'qa')
  assert.equal(await tables.getMapping('p1', 'qa'), undefined)
  await tables.putDelegation({ projectId: 'p1', taskId: 'M1.1', agent: 'qa', parentSessionId: 's1', childSessionId: 'c1', childName: 'agent-1', provider: 'omni', model: 'codex', at: 3 })
  assert.deepEqual((await tables.listDelegations()).map(row => row.childSessionId), ['c1'])
})

test('agent storage opens lazily and reports failures as agents-unavailable', async () => {
  let opens = 0
  const kv = { mappings: memoryTable(), delegations: memoryTable() }
  const lazy = lazyAgentTables({ spec: () => ({}), open: async () => { opens += 1; return { table: name => kv[name], close: async () => {} } } })
  assert.equal(lazy.isOpen(), false)
  assert.equal(await lazy.getMapping('p1', 'qa'), undefined)
  assert.equal(opens, 1)
  const failing = lazyAgentTables({ spec: () => ({}), open: async () => { throw new Error('disk') } })
  await assert.rejects(failing.listMappings('p1'), error => error.code === 'agents-unavailable' && error.status === 503)
})
