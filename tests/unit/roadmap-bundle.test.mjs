import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  BUNDLE_FILE_BYTES_MAX,
  BUNDLE_SCHEMA_VERSION,
  SYNCED_SESSION_PREFIX,
  assertBundleBudget,
  bundleHashOf,
  canonicalJson,
  parseBundle,
  serializeBundle,
} from '../../src/core/roadmap-bundle.mjs'
import { SYNCED_SESSION_PREFIX as VIEW_SYNCED_SESSION_PREFIX } from '../../src/core/view.mjs'
import { collectFeedback } from '../../src/core/feedback-text.mjs'
import { fold } from '../../src/core/ledger.mjs'
import { validateDoc } from '../../src/core/roadmap-doc.mjs'
import { memoryBlobTable, memoryTable } from '../../src/core/store.mjs'
import { deriveView, decorateView } from '../../src/core/view.mjs'
import { createQaReports } from '../../src/features/qa-reports/service.mjs'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')

test('assertBundleBudget enforces the per-file and total limits and ignores unowned files', () => {
  const chunk = 'x'.repeat(900 * 1024)
  const invalid = error => error.code === 'bundle-invalid' && error.status === 422
  assert.throws(
    () => assertBundleBudget(new Map([['state/feedback.json', 'x'.repeat(BUNDLE_FILE_BYTES_MAX + 1)]])),
    error => invalid(error) && /state\/feedback\.json/.test(error.message) && /at most/.test(error.message),
  )
  assert.throws(
    () => assertBundleBudget(new Map([
      ['manifest.json', chunk], ['milestones/M1.json', chunk], ['milestones/M2.json', chunk],
      ['milestones/M3.json', chunk], ['state/tasks.json', chunk],
    ])),
    error => invalid(error) && /total limit/.test(error.message),
  )
  assert.doesNotThrow(
    () => assertBundleBudget(new Map([['README.md', 'x'.repeat(BUNDLE_FILE_BYTES_MAX + 1)]]),
      'unowned files are not part of the bundle budget'),
  )
})

test('validateDoc allows arbitrary Markdown headings and bullets when markdownCompat is false', () => {
  const doc = {
    projectId: 'p1',
    version: 1,
    title: 'My Project',
    preamble: 'Intro\n## Free subheading in JSON mode',
    milestones: [{
      id: 'M1',
      title: 'Foundation',
      description: '# Heading inside description\n- Done when: not forged in JSON',
      dropped: null,
      tasks: [{
        id: 'M1.1',
        title: 'Setup',
        description: '### Subheading\n- Depends: free bullet',
        doneWhen: 'Line 1\n- Done when: nested line allowed',
        depends: [],
        feedbackId: null,
      }],
    }],
    importedFrom: null,
    updatedAt: 1000,
  }
  assert.deepEqual(validateDoc(doc, { markdownCompat: false }).errors, [])
  assert.ok(validateDoc(doc, { markdownCompat: true }).errors.length > 0)
})

test('canonicalJson sorts object keys deterministically with 2-space indent and trailing newline', () => {
  assert.equal(BUNDLE_SCHEMA_VERSION, 1)
  assert.equal(SYNCED_SESSION_PREFIX, 'synced:')
  assert.equal(SYNCED_SESSION_PREFIX, VIEW_SYNCED_SESSION_PREFIX)
  const a = canonicalJson({ z: 1, a: { d: 'x', b: [2, 1] }, m: undefined })
  const b = canonicalJson({ a: { b: [2, 1], d: 'x' }, z: 1 })
  assert.equal(a, b)
  assert.ok(a.endsWith('\n'))
  assert.deepEqual(JSON.parse(a), { a: { b: [2, 1], d: 'x' }, z: 1 })
})

test('serializeBundle and parseBundle round-trip structure, settings, tasks, feedback, and QA reports deterministically', async () => {
  const blobText = 'PASS 12/12 checks'
  const blobHash = sha256(blobText)
  const doc = {
    projectId: 'proj_a',
    version: 3,
    title: 'Demo Repo',
    preamble: 'Overview\n### Architecture notes',
    milestones: [{
      id: 'M1',
      title: 'Core',
      description: 'Core milestone',
      dropped: null,
      tasks: [
        { id: 'M1.1', title: 'Done merged task', description: 'Desc 1', doneWhen: 'Tests pass', depends: [], feedbackId: null },
        { id: 'M1.2', title: 'Review task', description: 'Desc 2', doneWhen: 'Reviewed', depends: ['M1.1'], feedbackId: null },
        { id: 'M1.3', title: 'Active on Machine A', description: 'Desc 3', doneWhen: 'Finished', depends: ['M1.1'], feedbackId: 'fb_1' },
      ],
    }],
    importedFrom: null,
    updatedAt: 5000,
  }
  const record = {
    projectId: 'proj_a',
    commonDir: '/Users/alice/repo/.git',
    repoName: 'repo',
    baseBranch: 'main',
    roadmapPath: 'ROADMAP.md',
    verifyCommand: 'npm test',
    pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 15 },
    roadmapSource: 'db',
    updatedAt: 6000,
    events: [
      { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'sess-a1', worktree: '/Users/alice/wt/m1-1', branch: 'task/m1-1', at: 1000 },
      { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'sess-a1', text: 'Implemented M1.1', at: 2000 },
      { seq: 3, taskId: 'M1.1', kind: 'integrate', actor: 'human', outcome: 'merged', commit: 'a'.repeat(40), text: 'Merged M1.1', at: 3000 },
      { seq: 4, taskId: 'M1.1', kind: 'approve', actor: 'human', at: 3100 },
      { seq: 5, taskId: 'M1.2', kind: 'claim', actor: 'agent', sessionId: 'sess-a2', worktree: '/Users/alice/wt/m1-2', branch: 'task/m1-2', at: 4000 },
      { seq: 6, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-a2', text: 'Ready for review', at: 4100 },
      { seq: 7, taskId: 'M1.2', kind: 'feedback', actor: 'human', text: 'Add edge-case test', at: 4200 },
      { seq: 8, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-a2', text: 'Added edge-case test', at: 4300 },
      { seq: 9, taskId: 'M1.3', kind: 'claim', actor: 'agent', sessionId: 'sess-a3', worktree: '/Users/alice/wt/m1-3', branch: 'task/m1-3', at: 4500 },
      { seq: 10, taskId: 'M1.3', kind: 'block', actor: 'agent', sessionId: 'sess-a3', text: 'Need API key', needsHumanInput: true, at: 4600 },
    ],
  }
  const feedbackRows = [{
    id: 'fb_1', projectId: 'proj_a', milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'Follow up',
    category: 'addition', actor: 'board', createdAt: 3500, version: 2, status: 'linked',
    resolution: { actor: 'board', at: 3600, targetTaskId: 'M1.3' }, conversion: null,
    retiredTaskIds: [], sessions: [{ sessionId: 'local-only', at: 3550 }],
  }]
  const reportId = '550e8400-e29b-41d4-a716-446655440000'
  const textEvId = '660e8400-e29b-41d4-a716-446655440001'
  const imgEvId = '660e8400-e29b-41d4-a716-446655440002'
  const qaReports = [{
    id: reportId, projectId: 'proj_a', taskId: 'M1.1', commit: 'a'.repeat(40), build: '0.2.0', branch: 'task/m1-1',
    summary: 'All green', author: 'sess-qa', at: 2500,
    results: [{
      criterion: 'Tests pass', result: 'pass', note: null,
      evidence: [
        { id: textEvId, title: 'test log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: blobText.length },
        { id: imgEvId, title: 'screen.png', kind: 'image', mediaType: 'image/png', length: 20480 },
      ],
    }],
  }]
  const qaEvidence = [
    { id: textEvId, projectId: 'proj_a', taskId: 'M1.1', reportId, title: 'test log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: blobText.length, blob: `sha256-${blobHash}`, at: 2500 },
    { id: imgEvId, projectId: 'proj_a', taskId: 'M1.1', reportId, title: 'screen.png', kind: 'image', mediaType: 'image/png', length: 20480, blob: `sha256-${'b'.repeat(64)}`, at: 2500 },
  ]

  const first = await serializeBundle({
    doc, record, feedbackRows, qaReports, qaEvidence,
    getBlobContent: async key => (key === `sha256-${blobHash}` ? blobText : 'PNG_BINARY_BASE64'),
  })
  const second = await serializeBundle({
    doc, record, feedbackRows, qaReports, qaEvidence,
    getBlobContent: async key => (key === `sha256-${blobHash}` ? blobText : 'PNG_BINARY_BASE64'),
  })
  assert.equal(first.bundleHash, second.bundleHash)
  assert.equal(bundleHashOf(first.files), first.bundleHash)
  for (const [relPath, content] of first.files) {
    assert.equal(content, second.files.get(relPath))
    assert.equal(content.includes('/Users/alice'), false, `${relPath} must not leak local paths`)
    assert.equal(content.includes('local-only'), false, `${relPath} must not leak feedback sessions`)
  }

  // Hydrate onto Machine B (different projectId)
  const hydrated = parseBundle(first.files, { projectId: 'proj_b', now: 9000 })
  assert.equal(hydrated.bundleHash, first.bundleHash)
  assert.equal(hydrated.doc.projectId, 'proj_b')
  assert.equal(hydrated.settings.verifyCommand, 'npm test')
  assert.deepEqual(hydrated.settings.pilotConfig, { superpowers: true, maxGoalRounds: 15 })
  assert.equal(hydrated.qaBlobs.length, 1)
  assert.equal(hydrated.qaEvidence.find(e => e.id === imgEvId).syncedWithoutBlob, true)
  assert.equal(hydrated.qaEvidence.find(e => e.id === imgEvId).blob, `sha256-${'b'.repeat(64)}`)

  const recordB = {
    projectId: 'proj_b', commonDir: '/Users/bob/repo/.git', repoName: 'repo',
    baseBranch: hydrated.settings.baseBranch, roadmapPath: 'ROADMAP.md',
    verifyCommand: hydrated.settings.verifyCommand, roadmapSource: 'db',
    bundleSync: { bundleHash: hydrated.bundleHash, treeSha: '1'.repeat(40), baseCommit: '2'.repeat(40), at: 9000 },
    events: hydrated.events, updatedAt: 9000,
  }
  const statesB = fold(recordB.events)
  assert.equal(statesB.get('M1.1').status, 'done')
  assert.equal(statesB.get('M1.1').lastSummary, 'Implemented M1.1')
  assert.equal(statesB.get('M1.2').status, 'review')
  assert.equal(statesB.get('M1.2').lastFeedback, 'Add edge-case test')
  assert.deepEqual(collectFeedback(statesB.get('M1.2')), ['Add edge-case test'])
  // Machine A's blocked/in_progress task is sanitized to unclaimed todo on Machine B
  assert.equal(statesB.get('M1.3').status, 'todo')
  assert.equal(statesB.get('M1.3').claim, null)

  const viewB = decorateView(deriveView({ title: hydrated.doc.title, milestones: hydrated.doc.milestones, errors: [] }, recordB, { states: statesB, roadmapVersion: 1 }), { states: statesB, record: recordB, unmerged: [] })
  assert.equal(viewB.project.bundleSyncedAt, 9000)
  const t1 = viewB.milestones[0].tasks[0]
  const t2 = viewB.milestones[0].tasks[1]
  const t3 = viewB.milestones[0].tasks[2]
  assert.equal(t1.integration?.commit, 'a'.repeat(40))
  assert.deepEqual(t1.chatSessionIds, [])
  assert.equal(t2.target?.branch, 'task/m1-2')
  assert.deepEqual(t2.chatSessionIds, [])
  assert.equal(t3.target?.branch, 'task/m1-3')
  assert.deepEqual(t3.chatSessionIds, [])
})

test('mark-done, review, and done tasks re-serialize to an identical bundleHash after hydration', async () => {
  const doc = {
    projectId: 'proj_a', version: 1, title: 'Stable', preamble: '',
    milestones: [{
      id: 'M1', title: 'One', description: '', dropped: null,
      tasks: [
        { id: 'M1.1', title: 'Manual done', description: '', doneWhen: 'Done', depends: [], feedbackId: null },
        { id: 'M1.2', title: 'In review', description: '', doneWhen: 'Reviewed', depends: ['M1.1'], feedbackId: null },
        { id: 'M1.3', title: 'Released todo with summary & integration', description: '', doneWhen: 'Clean', depends: [], feedbackId: null },
        { id: 'M1.4', title: 'Review with older failed integration', description: '', doneWhen: 'Fixed', depends: [], feedbackId: null },
      ],
    }],
    importedFrom: null, updatedAt: 1000,
  }
  const record = {
    projectId: 'proj_a', commonDir: '/a/.git', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
    verifyCommand: 'npm run check', pilotConfig: { superpowers: false, maxGoalRounds: 20 }, roadmapSource: 'db', updatedAt: 2000,
    events: [
      { seq: 1, taskId: 'M1.1', kind: 'mark-done', actor: 'human', at: 1100 },
      { seq: 2, taskId: 'M1.2', kind: 'claim', actor: 'agent', sessionId: 's1', branch: 'task/m1-2', at: 1200 },
      { seq: 3, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'v1', at: 1300 },
      { seq: 4, taskId: 'M1.2', kind: 'feedback', actor: 'human', text: 'fix lint', at: 1400 },
      { seq: 5, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'v2', at: 1500 },
      // Case A: status === 'todo' with lastSummary + integration + human release
      { seq: 6, taskId: 'M1.3', kind: 'claim', actor: 'agent', sessionId: 's2', branch: 'task/m1-3', at: 1600 },
      { seq: 7, taskId: 'M1.3', kind: 'submit', actor: 'agent', sessionId: 's2', text: 'Draft M1.3', at: 1650 },
      { seq: 8, taskId: 'M1.3', kind: 'integrate', actor: 'human', outcome: 'conflict', text: 'Rebase conflict', at: 1700 },
      { seq: 9, taskId: 'M1.3', kind: 'release', actor: 'human', at: 1750 },
      // Case B: status === 'review' with integration.at < updatedAt and feedbackList.length === 0
      { seq: 10, taskId: 'M1.4', kind: 'claim', actor: 'agent', sessionId: 's3', branch: 'task/m1-4', at: 1800 },
      { seq: 11, taskId: 'M1.4', kind: 'submit', actor: 'agent', sessionId: 's3', text: 'Ready M1.4', at: 1850 },
      { seq: 12, taskId: 'M1.4', kind: 'integrate', actor: 'human', outcome: 'check-failed', text: 'Tests failed', at: 1900 },
      { seq: 13, taskId: 'M1.4', kind: 'note', actor: 'agent', sessionId: 's3', text: 'Investigating flake', at: 1950 },
    ],
  }
  const exported = await serializeBundle({ doc, record })
  const hydrated = parseBundle(exported.files, { projectId: 'proj_b', now: 99_000 })
  const statesB = fold(hydrated.events)
  assert.equal(statesB.get('M1.1').status, 'done')
  assert.equal(statesB.get('M1.1').events[0].kind, 'mark-done')
  assert.equal(statesB.get('M1.3').status, 'todo')
  assert.equal(statesB.get('M1.3').claim, null)
  assert.equal(statesB.get('M1.3').lastSummary, 'Draft M1.3')
  assert.equal(statesB.get('M1.3').updatedAt, 1750)
  assert.equal(statesB.get('M1.4').status, 'review')
  assert.equal(statesB.get('M1.4').lastSummary, 'Ready M1.4')
  assert.equal(statesB.get('M1.4').updatedAt, 1950)
  assert.equal(statesB.get('M1.4').synced, true, 'a repository claim is marked as synced provenance')
  assert.equal(statesB.get('M1.4').claim.sessionId, 'synced:M1.4')
  assert.equal(statesB.get('M1.3').synced, true, 'a sanitized active task keeps its provenance')
  const reExported = await serializeBundle({
    doc: hydrated.doc,
    record: {
      projectId: 'proj_b', commonDir: '/b/.git', repoName: 'r',
      baseBranch: hydrated.settings.baseBranch, roadmapPath: 'ROADMAP.md',
      verifyCommand: hydrated.settings.verifyCommand, pilotConfig: hydrated.settings.pilotConfig,
      roadmapSource: 'db', events: hydrated.events, updatedAt: 99_000,
    },
  })
  assert.equal(reExported.bundleHash, exported.bundleHash)
})

const SYNC_DOC = {
  projectId: 'proj_a', version: 1, title: 'Sync', preamble: '',
  milestones: [{
    id: 'M1', title: 'One', description: '', dropped: null,
    tasks: [{ id: 'M1.1', title: 'Task', description: '', doneWhen: 'Done', depends: [], feedbackId: null }],
  }],
  importedFrom: null, updatedAt: 1000,
}

/** A synced project record for the single-task fixture above. @param {object[]} events */
function syncRecord(events) {
  return {
    projectId: 'proj_a', commonDir: '/a/.git', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
    roadmapSource: 'db', events, updatedAt: 2000,
  }
}

/** Machine B's record built from the hydrated bundle, ready for a re-serialization. */
function hydratedRecord(hydrated) {
  return {
    projectId: 'proj_b', commonDir: '/b/.git', repoName: 'r',
    baseBranch: hydrated.settings.baseBranch, roadmapPath: 'ROADMAP.md',
    verifyCommand: hydrated.settings.verifyCommand, pilotConfig: hydrated.settings.pilotConfig,
    roadmapSource: 'db', events: hydrated.events, updatedAt: 99_000,
  }
}

async function roundTrip(record) {
  const exported = await serializeBundle({ doc: SYNC_DOC, record })
  const hydrated = parseBundle(exported.files, { projectId: 'proj_b', now: 99_000 })
  const states = fold(hydrated.events)
  const view = decorateView(
    deriveView({ title: hydrated.doc.title, milestones: hydrated.doc.milestones, errors: [] }, hydratedRecord(hydrated), { states, roadmapVersion: 1 }),
    { states, record: hydratedRecord(hydrated), unmerged: [] },
  )
  const reExported = await serializeBundle({ doc: hydrated.doc, record: hydratedRecord(hydrated) })
  return { exported, hydrated, states, view, reExported }
}

test('a cleanly released todo task with a branch hydrates to todo without a synthetic system release', async () => {
  const { exported, hydrated, states, view, reExported } = await roundTrip(syncRecord([
    { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's1', branch: 'task/m1-1', at: 1000 },
    { seq: 2, taskId: 'M1.1', kind: 'release', actor: 'human', at: 1500 },
  ]))
  assert.equal(states.get('M1.1').status, 'todo')
  assert.equal(states.get('M1.1').claim, null)
  assert.equal(states.get('M1.1').lastSummary, null)
  assert.equal(view.milestones[0].tasks[0].target?.branch, 'task/m1-1', 'the branch survives hydration')
  assert.equal(hydrated.events.some(ev => ev.kind === 'release' && ev.actor === 'system'), false,
    'a cleanly released task gets no synthetic system release')
  assert.equal(hydrated.events.some(ev => ev.kind === 'release' && ev.actor === 'human' && ev.at === 1500), true)
  assert.equal(reExported.bundleHash, exported.bundleHash)
})

test('hydrated feedback revisions without a source summary keep lastSummary null instead of "Revision"', async () => {
  const { exported, hydrated, states, reExported } = await roundTrip(syncRecord([
    { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's1', branch: 'task/m1-1', at: 1000 },
    { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's1', at: 1050 },
    { seq: 3, taskId: 'M1.1', kind: 'feedback', actor: 'human', text: 'Fix the edge case', at: 1100 },
    { seq: 4, taskId: 'M1.1', kind: 'release', actor: 'human', at: 1200 },
  ]))
  assert.equal(states.get('M1.1').status, 'todo')
  assert.equal(states.get('M1.1').lastSummary, null)
  assert.deepEqual(collectFeedback(states.get('M1.1')), ['Fix the edge case'])
  assert.equal(hydrated.events.some(ev => ev.kind === 'submit' && ev.text === 'Revision'), false)
  assert.equal(reExported.bundleHash, exported.bundleHash)
})

test('hydrated feedback revisions keep a real source summary on the final submit', async () => {
  const { exported, states, reExported } = await roundTrip(syncRecord([
    { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's1', branch: 'task/m1-1', at: 1000 },
    { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'First draft', at: 1050 },
    { seq: 3, taskId: 'M1.1', kind: 'feedback', actor: 'human', text: 'Tighten it', at: 1100 },
    { seq: 4, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's1', text: 'Final summary', at: 1150 },
    { seq: 5, taskId: 'M1.1', kind: 'release', actor: 'human', at: 1200 },
  ]))
  assert.equal(states.get('M1.1').lastSummary, 'Final summary')
  assert.deepEqual(collectFeedback(states.get('M1.1')), ['Tighten it'])
  assert.equal(reExported.bundleHash, exported.bundleHash)
})

test('oversized text QA evidence (> 4096 bytes) is not inlined and reading missing synced evidence throws 404 qa-evidence-not-synced', async () => {
  const bigText = 'x'.repeat(4097)
  const bigHash = sha256(bigText)
  const reportId = '550e8400-e29b-41d4-a716-446655440010'
  const evId = '660e8400-e29b-41d4-a716-446655440011'
  const doc = {
    projectId: 'p1', version: 1, title: 'QA', preamble: '',
    milestones: [{ id: 'M1', title: 'One', description: '', dropped: null, tasks: [{ id: 'M1.1', title: 'T', description: '', doneWhen: 'ok', depends: [], feedbackId: null }] }],
    importedFrom: null, updatedAt: 100,
  }
  const record = { projectId: 'p1', commonDir: '/g', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md', events: [], updatedAt: 100 }
  const qaReports = [{
    id: reportId, projectId: 'p1', taskId: 'M1.1', commit: 'c'.repeat(40), build: null, branch: null, summary: null, author: 'qa', at: 200,
    results: [{ criterion: 'ok', result: 'pass', note: null, evidence: [{ id: evId, title: 'huge.log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: bigText.length }] }],
  }]
  const qaEvidence = [{ id: evId, projectId: 'p1', taskId: 'M1.1', reportId, title: 'huge.log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: bigText.length, blob: `sha256-${bigHash}`, at: 200 }]

  const bundle = await serializeBundle({ doc, record, qaReports, qaEvidence, getBlobContent: async () => bigText })
  assert.equal(bundle.files.get('state/qa-reports.json').includes(bigText), false)
  const hydrated = parseBundle(bundle.files, { projectId: 'p2', now: 500 })
  assert.equal(hydrated.qaBlobs.length, 0)
  assert.equal(hydrated.qaEvidence[0].syncedWithoutBlob, true)

  const reportsTable = memoryTable()
  const evidenceTable = memoryTable()
  const blobsTable = memoryBlobTable()
  await reportsTable.put(hydrated.qaReports[0].id, hydrated.qaReports[0])
  await evidenceTable.put(hydrated.qaEvidence[0].id, hydrated.qaEvidence[0])
  const qa = createQaReports({
    reports: reportsTable, evidence: evidenceTable, blobs: blobsTable,
    port: { projectForCwd: async () => 'p2', projectGitDir: () => '/g', readView: async () => ({}), republish: () => {}, serialize: (_id, fn) => fn() },
  })
  await assert.rejects(
    () => qa.evidence({ projectId: 'p2', evidenceId: evId }),
    err => err.code === 'qa-evidence-not-synced' && err.status === 404,
  )
})

test('parseBundle rejects missing milestone files, orphan milestone files, duplicate IDs, dependency cycles, and bad task states with 422 bundle-invalid', () => {
  const baseManifest = { schemaVersion: 1, title: 'Bad', preamble: '', milestoneOrder: ['M1'], settings: { baseBranch: 'main', verifyCommand: '' }, updatedAt: 0 }

  // 1. Missing milestone file
  const missingMilestone = new Map([['manifest.json', canonicalJson(baseManifest)]])
  assert.throws(() => parseBundle(missingMilestone, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 2. Orphan milestone file not listed in milestoneOrder
  const m1 = { schemaVersion: 1, id: 'M1', title: 'One', description: '', dropped: null, tasks: [] }
  const m2 = { schemaVersion: 1, id: 'M2', title: 'Two', description: '', dropped: null, tasks: [] }
  const orphanMilestone = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson(m1)],
    ['milestones/M2.json', canonicalJson(m2)],
  ])
  assert.throws(() => parseBundle(orphanMilestone, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 3. Duplicate task IDs
  const dupTasks = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson({
      ...m1,
      tasks: [
        { id: 'M1.1', title: 'A', description: '', doneWhen: 'x', depends: [], feedbackId: null },
        { id: 'M1.1', title: 'B', description: '', doneWhen: 'y', depends: [], feedbackId: null },
      ],
    })],
  ])
  assert.throws(() => parseBundle(dupTasks, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 4. Dependency cycle
  const cycle = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson({
      ...m1,
      tasks: [
        { id: 'M1.1', title: 'A', description: '', doneWhen: 'x', depends: ['M1.2'], feedbackId: null },
        { id: 'M1.2', title: 'B', description: '', doneWhen: 'y', depends: ['M1.1'], feedbackId: null },
      ],
    })],
  ])
  assert.throws(() => parseBundle(cycle, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 5. Malformed task state
  const badState = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson(m1)],
    ['state/tasks.json', canonicalJson({
      schemaVersion: 1,
      tasks: [{
        taskId: 'M1.1', status: 'bogus_status', branch: null, lastSummary: null,
        lastFeedback: null, feedbackHistory: [], blockerReason: null, needsHumanInput: false,
        integration: null, updatedAt: 1,
      }],
    })],
  ])
  assert.throws(() => parseBundle(badState, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 6. Invalid feedback category (outside ['bug', 'addition', 'change'])
  const badCategory = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson(m1)],
    ['state/feedback.json', canonicalJson({
      schemaVersion: 1,
      items: [{
        id: 'fb_bad', milestoneId: 'M1', sourceTaskId: null, category: 'ux',
        text: 'Not in domain enum', actor: 'board', createdAt: 10, version: 1,
        status: 'pending', resolution: null, conversion: null, retiredTaskIds: [],
      }],
    })],
  ])
  assert.throws(() => parseBundle(badCategory, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)

  // 7. Uppercase / non-canonical UUID in QA reports
  const badUuid = new Map([
    ['manifest.json', canonicalJson(baseManifest)],
    ['milestones/M1.json', canonicalJson(m1)],
    ['state/qa-reports.json', canonicalJson({
      schemaVersion: 1,
      reports: [{
        id: '550E8400-E29B-41D4-A716-446655440000', taskId: 'M1.1', commit: 'a'.repeat(40),
        branch: null, build: null, summary: null, author: 'qa', at: 10,
        results: [{
          criterion: 'ok', result: 'pass', note: null,
          evidence: [{ id: '660e8400-e29b-41d4-a716-446655440001', title: 'log', kind: 'text', mediaType: 'text/plain', length: 2, inlineText: 'ok' }],
        }],
      }],
    })],
  ])
  assert.throws(() => parseBundle(badUuid, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)
})
