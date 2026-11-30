// The storage layer re-parses every stored record through the domain zod
// schemas on open, and zod strips unknown keys. These tests run the REAL
// schema builders from src/domain.mjs, so a persisted field that the schema
// does not list fails here instead of vanishing after a restart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ledgerEventSchema, projectRecordSchema, agentMappingSchema, agentDelegationSchema } from '../../src/domain.mjs'
import { fold } from '../../src/core/ledger.mjs'

/**
 * zod is an optional peer and is usually not installed in this checkout.
 * Resolve it locally first, then from a DSH checkout (DSH_CHECKOUT, else the
 * sibling `deepseek-harness`), through storage-domain so it is the same zod
 * the storage layer uses.
 */
function resolveZod() {
  const tried = []
  const local = createRequire(import.meta.url)
  try {
    const zod = local('zod')
    return { z: zod.z ?? zod, from: local.resolve('zod') }
  } catch { tried.push('local') }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    process.env.DSH_CHECKOUT,
    path.resolve(here, '../../../deepseek-harness'),
    path.resolve(here, '../../../../deepseek-harness'),
  ].filter(Boolean)
  for (const root of candidates) {
    for (const anchor of [path.join(root, 'packages/storage/storage-domain/package.json'), path.join(root, 'package.json')]) {
      if (!existsSync(anchor)) continue
      try {
        const req = createRequire(anchor)
        const zod = req('zod')
        return { z: zod.z ?? zod, from: req.resolve('zod') }
      } catch { tried.push(anchor) }
    }
  }
  return { z: null, tried }
}

const { z, from, tried } = resolveZod()
const skip = z ? false : `zod not resolvable (tried ${tried.join(', ')}); set DSH_CHECKOUT to a DSH checkout with node_modules`
test('resolves the real zod', { skip }, t => t.diagnostic(`zod from ${from}`))

const claim = { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's1', worktree: '/w', branch: 'b', at: 1 }
const markedBlock = { seq: 2, taskId: 'M1.1', kind: 'block', actor: 'agent', sessionId: 's1', text: 'Which database?', needsHumanInput: true, at: 2 }
const plainBlock = { seq: 2, taskId: 'M1.1', kind: 'block', actor: 'agent', sessionId: 's1', text: 'CI is down', at: 2 }

function record(events, checkpoints) {
  return {
    projectId: 'p', commonDir: '/c', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
    events, updatedAt: 3, ...(checkpoints ? { checkpoints } : {}),
  }
}

test('a marked block event keeps needsHumanInput through the stored project record', { skip }, () => {
  const loaded = projectRecordSchema(z).parse(record([claim, markedBlock]))
  assert.equal(loaded.events[1].needsHumanInput, true)
  assert.equal(fold(loaded.events).get('M1.1').needsHumanInput, true)
})

test('a marked block event keeps needsHumanInput through the archive table', { skip }, () => {
  assert.equal(ledgerEventSchema(z).parse(markedBlock).needsHumanInput, true)
})

test('a checkpoint state carrying the marker keeps it after a reload', { skip }, () => {
  const { events: _events, ...state } = fold([claim, markedBlock]).get('M1.1')
  assert.equal(state.needsHumanInput, true)
  const checkpoint = { taskId: 'M1.1', seq: 2, state, lastClaim: { sessionId: 's1', worktree: '/w', branch: 'b' } }
  const loaded = projectRecordSchema(z).parse(record([], [checkpoint]))
  assert.equal(loaded.checkpoints[0].state.needsHumanInput, true)
  assert.equal(loaded.checkpoints[0].state.blockerReason, 'Which database?')
  assert.deepEqual(loaded.checkpoints[0].state.chatSessionIds, ['s1'])
  assert.equal(fold([], loaded.checkpoints).get('M1.1').needsHumanInput, true)
})

test('an old block event and checkpoint without the marker parse unchanged', { skip }, () => {
  assert.deepEqual(ledgerEventSchema(z).parse(plainBlock), plainBlock)
  const oldState = { status: 'done', claim: null, lastSummary: 'x', lastFeedback: null, lastClaimant: 's1', updatedAt: 5 }
  const old = record([claim, plainBlock], [{ taskId: 'M1.1', seq: 2, state: oldState }])
  assert.deepEqual(projectRecordSchema(z).parse(old), old)
})

test('the marker must be exactly true', { skip }, () => {
  assert.throws(() => ledgerEventSchema(z).parse({ ...markedBlock, needsHumanInput: false }))
  assert.throws(() => ledgerEventSchema(z).parse({ ...markedBlock, needsHumanInput: 'yes' }))
})

// M8.2: an integrate event records whether verification is still pending, and
// the folded task state carries it into checkpoints.
const review = [
  claim,
  { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'done', at: 2 },
]
const integrate = { seq: 3, taskId: 'M1.1', kind: 'integrate', actor: 'human', outcome: 'merged', text: 'merged', commit: 'a'.repeat(40), verificationPending: true, at: 3 }

test('an integrate event keeps verificationPending through the stored record and archive', { skip }, () => {
  assert.equal(ledgerEventSchema(z).parse(integrate).verificationPending, true)
  const loaded = projectRecordSchema(z).parse(record([...review, integrate]))
  assert.equal(loaded.events[2].verificationPending, true)
  assert.equal(fold(loaded.events).get('M1.1').verificationPending, true)
})

test('a checkpoint state carrying verificationPending keeps it after a reload', { skip }, () => {
  const { events: _events, ...state } = fold([...review, integrate]).get('M1.1')
  assert.equal(state.verificationPending, true)
  const loaded = projectRecordSchema(z).parse(record([], [{ taskId: 'M1.1', seq: 3, state }]))
  assert.equal(loaded.checkpoints[0].state.verificationPending, true)
})

// M7.2/M7.3: the agents domain rows the agent service writes.
test('agent mapping and delegation rows keep every field', { skip }, () => {
  const route = { projectId: 'p', agent: 'coder', kind: 'route', provider: 'x', model: 'm', reasoningEffort: 'high', updatedAt: 1 }
  const fallback = { projectId: 'p', agent: 'coder', kind: 'default', updatedAt: 2 }
  assert.deepEqual(agentMappingSchema(z).parse(route), route)
  assert.deepEqual(agentMappingSchema(z).parse(fallback), fallback)
  const delegation = { projectId: 'p', taskId: 'M1.1', agent: 'coder', parentSessionId: 's1', childSessionId: 's2', childName: 'coder-1', provider: 'x', model: 'm', reasoningEffort: 'low', at: 3 }
  assert.deepEqual(agentDelegationSchema(z).parse(delegation), delegation)
})
