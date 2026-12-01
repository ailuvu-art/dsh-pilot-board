import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { memoryTable } from '../../src/core/store.mjs'
import { createProposalStore } from '../../src/features/master/proposals.mjs'
import { masterProposalSchema, masterSessionSchema } from '../../src/features/master/schema.mjs'

/** zod is an optional peer: resolve it locally, else from a DSH checkout (same as domain-schema.test.mjs). */
function resolveZod() {
  try {
    const zod = createRequire(import.meta.url)('zod')
    return zod.z ?? zod
  } catch {}
  const here = path.dirname(fileURLToPath(import.meta.url))
  const roots = [process.env.DSH_CHECKOUT, path.resolve(here, '../../../deepseek-harness'), path.resolve(here, '../../../../deepseek-harness')].filter(Boolean)
  for (const root of roots) {
    for (const anchor of [path.join(root, 'packages/storage/storage-domain/package.json'), path.join(root, 'package.json')]) {
      if (!existsSync(anchor)) continue
      try {
        const zod = createRequire(anchor)('zod')
        return zod.z ?? zod
      } catch {}
    }
  }
  return null
}
const z = resolveZod()

let n = 0
const fixture = () => createProposalStore({ table: memoryTable(), now: () => 1000, createId: () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}` })
const input = { projectId: 'p', sessionId: 's1', kind: 'milestone-drop', payload: { milestoneId: 'M2', reason: 'x', date: '2026-12-01' },
  summary: 'Drop M2', diff: '--- a\n', baseCommit: 'abc', fileHash: 'h1', afterHash: 'h2', warnings: [] }

test('create → pending; close once; a second close is proposal-closed', async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.equal(p.status, 'pending')
  assert.deepEqual(JSON.parse(p.payload), input.payload)
  const done = await store.close('p', p.id, { status: 'applied', commit: 'def' })
  assert.deepEqual([done.status, done.commit, done.closedAt], ['applied', 'def', 1000])
  await assert.rejects(store.close('p', p.id, { status: 'rejected' }), { code: 'proposal-closed' })
})

test('get checks the project; unknown ids are unknown-proposal', async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.throws(() => store.get('other', p.id), { code: 'unknown-proposal' })
  assert.throws(() => store.get('p', 'nope'), { code: 'unknown-proposal' })
})

test('staleAllOf closes only pending proposals of that session', async () => {
  const store = fixture()
  const a = await store.create(input)
  const b = await store.create({ ...input, sessionId: 's2' })
  assert.equal(await store.staleAllOf('p', 's1', 'New conversation'), 1)
  assert.equal(store.get('p', a.id).status, 'stale')
  assert.equal(store.get('p', b.id).status, 'pending')
})

test('schemas accept stored rows unchanged', { skip: z ? false : 'zod not resolvable; set DSH_CHECKOUT' }, async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.deepEqual(masterProposalSchema(z).parse(p), p)
  const session = { projectId: 'p', sessionId: 's1', previous: [], model: { kind: 'default' }, sessionModel: null, updatedAt: 1 }
  assert.deepEqual(masterSessionSchema(z).parse(session), session)
})

test('close accepts only applied, rejected or stale; create needs a payload', async () => {
  const store = fixture()
  const p = await store.create(input)
  await assert.rejects(store.close('p', p.id, { status: 'pending' }), { code: 'proposal-invalid' })
  await assert.rejects(store.close('p', p.id, { status: 'bogus' }), { code: 'proposal-invalid' })
  assert.equal(store.get('p', p.id).status, 'pending')
  await assert.rejects(store.create({ ...input, payload: undefined }), { code: 'proposal-invalid' })
})
