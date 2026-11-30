/** M5.1: the QA evidence content domain opens lazily and recovers like the other lazy domains (src/core/store.mjs). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { RoadmapError } from '../../src/core/errors.mjs'
import { fromDomain, memoryTable } from '../../src/core/store.mjs'

/** A domain double whose open and table calls can be made to fail. */
function failingDomain() {
  const state = { opens: 0, closes: 0, openError: null, opError: null }
  const kv = memoryTable()
  const opener = {
    spec: () => ({ name: 'dsh_roadmap_board_qa_blobs_v1' }),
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

test('the QA blob domain stays closed on load, opens on first use, retries, drops a dead handle, and closes with the store', async () => {
  const { state, opener } = failingDomain()
  const h = fromDomain({ table: () => ({}), close: async () => {} }, undefined, undefined, undefined, opener)
  assert.equal(h.qaBlobs.isOpen(), false, 'a board load never opens evidence storage')
  assert.equal(state.opens, 0)
  state.openError = storageError('already-open')
  await assert.rejects(h.qaBlobs.get('sha256-x'), error => error instanceof RoadmapError && error.code === 'unavailable' && error.status === 503)
  state.openError = null
  await h.qaBlobs.put('sha256-x', { content: 'c' })
  assert.equal(h.qaBlobs.isOpen(), true)
  assert.equal(state.opens, 2, 'a failed open is retried')
  state.opError = storageError('closed')
  await assert.rejects(h.qaBlobs.get('sha256-x'), { code: 'unavailable' })
  state.opError = null
  assert.equal(h.qaBlobs.isOpen(), false, 'a dead handle is dropped')
  assert.equal((await h.qaBlobs.get('sha256-x')).content, 'c')
  assert.equal(state.opens, 3)
  await h.close()
  assert.equal(h.qaBlobs.isOpen(), false)
  await assert.rejects(h.qaBlobs.get('sha256-x'), { code: 'unavailable' })
  assert.equal(state.opens, 3, 'never reopened after close')
})
