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
