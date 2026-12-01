/** Unit: building roadmap proposals (M10.3) — pure over the base file and view. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { memoryTable } from '../../src/core/store.mjs'
import { editRoadmap, lineEndingProblem, localDay, roadmapProposal, sha } from '../../src/features/master/propose.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

const TEXT = '# Roadmap: x\n\n## M1: One\n### M1.1: A\n- Done when: b\n- Depends: —\n'
const VIEW = { milestones: [{ id: 'M1', tasks: [{ id: 'M1.1', status: 'todo', depends: [] }] }] }
const file = (text = TEXT) => ({ commit: 'c0ffee', text })
// Local noon on 2026-12-01: the drop date uses the host's local calendar date.
const now = () => new Date(2026, 11, 1, 12).getTime()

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

test('a new milestone id skips ids that still have ledger history (removed tasks)', () => {
  const text = '# Roadmap: x\n\n## M1: One\n### M1.1: A\n- Done when: a\n- Depends: —\n\n## M2: Two\n### M2.1: B\n- Done when: b\n- Depends: —\n\n## M3: Three\n### M3.1: C\n- Done when: c\n- Depends: —\n'
  const view = { milestones: [], removedTasks: [{ id: 'M4.1', status: 'done' }] }
  const input = { title: 'Next', tasks: [{ title: 't', doneWhen: 'd', depends: [] }] }
  const draft = roadmapProposal({ file: file(text), view, kind: 'milestone-add', input, now })
  assert.equal(draft.payload.milestoneId, 'M5')
  assert.equal(draft.payload.commitSubject, 'roadmap: add M5 — Next')
  assert.match(draft.diff, /^\+## M5: Next$/m)
  assert.match(draft.diff, /^\+### M5\.1: t$/m)
  // Confirm re-renders from the stored payload alone: same text, same hash.
  assert.equal(sha(editRoadmap(text, 'milestone-add', draft.payload)), draft.afterHash)
  // Without history the next roadmap id is used; a stored id below it is refused.
  assert.equal(roadmapProposal({ file: file(text), view: { milestones: [] }, kind: 'milestone-add', input, now }).payload.milestoneId, 'M4')
  assert.throws(() => editRoadmap(text, 'milestone-add', { ...input, milestoneId: 'M2' }), { code: 'proposal-invalid' })
  assert.throws(() => editRoadmap(text, 'milestone-add', { ...input, milestoneId: 'X9' }), { code: 'proposal-invalid' })
})

test('the drop date is the host local calendar date, not the UTC day', () => {
  // localDay reads the local fields, so a Date built from local fields gives that day in any time zone.
  assert.equal(localDay(new Date(2026, 11, 1, 0, 30)), '2026-12-01')
  assert.equal(localDay(new Date(2026, 0, 9, 23, 59)), '2026-01-09')
  // The host time zone decides: at 20:00 UTC on Nov 30 it is already Dec 1 in Asia/Saigon (UTC+7).
  const saved = process.env.TZ
  process.env.TZ = 'Asia/Saigon'
  try {
    if (new Date(Date.UTC(2026, 10, 30, 20)).getHours() !== 3) return // this runtime does not honour a TZ change
    const draft = roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'late' }, now: () => Date.UTC(2026, 10, 30, 20) })
    assert.equal(draft.payload.date, '2026-12-01')
  } finally {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
  }
})

test('propose re-checks the Master inside the write slot: a New conversation queued first wins', async () => {
  const sessions = { available: () => true, create: async () => `s${(sessions.n = (sessions.n ?? 0) + 1)}`, deliver: async () => ({ ok: true }), isArchived: () => false, exists: async () => true, selectModel: async () => {}, cancel: async () => {} }
  let before = null
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 5,
    ports: { sessions, modelsPort: { defaultSelection: () => ({ provider: 'p', model: 'm' }), check: async () => null } },
    port: {
      rootOf: () => '/repo', projectForCwd: async () => 'p1', record: () => { throw new Error('must not read the base') }, readView: async () => VIEW,
      serialize: async (_p, fn) => { const hook = before; before = null; if (hook) await hook(); return fn() },
      republish: () => {}, refresh: async () => {},
    },
  })
  await master.open('p1')
  before = () => master.newConversation('p1')
  await assert.rejects(master.proposeRoadmap({ sessionId: 's1', cwd: '/repo' }, { kind: 'milestone-drop', milestoneId: 'M1', reason: 'x' }), { code: 'not-master' })
  assert.equal((await master.info('p1')).sessionId, 's2')
  assert.equal(master.proposals.list('p1').length, 0)
})
