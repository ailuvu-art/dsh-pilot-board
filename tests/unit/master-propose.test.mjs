/** Unit: building roadmap proposals (M10.3) — pure over the base file and view. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memoryTable } from '../../src/core/store.mjs'
import { editRoadmap, lineEndingProblem, roadmapProposal, sha } from '../../src/features/master/propose.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

const TEXT = '# Roadmap: x\n\n## M1: One\n### M1.1: A\n- Done when: b\n- Depends: —\n'
const VIEW = { milestones: [{ id: 'M1', tasks: [{ id: 'M1.1', status: 'todo', depends: [] }] }] }
const file = (text = TEXT) => ({ commit: 'c0ffee', text })
const now = () => Date.UTC(2026, 11, 1)

test('a drop records the date, the pinned commit, both hashes and the exact diff', () => {
  const draft = roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'why' }, now })
  assert.deepEqual(draft.payload, { milestoneId: 'M1', reason: 'why', date: '2026-12-01', commitSubject: 'roadmap: drop M1 — why' })
  assert.equal(draft.baseCommit, 'c0ffee')
  assert.equal(draft.fileHash, sha(TEXT))
  assert.equal(draft.afterHash, sha(editRoadmap(TEXT, 'milestone-drop', draft.payload)))
  assert.match(draft.diff, /^\+<!-- roadmap-dropped: 2026-12-01 \| why -->$/m)
  assert.equal(draft.summary, 'Drop M1: why')
  assert.deepEqual(draft.warnings, [])
})

test('an edit that changes no line is refused (empty diff)', () => {
  assert.throws(
    () => roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-restore', input: { milestoneId: 'M1' }, now, edit: text => text }),
    { code: 'proposal-invalid', message: /changes nothing/ },
  )
})

test('a missing file and an unknown kind are proposal-invalid', () => {
  assert.throws(() => roadmapProposal({ file: null, view: VIEW, kind: 'milestone-restore', input: { milestoneId: 'M1' }, now }), { code: 'proposal-invalid' })
  assert.throws(() => roadmapProposal({ file: file(), view: VIEW, kind: 'agent-upsert', input: {}, now }), { code: 'proposal-invalid' })
})

test('line endings: LF and pure CRLF pass; mixed endings and a lone CR are refused', () => {
  assert.equal(lineEndingProblem(TEXT), null)
  assert.equal(lineEndingProblem(TEXT.replace(/\n/g, '\r\n')), null)
  assert.equal(lineEndingProblem(`\uFEFF${TEXT.replace(/\n/g, '\r\n')}`), null)
  for (const bad of [TEXT.replace('\n', '\r\n'), TEXT.replace('## M1', '\r## M1'), `${TEXT}x\r`]) {
    assert.match(lineEndingProblem(bad), /normalize the file's line endings first/)
    assert.throws(() => roadmapProposal({ file: file(bad), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'x' }, now }), { code: 'proposal-invalid', message: /normalize the file's line endings first/ })
  }
})

test('the edit text is used exactly as returned (CRLF kept, never re-normalized)', () => {
  const crlf = TEXT.replace(/\n/g, '\r\n')
  const draft = roadmapProposal({ file: file(crlf), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'x' }, now })
  const after = editRoadmap(crlf, 'milestone-drop', draft.payload)
  assert.ok(after.includes('-->\r\n'))
  assert.equal(draft.afterHash, sha(after))
})

test('the commit subject follows spec §4 for add, drop and restore', () => {
  const add = roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-add', input: { title: ' Next ', tasks: [{ title: 't', doneWhen: 'd', depends: [] }] }, now })
  assert.equal(add.payload.commitSubject, 'roadmap: add M2 — Next')
  const drop = roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: ' why ' }, now })
  assert.equal(drop.payload.commitSubject, 'roadmap: drop M1 — why')
  const dropped = editRoadmap(TEXT, 'milestone-drop', drop.payload)
  const restore = roadmapProposal({ file: file(dropped), view: VIEW, kind: 'milestone-restore', input: { milestoneId: 'M1' }, now })
  assert.equal(restore.payload.commitSubject, 'roadmap: restore M1 — One')
  assert.equal(restore.summary, 'Restore M1')
})

test('a git failure reading the base file is base-busy in propose and confirm; the proposal stays pending', async () => {
  const sessions = { available: () => true, create: async () => 's1', deliver: async () => ({ ok: true }), isArchived: () => false, exists: async () => true, selectModel: async () => {}, cancel: async () => {} }
  const broken = { commonDir: '/nonexistent-roadmap-board-repo/.git', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 5,
    ports: { sessions, modelsPort: { defaultSelection: () => ({ provider: 'p', model: 'm' }), check: async () => null } },
    port: { rootOf: () => '/repo', projectForCwd: async () => 'p1', record: () => broken, readView: async () => VIEW, serialize: (_p, fn) => fn(), republish: () => {}, refresh: async () => {} },
  })
  await master.open('p1')
  const gitError = error => error.code === 'base-busy' && /Cannot read ROADMAP\.md from main: .*git .*failed/.test(error.message)
  await assert.rejects(master.proposeRoadmap({ sessionId: 's1', cwd: '/repo' }, { kind: 'milestone-drop', milestoneId: 'M1', reason: 'x' }), gitError)
  const row = await master.proposals.create({ projectId: 'p1', sessionId: 's1', kind: 'milestone-drop', payload: { milestoneId: 'M1', reason: 'x', date: '2026-12-01' }, summary: 's', diff: 'd', baseCommit: 'c0ffee' })
  await assert.rejects(master.confirm('p1', row.id), gitError)
  assert.equal(master.proposals.get('p1', row.id).status, 'pending')
})
