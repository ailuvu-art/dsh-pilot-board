/** Unit: building roadmap proposals (M10.3) — pure over the base file and view. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { editRoadmap, lineEndingProblem, roadmapProposal, sha } from '../../src/features/master/propose.mjs'

const TEXT = '# Roadmap: x\n\n## M1: One\n### M1.1: A\n- Done when: b\n- Depends: —\n'
const VIEW = { milestones: [{ id: 'M1', tasks: [{ id: 'M1.1', status: 'todo', depends: [] }] }] }
const file = (text = TEXT) => ({ commit: 'c0ffee', text })
const now = () => Date.UTC(2026, 11, 1)

test('a drop records the date, the pinned commit, both hashes and the exact diff', () => {
  const draft = roadmapProposal({ file: file(), view: VIEW, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'why' }, now })
  assert.deepEqual(draft.payload, { milestoneId: 'M1', reason: 'why', date: '2026-12-01' })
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
