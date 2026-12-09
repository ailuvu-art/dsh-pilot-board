/** Pure sync-state table for `classifySyncStatus` (spec 2026-12-08 §3.3). */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { classifySyncStatus } from '../../src/features/project-sync/model.mjs'

const GIT = 'g'.repeat(64)
const LOCAL = 'l'.repeat(64)
const NEXT = 'n'.repeat(64)

test('classifySyncStatus covers uninitialized, synced, ahead, behind and diverged', () => {
  const cases = [
    ['uninitialized', { localHash: LOCAL, gitHash: null }],
    ['synced', { localHash: GIT, gitHash: GIT }],
    ['synced', { localHash: LOCAL, gitHash: GIT, bundleSync: { bundleHash: GIT, localBundleHash: LOCAL } }],
    ['ahead', { localHash: NEXT, gitHash: GIT, bundleSync: { bundleHash: GIT, localBundleHash: LOCAL } }],
    ['behind', { localHash: LOCAL, gitHash: NEXT, bundleSync: { bundleHash: GIT, localBundleHash: LOCAL } }],
    ['diverged', { localHash: NEXT, gitHash: LOCAL, bundleSync: { bundleHash: GIT, localBundleHash: LOCAL } }],
    ['diverged', { localHash: LOCAL, gitHash: GIT, bundleSync: null }],
  ]
  for (const [expected, input] of cases) {
    assert.equal(classifySyncStatus(input), expected, JSON.stringify(input))
  }
})

test('classifySyncStatus treats a bundleSync without localBundleHash as the pre-sanitization record', () => {
  assert.equal(classifySyncStatus({
    localHash: NEXT,
    gitHash: GIT,
    bundleSync: { bundleHash: GIT },
  }), 'ahead')
  assert.equal(classifySyncStatus({
    localHash: GIT,
    gitHash: NEXT,
    bundleSync: { bundleHash: GIT },
  }), 'behind')
})
