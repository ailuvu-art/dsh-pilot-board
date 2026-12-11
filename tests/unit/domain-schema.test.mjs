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
import { ledgerEventSchema, projectRecordSchema, feedbackRecordSchema, agentMappingSchema, agentDelegationSchema, legacyRevisionSchemas } from '../../src/domain.mjs'
import { agentDirectoryDocSchema } from '../../src/features/agents/schema.mjs'
import { qaBlobSchema, qaEvidenceSchema, qaReportSchema } from '../../src/features/qa-reports/schema.mjs'
import { roadmapDocSchema } from '../../src/core/roadmap-doc.mjs'
import { parseBundle, serializeBundle } from '../../src/core/roadmap-bundle.mjs'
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

test('passive schemas keep legacy questions and revision/artifact tables readable on disk', { skip }, () => {
  const withQuestions = {
    ...record([claim]),
    questions: [{
      id: 'q1', taskId: 'M1.1', sessionId: 's1', text: 'Old question?', at: 1,
      reply: { text: 'Answered', messageId: 'm1', status: 'delivered', reason: null },
      acknowledgment: { text: 'ack', at: 2 },
    }],
  }
  const parsed = projectRecordSchema(z).parse(withQuestions)
  assert.deepEqual(parsed.questions, withQuestions.questions)
  for (const status of ['in_progress', 'failed', 'uncertain', 'delivered']) {
    const question = { ...withQuestions.questions[0], reply: { ...withQuestions.questions[0].reply, status } }
    assert.deepEqual(projectRecordSchema(z).parse({ ...withQuestions, questions: [question] }).questions, [question])
  }

  const legacy = legacyRevisionSchemas(z)
  const revId = '11111111-1111-4111-8111-111111111111'
  const artId = '22222222-2222-4222-8222-222222222222'
  const fbId = '33333333-3333-4333-8333-333333333333'
  assert.equal(legacy.revision.parse({ id: revId, projectId: 'p', taskId: 'M1.1', type: 'spec', author: 's1', content: '# Spec', number: 1, at: 1 }).id, revId)
  assert.equal(legacy.decision.parse({ revisionId: revId, projectId: 'p', taskId: 'M1.1', entries: [{ version: 1, decision: 'approve', reason: null, actor: 'human', at: 2 }] }).revisionId, revId)
  assert.equal(legacy.artifact.parse({ id: artId, projectId: 'p', taskId: 'M1.1', revisionId: revId, kind: 'html', title: 'Mock', content: '<p>ok</p>', author: 's1', at: 3 }).id, artId)
  assert.equal(legacy.revisionFeedback.parse({ id: fbId, projectId: 'p', taskId: 'M1.1', revisionId: revId, artifactId: artId, text: 'Looks good', actor: 'human', at: 4 }).id, fbId)
})

test('ProjectRecord keeps roadmapSource and configVersion (M12.2); older records still validate', { skip }, () => {
  const schema = projectRecordSchema(z)
  const stored = { ...record([claim]), roadmapSource: 'db', configVersion: 3 }
  assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(stored))), stored)
  assert.deepEqual(schema.parse(record([claim])), record([claim]))
  assert.equal(schema.safeParse({ ...stored, roadmapSource: 'svn' }).success, false)
  assert.equal(schema.safeParse({ ...stored, configVersion: 0 }).success, false)
})

test('AgentDirectoryDoc keeps every field at the maximum accepted values (M12.4); one over is refused', { skip }, () => {
  const agent = i => ({ name: `a${i}`, description: 'd'.repeat(1024), body: 'b'.repeat(16 * 1024), extra: Array.from({ length: 50 }, () => 'x'.repeat(1024)), fileHash: i % 2 ? null : 'h', updatedAt: i })
  const doc = { projectId: 'p', version: 3, agents: Array.from({ length: 100 }, (_, i) => agent(i)), importedAt: 1, exportedAt: null, updatedAt: 2 }
  assert.deepEqual(agentDirectoryDocSchema(z).parse(doc), doc)
  assert.throws(() => agentDirectoryDocSchema(z).parse({ ...doc, agents: [...doc.agents, agent(100)] }))
  assert.throws(() => agentDirectoryDocSchema(z).parse({ ...doc, agents: [{ ...agent(1), body: 'b'.repeat(16 * 1024 + 1) }] }))
  assert.throws(() => agentDirectoryDocSchema(z).parse({ ...doc, version: 0 }))
})

test('ProjectRecord keeps bundleSync and qaEvidenceSchema keeps syncedWithoutBlob', { skip }, () => {
  const pSchema = projectRecordSchema(z)
  const withBundleSync = {
    ...record([claim]),
    roadmapSource: 'db',
    bundleSync: { bundleHash: 'a'.repeat(64), localBundleHash: 'd'.repeat(64), treeSha: 'b'.repeat(40), baseCommit: 'c'.repeat(40), at: 42 },
  }
  assert.deepEqual(pSchema.parse(JSON.parse(JSON.stringify(withBundleSync))), withBundleSync)
  const unbornSync = {
    ...record([]),
    bundleSync: { bundleHash: 'a'.repeat(64), treeSha: null, baseCommit: null, at: 0 },
  }
  assert.deepEqual(pSchema.parse(JSON.parse(JSON.stringify(unbornSync))), unbornSync)

  const evSchema = qaEvidenceSchema(z)
  const evBase = {
    id: '660e8400-e29b-41d4-a716-446655440002',
    projectId: 'p',
    taskId: 'M1.1',
    reportId: '550e8400-e29b-41d4-a716-446655440000',
    title: 'screen.png',
    kind: 'image',
    mediaType: 'image/png',
    length: 1024,
    blob: `sha256-${'b'.repeat(64)}`,
    at: 10,
  }
  assert.deepEqual(evSchema.parse({ ...evBase, syncedWithoutBlob: true }), { ...evBase, syncedWithoutBlob: true })
  assert.deepEqual(evSchema.parse(evBase), evBase)
  assert.equal(evSchema.safeParse({ ...evBase, syncedWithoutBlob: false }).success, false)
})

test('ProjectRecord keeps syncMode, remoteName and originPush (M17.1); older records still validate', { skip }, () => {
  const schema = projectRecordSchema(z)
  const stored = {
    ...record([claim]),
    syncMode: 'origin',
    remoteName: 'upstream',
    originPush: {
      outcome: 'failed',
      reason: '! [rejected] main -> main (non-fast-forward)',
      at: 42,
      commit: 'a'.repeat(40),
      branch: 'main',
      remote: 'upstream',
    },
  }
  assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(stored))), stored)
  assert.deepEqual(schema.parse(record([claim])), record([claim]))
  assert.equal(schema.safeParse({ ...stored, syncMode: 'remote' }).success, false)
  assert.equal(schema.safeParse({ ...stored, originPush: { ...stored.originPush, outcome: 'ok' } }).success, false)
})

test('parseBundle output validates cleanly through real storage domain Zod schemas', { skip }, async () => {
  const reportId = '550e8400-e29b-41d4-a716-446655440000'
  const textEvId = '660e8400-e29b-41d4-a716-446655440001'
  const imgEvId = '660e8400-e29b-41d4-a716-446655440002'
  const doc = {
    projectId: 'p1', version: 1, title: 'Bundle Zod', preamble: '## Allowed',
    milestones: [{
      id: 'M1', title: 'One', description: '', dropped: null,
      tasks: [
        { id: 'M1.1', title: 'Done', description: '', doneWhen: 'ok', depends: [], feedbackId: null },
        { id: 'M1.2', title: 'Active', description: '', doneWhen: 'ok', depends: ['M1.1'], feedbackId: null },
      ],
    }],
    importedFrom: null, updatedAt: 100,
  }
  const baseRecord = {
    projectId: 'p1', commonDir: '/c', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
    events: [
      { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's1', worktree: '/wt', branch: 'task/m1-1', at: 10 },
      { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'done', at: 20 },
      { seq: 3, taskId: 'M1.1', kind: 'integrate', actor: 'human', outcome: 'merged', commit: 'a'.repeat(40), text: 'merged', at: 30 },
      { seq: 4, taskId: 'M1.1', kind: 'approve', actor: 'human', at: 40 },
      { seq: 5, taskId: 'M1.2', kind: 'claim', actor: 'agent', sessionId: 's2', branch: 'task/m1-2', at: 50 },
    ],
    updatedAt: 100,
  }
  const qaReports = [{
    id: reportId, projectId: 'p1', taskId: 'M1.1', commit: 'a'.repeat(40), build: null, branch: 'task/m1-1', summary: 'ok', author: 'qa', at: 25,
    results: [{
      criterion: 'ok', result: 'pass', note: null,
      evidence: [
        { id: textEvId, title: 'log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: 2 },
        { id: imgEvId, title: 'img', kind: 'image', mediaType: 'image/png', length: 99 },
      ],
    }],
  }]
  const qaEvidence = [
    { id: textEvId, projectId: 'p1', taskId: 'M1.1', reportId, title: 'log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: 2, blob: `sha256-${'0'.repeat(64)}`, at: 25 },
    { id: imgEvId, projectId: 'p1', taskId: 'M1.1', reportId, title: 'img', kind: 'image', mediaType: 'image/png', length: 99, blob: `sha256-${'f'.repeat(64)}`, at: 25 },
  ]
  const feedbackRows = [{
    id: 'fb_1', projectId: 'p1', milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'Follow up',
    category: 'bug', actor: 'board', createdAt: 45, version: 2, status: 'linked',
    resolution: { actor: 'board', at: 46, targetTaskId: 'M1.2' }, conversion: null,
    retiredTaskIds: [], sessions: [{ sessionId: 'local-sess', at: 45 }],
  }]
  const serialized = await serializeBundle({ doc, record: baseRecord, feedbackRows, qaReports, qaEvidence, getBlobContent: async () => 'ok' })
  const hydrated = parseBundle(serialized.files, { projectId: 'p2', now: 500 })

  assert.deepEqual(roadmapDocSchema(z).parse(hydrated.doc), hydrated.doc)
  const recB = {
    projectId: 'p2', commonDir: '/c2', repoName: 'r', baseBranch: hydrated.settings.baseBranch, roadmapPath: 'ROADMAP.md',
    verifyCommand: hydrated.settings.verifyCommand, pilotConfig: hydrated.settings.pilotConfig, roadmapSource: 'db',
    bundleSync: { bundleHash: hydrated.bundleHash, localBundleHash: hydrated.bundleHash, treeSha: null, baseCommit: null, at: 500 },
    events: hydrated.events, updatedAt: 500,
  }
  assert.deepEqual(projectRecordSchema(z).parse(recB), recB)
  for (const f of hydrated.feedbackRows) assert.deepEqual(feedbackRecordSchema(z).parse(f), f)
  for (const r of hydrated.qaReports) assert.deepEqual(qaReportSchema(z).parse(r), r)
  for (const e of hydrated.qaEvidence) assert.deepEqual(qaEvidenceSchema(z).parse(e), e)
  for (const b of hydrated.qaBlobs) assert.deepEqual(qaBlobSchema(z).parse(b), b)
})
