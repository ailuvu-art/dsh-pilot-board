import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addMilestone, dropMilestone, restoreMilestone, lineDiff, validateEdit, nextMilestoneId } from '../../src/features/master/roadmap-edit.mjs'
import { parseRoadmap } from '../../src/core/parser.mjs'

const BASE = '# Roadmap: x\n\n## M1: First\n\n### M1.1: One\n- Done when: a\n- Depends: —\n\n## M3: Third\n\n### M3.1: Three\n- Done when: c\n- Depends: M1.1\n'

test('add allocates the next id, renders tasks and resolves +N depends', () => {
  const draft = { title: 'Master', goal: 'Board chat.', tasks: [
    { title: 'Session', doneWhen: 'works', depends: ['M1.1'] },
    { title: 'Pane', description: 'UI part.', doneWhen: 'shows', depends: ['+1'] },
  ] }
  const out = addMilestone(BASE, draft)
  assert.equal(out.milestoneId, 'M4')
  assert.deepEqual(out.taskIds, ['M4.1', 'M4.2'])
  assert.ok(out.text.startsWith(BASE))
  assert.ok(out.text.endsWith('## M4: Master\n\nBoard chat.\n\n### M4.1: Session\n- Done when: works\n- Depends: M1.1\n\n### M4.2: Pane\nUI part.\n- Done when: shows\n- Depends: M4.1\n'))
  assert.deepEqual(validateEdit(BASE, out.text), [])
  assert.equal(nextMilestoneId(parseRoadmap(out.text)), 'M5')
})

test('add rejects unknown depends, bad +N, empty tasks, multi-line titles and markers', () => {
  const bad = [
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['M9.9'] }] },
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['+2'] }] },
    { title: 'X', tasks: [] },
    { title: 'X\nY', tasks: [{ title: 'a', doneWhen: 'b' }] },
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b <!-- x -->' }] },
  ]
  for (const draft of bad) assert.throws(() => addMilestone(BASE, draft), { code: 'proposal-invalid' })
})

test('drop inserts one marker line under the heading; restore removes it', () => {
  const dropped = dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'Out of scope' })
  assert.equal(dropped.text, BASE.replace('## M3: Third\n', '## M3: Third\n<!-- roadmap-dropped: 2026-12-01 | Out of scope -->\n'))
  assert.deepEqual(parseRoadmap(dropped.text).milestones[1].dropped, { date: '2026-12-01', reason: 'Out of scope', line: 10 })
  assert.equal(restoreMilestone(dropped.text, 'M3').text, BASE)
})

test('drop and restore refuse unknown, already dropped, not dropped and bad reasons', () => {
  assert.throws(() => dropMilestone(BASE, 'M9', { date: '2026-12-01', reason: 'x' }), { code: 'proposal-invalid' })
  assert.throws(() => dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: ' ' }), { code: 'proposal-invalid' })
  assert.throws(() => dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: 'a -->' }), { code: 'proposal-invalid' })
  const once = dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: 'x' }).text
  assert.throws(() => dropMilestone(once, 'M1', { date: '2026-12-01', reason: 'y' }), { code: 'proposal-invalid' })
  assert.throws(() => restoreMilestone(BASE, 'M1'), { code: 'proposal-invalid' })
})

test('lineDiff shows one hunk with context; validateEdit reports only new errors', () => {
  const after = dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'x' }).text
  const diff = lineDiff(BASE, after)
  assert.match(diff, /^--- a\/ROADMAP.md\n\+\+\+ b\/ROADMAP.md\n@@ -/)
  assert.match(diff, /\n\+<!-- roadmap-dropped: 2026-12-01 \| x -->\n/)
  assert.deepEqual(validateEdit(BASE, BASE + '\n### M3.1: Dup\n'), ['duplicate-id: Duplicate task id M3.1.'])
})

test('add rejects fenced descriptions and goals', () => {
  for (const fence of ['```', '   ~~~js', '````']) {
    assert.throws(() => addMilestone(BASE, { title: 'X', tasks: [{ title: 'a', description: `text\n${fence}\nmore`, doneWhen: 'b' }] }), { code: 'proposal-invalid' })
    assert.throws(() => addMilestone(BASE, { title: 'X', goal: fence, tasks: [{ title: 'a', doneWhen: 'b' }] }), { code: 'proposal-invalid' })
  }
})

test('add rejects a dependency cycle inside the draft via the round-trip check', () => {
  const draft = { title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['+2'] }, { title: 'c', doneWhen: 'd', depends: ['+1'] }] }
  assert.throws(() => addMilestone(BASE, draft), (err) => err.code === 'proposal-invalid' && /dependency-cycle/.test(err.message))
})

test('add rejects titles ending in a closing # sequence and more than 30 tasks', () => {
  assert.throws(() => addMilestone(BASE, { title: 'C #', tasks: [{ title: 'a', doneWhen: 'b' }] }), { code: 'proposal-invalid' })
  assert.throws(() => addMilestone(BASE, { title: 'X', tasks: [{ title: 'C #', doneWhen: 'b' }] }), { code: 'proposal-invalid' })
  const many = Array.from({ length: 31 }, (_, i) => ({ title: `t${i}`, doneWhen: 'w' }))
  assert.throws(() => addMilestone(BASE, { title: 'X', tasks: many }), { code: 'proposal-invalid' })
  assert.equal(addMilestone(BASE, { title: 'X', tasks: many.slice(0, 30) }).taskIds.length, 30)
})

test('add renders duplicate depends once, in first-occurrence order', () => {
  const draft = { title: 'X', tasks: [{ title: 'a', doneWhen: 'b' }, { title: 'c', doneWhen: 'd', depends: ['M3.1', '+1', 'M3.1', '+1'] }] }
  assert.ok(addMilestone(BASE, draft).text.endsWith('- Depends: M3.1, M4.1\n'))
})

test('drop rejects impossible dates', () => {
  for (const date of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-1-01', undefined]) {
    assert.throws(() => dropMilestone(BASE, 'M3', { date, reason: 'x' }), { code: 'proposal-invalid' })
  }
  assert.doesNotThrow(() => dropMilestone(BASE, 'M3', { date: '2028-02-29', reason: 'x' }))
})

test('lineDiff returns empty for no change and git-exact headers', () => {
  assert.equal(lineDiff(BASE, BASE), '')
  assert.equal(lineDiff(BASE, BASE.replace(/\n/g, '\r\n')), '')
  const after = dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'x' }).text
  // Verified against `git diff --no-index` (hunk body byte-identical).
  assert.equal(lineDiff(BASE, after), '--- a/ROADMAP.md\n+++ b/ROADMAP.md\n@@ -7,6 +7,7 @@\n - Depends: —\n \n ## M3: Third\n+<!-- roadmap-dropped: 2026-12-01 | x -->\n \n ### M3.1: Three\n - Done when: c\n')
  const added = addMilestone(BASE, { title: 'Master', tasks: [{ title: 'S', doneWhen: 'w' }] }).text
  assert.match(lineDiff(BASE, added), /\n@@ -11,3 \+11,9 @@\n/)
  assert.match(lineDiff('a\nb', 'a\nc'), /\n@@ -1,2 \+1,2 @@\n a\n-b\n\\ No newline at end of file\n\+c\n\\ No newline at end of file\n$/)
})

test('CRLF and BOM input keep their line endings through drop, restore and add', () => {
  const crlf = `\uFEFF${BASE.replace(/\n/g, '\r\n')}`
  const dropped = dropMilestone(crlf, 'M3', { date: '2026-12-01', reason: 'x' }).text
  assert.ok(dropped.startsWith('\uFEFF'))
  assert.equal(dropped.replace(/\r\n/g, '').includes('\n'), false)
  assert.equal(dropped, crlf.replace('## M3: Third\r\n', '## M3: Third\r\n<!-- roadmap-dropped: 2026-12-01 | x -->\r\n'))
  assert.equal(restoreMilestone(dropped, 'M3').text, crlf)
  const added = addMilestone(crlf, { title: 'X', tasks: [{ title: 'a', doneWhen: 'b' }] }).text
  assert.ok(added.startsWith(crlf))
  assert.equal(added.replace(/\r\n/g, '').includes('\n'), false)
  assert.equal(dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'x' }).text.includes('\r'), false)
})

test('restore removes every marker line of the milestone, not only the first', () => {
  const twice = BASE.replace('## M3: Third\n', '## M3: Third\n<!-- roadmap-dropped: 2026-12-01 | First -->\n\nGoal text.\n<!-- roadmap-dropped: 2026-12-02 | Second -->\n')
  const restored = restoreMilestone(twice, 'M3').text
  assert.equal(restored, BASE.replace('## M3: Third\n', '## M3: Third\n\nGoal text.\n'))
  assert.equal(parseRoadmap(restored).milestones[1].dropped, null)
  const otherMarker = BASE.replace('## M1: First\n', '## M1: First\n<!-- roadmap-dropped: 2026-12-01 | Keep -->\n').replace('## M3: Third\n', '## M3: Third\n<!-- roadmap-dropped: 2026-12-01 | Go -->\n')
  assert.match(restoreMilestone(otherMarker, 'M3').text, /roadmap-dropped: 2026-12-01 \| Keep/)
})
