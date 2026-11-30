import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { parseRoadmap, taskIndex } from '../../src/core/parser.mjs'

const FIXTURE = readFileSync(fileURLToPath(new URL('../fixtures/ROADMAP.md', import.meta.url)), 'utf8')

/** @param {ReturnType<typeof parseRoadmap>} parsed */
const codes = (parsed) => parsed.errors.map((error) => error.code)

/** @param {ReturnType<typeof parseRoadmap>} parsed */
const taskById = (parsed, id) => taskIndex(parsed).get(id)

test('fixture: title, milestones, tasks, lines', () => {
  const parsed = parseRoadmap(FIXTURE)
  assert.equal(parsed.title, 'Demo project')
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(
    parsed.milestones.map((milestone) => [milestone.id, milestone.title, milestone.line]),
    [
      ['M1', 'Foundation', 3],
      ['M2', 'Core features', 14],
    ],
  )
  assert.equal(parsed.milestones[0].description, 'Goal: get the basics in place.')
  assert.equal(parsed.milestones[1].description, '')
  assert.deepEqual(
    parsed.milestones[0].tasks.map((task) => [task.id, task.title, task.line, task.depends]),
    [
      ['M1.1', 'CI setup', 6, []],
      ['M1.2', 'Database schema', 11, ['M1.1']],
    ],
  )
  assert.deepEqual(parsed.milestones[1].tasks.map((task) => task.id), ['M2.1'])
})

test('fixture: task fields', () => {
  const parsed = parseRoadmap(FIXTURE)
  const ci = taskById(parsed, 'M1.1')
  assert.deepEqual(ci, {
    id: 'M1.1',
    title: 'CI setup',
    description: 'Set up the pipeline.',
    doneWhen: 'pipeline green on PR',
    depends: [],
    line: 6,
    milestoneId: 'M1',
  })
  const login = taskById(parsed, 'M2.1')
  assert.deepEqual(login.depends, ['M1.2', 'M1.1'])
  assert.equal(login.doneWhen, null)
  assert.equal(login.milestoneId, 'M2')
})

test('taskIndex maps every task with its milestoneId', () => {
  const parsed = parseRoadmap(FIXTURE)
  const index = taskIndex(parsed)
  assert.ok(index instanceof Map)
  assert.deepEqual([...index.keys()], ['M1.1', 'M1.2', 'M2.1'])
  assert.equal(index.get('M1.2').milestoneId, 'M1')
  assert.equal(index.get('M2.1').milestoneId, 'M2')
})

test('empty input yields an empty roadmap', () => {
  assert.deepEqual(parseRoadmap(''), { title: null, milestones: [], errors: [], feedbackMarkers: [] })
  assert.deepEqual(parseRoadmap(), { title: null, milestones: [], errors: [], feedbackMarkers: [] })
  assert.deepEqual(parseRoadmap(null), { title: null, milestones: [], errors: [], feedbackMarkers: [] })
})

test('title: only the first heading is used and the Roadmap: prefix is stripped', () => {
  const parsed = parseRoadmap('# Roadmap:  My project  \n\n# Second title\n\n## M1: A\n')
  assert.equal(parsed.title, 'My project')
})

test('title: plain heading without prefix, and missing title', () => {
  assert.equal(parseRoadmap('# Just a name\n\n## M1: A\n').title, 'Just a name')
  assert.equal(parseRoadmap('## M1: A\n').title, null)
  assert.equal(parseRoadmap('no headings here').title, null)
})

test('extra whitespace in headings and bullets is tolerated', () => {
  const parsed = parseRoadmap(
    '#   Roadmap:   Spaced   \n\n##   M1 :   Milestone one   \n###   M1.1 : Task one   ##\n  -   Done when :  all green  \n  -  Depends  :   —  \n',
  )
  assert.equal(parsed.title, 'Spaced')
  assert.equal(parsed.milestones[0].id, 'M1')
  assert.equal(parsed.milestones[0].title, 'Milestone one')
  const task = parsed.milestones[0].tasks[0]
  assert.equal(task.id, 'M1.1')
  assert.equal(task.title, 'Task one')
  assert.equal(task.doneWhen, 'all green')
  assert.deepEqual(task.depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('CRLF line endings keep 1-based line numbers and clean text', () => {
  const crlf = '﻿# Roadmap: Windows\r\n\r\n## M1: Milestone\r\n### M1.1: Task\r\nDo it.\r\n- Done when: done\r\n- Depends: —\r\n'
  const parsed = parseRoadmap(crlf)
  assert.equal(parsed.title, 'Windows')
  assert.equal(parsed.milestones[0].line, 3)
  assert.equal(parsed.milestones[0].tasks[0].line, 4)
  assert.equal(parsed.milestones[0].tasks[0].description, 'Do it.')
  assert.equal(parsed.milestones[0].tasks[0].doneWhen, 'done')
  assert.deepEqual(parsed.milestones[0].tasks[0].depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('depends variants: placeholder forms mean no dependencies', () => {
  const forms = ['—', '-', 'none', 'None', '', '  ']
  for (const form of forms) {
    const parsed = parseRoadmap(`## M1: A\n### M1.1: X\n- Depends: ${form}\n`)
    assert.deepEqual(parsed.milestones[0].tasks[0].depends, [], `form ${JSON.stringify(form)}`)
    assert.deepEqual(parsed.errors, [], `form ${JSON.stringify(form)}`)
  }
})

test('depends variants: comma and space separated lists', () => {
  const doc = [
    '## M1: A',
    '### M1.1: One',
    '### M1.2: Two',
    '### M1.3: Three',
    '### M1.4: Comma list',
    '- Depends: M1.1, M1.2',
    '### M1.5: Space list',
    '- Depends: M1.1 M1.2',
    '### M1.6: Mixed list',
    '- Depends: M1.1,M1.2   M1.3,',
    '### M1.7: Backticks and emphasis',
    '- **Depends:** `M1.1`, M1.2',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.errors, [])
  const index = taskIndex(parsed)
  assert.deepEqual(index.get('M1.4').depends, ['M1.1', 'M1.2'])
  assert.deepEqual(index.get('M1.5').depends, ['M1.1', 'M1.2'])
  assert.deepEqual(index.get('M1.6').depends, ['M1.1', 'M1.2', 'M1.3'])
  assert.deepEqual(index.get('M1.7').depends, ['M1.1', 'M1.2'])
  assert.deepEqual(index.get('M1.1').depends, [])
})

test('depends: dependencies may point to tasks in another milestone', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: One\n## M2: B\n### M2.1: Two\n- Depends: M1.1\n')
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(taskIndex(parsed).get('M2.1').depends, ['M1.1'])
})

test('descriptions: markdown under milestone and task, metadata bullets excluded', () => {
  const doc = [
    '# Roadmap: T',
    '',
    '## M1: Milestone',
    'Milestone paragraph with **bold**.',
    '',
    '- Milestone bullet',
    '',
    '### M1.1: Task',
    'Line one.',
    'Line two.',
    '',
    '#### Detail heading',
    '- Done when: check both',
    '- Depends: —',
    '```',
    'code block stays in description',
    '```',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.milestones[0].description, 'Milestone paragraph with **bold**.\n\n- Milestone bullet')
  const task = parsed.milestones[0].tasks[0]
  assert.equal(task.description, 'Line one.\nLine two.\n\n#### Detail heading\n```\ncode block stays in description\n```')
  assert.equal(task.doneWhen, 'check both')
  assert.deepEqual(task.depends, [])
})

test('descriptions: stray bullets naming depends outside a task are content', () => {
  const parsed = parseRoadmap('## M1: A\n- Depends: M9.9\n### M1.1: X\n')
  assert.equal(parsed.milestones[0].description, '- Depends: M9.9')
  assert.deepEqual(parsed.milestones[0].tasks[0].depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('done when: first bullet wins, empty value becomes null', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n- Done when: first\n- Done when: second\n### M1.2: Y\n')
  assert.equal(parsed.milestones[0].tasks[0].doneWhen, 'first')
  assert.equal(parsed.milestones[0].tasks[1].doneWhen, null)
})

test('code fences: headings inside fences are ignored, fences keep content', () => {
  const doc = [
    '## M1: Real milestone',
    '```md',
    '## M9: Fake milestone',
    '### M9.1: Fake task',
    '- Depends: M9.2',
    '```',
    '### M1.1: Real task',
    '~~~',
    '### M1.9: Fake nested',
    '~~~',
    '## M2: Second milestone',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.milestones.map((milestone) => milestone.id), ['M1', 'M2'])
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1'])
  assert.deepEqual(parsed.errors, [])
  const description = parsed.milestones[0].tasks[0].description
  assert.match(description, /### M1\.9: Fake nested/)
  assert.match(description, /~~~/)
  assert.match(parsed.milestones[0].description, /## M9: Fake milestone/)
})

test('code fences: metadata bullets inside a fence are description text', () => {
  const doc = '## M1: A\n### M1.1: X\n```\n- Depends: M1.2\n- Done when: nope\n```\n### M1.2: Y\n'
  const parsed = parseRoadmap(doc)
  const task = parsed.milestones[0].tasks[0]
  assert.deepEqual(task.depends, [])
  assert.equal(task.doneWhen, null)
  assert.equal(task.description, '```\n- Depends: M1.2\n- Done when: nope\n```')
  assert.deepEqual(parsed.errors, [])
})

test('tasks before any milestone are reported as task-outside-milestone', () => {
  const parsed = parseRoadmap('# Roadmap: T\n\n### M1.1: Early\nText\n\n- Depends: M1.2\n\n## M1: Milestone\n### M1.2: Inside\n')
  assert.equal(parsed.milestones.length, 1)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.2'])
  assert.equal(parsed.errors.length, 1)
  assert.equal(parsed.errors[0].code, 'task-outside-milestone')
  assert.equal(parsed.errors[0].line, 3)
  assert.match(parsed.errors[0].message, /M1\.1/)
  assert.equal(taskIndex(parsed).has('M1.1'), false)
})

test('task-outside-milestone: task id under a different milestone', () => {
  const parsed = parseRoadmap('## M1: A\n### M2.1: Misplaced\n## M2: B\n')
  assert.deepEqual(codes(parsed), ['task-outside-milestone'])
  assert.equal(parsed.errors[0].line, 2)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M2.1'])
  assert.equal(taskIndex(parsed).get('M2.1').milestoneId, 'M1')
})

test('duplicate-id: repeated task id keeps the first and reports the second', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: First\nText\n### M1.1: Second\n')
  assert.deepEqual(codes(parsed), ['duplicate-id'])
  assert.equal(parsed.errors[0].line, 4)
  assert.match(parsed.errors[0].message, /M1\.1/)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.title), ['First'])
})

test('duplicate-id: repeated milestone id keeps the first, later tasks are not added twice', () => {
  const parsed = parseRoadmap('## M1: First\n### M1.1: X\n## M1: Second\nContent\n')
  assert.deepEqual(codes(parsed), ['duplicate-id'])
  assert.equal(parsed.errors[0].line, 3)
  assert.equal(parsed.milestones.length, 1)
  assert.equal(parsed.milestones[0].title, 'First')
})

test('unknown-dependency: missing task id', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\nText here\n- Depends: M1.2, M9.9\n### M1.2: Y\n')
  assert.deepEqual(codes(parsed), ['unknown-dependency'])
  assert.equal(parsed.errors[0].line, 4, 'points at the Depends bullet')
  assert.match(parsed.errors[0].message, /M9\.9/)
  assert.deepEqual(taskIndex(parsed).get('M1.1').depends, ['M1.2', 'M9.9'])
})

test('unknown-dependency: milestone id is not a task', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n- Depends: M1\n')
  assert.deepEqual(codes(parsed), ['unknown-dependency'])
})

test('dependency-cycle: two-node cycle is reported once', () => {
  const parsed = parseRoadmap(
    '## M1: A\n### M1.1: X\n- Depends: M1.2\n### M1.2: Y\n- Depends: M1.1\n',
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
  assert.equal(parsed.errors.length, 1)
  assert.match(parsed.errors[0].message, /M1\.1/)
  assert.match(parsed.errors[0].message, /M1\.2/)
})

test('dependency-cycle: self-dependency', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n- Depends: M1.1\n')
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
  assert.equal(parsed.errors[0].line, 2)
})

test('dependency-cycle: three-node cycle plus dependent is reported once', () => {
  const parsed = parseRoadmap(
    [
      '## M1: A',
      '### M1.1: X',
      '- Depends: M1.2',
      '### M1.2: Y',
      '- Depends: M1.3',
      '### M1.3: Z',
      '- Depends: M1.1',
      '### M1.4: W',
      '- Depends: M1.1',
      '',
    ].join('\n'),
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
})

test('dependency-cycle: two independent cycles are both reported', () => {
  const parsed = parseRoadmap(
    '## M1: A\n### M1.1: X\n- Depends: M1.2\n### M1.2: Y\n- Depends: M1.1\n### M1.3: Z\n- Depends: M1.4\n### M1.4: W\n- Depends: M1.3\n',
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle', 'dependency-cycle'])
})

test('acyclic diamonds and cross-milestone chains are not cycles', () => {
  const parsed = parseRoadmap(
    [
      '## M1: A',
      '### M1.1: Root',
      '### M1.2: Left',
      '- Depends: M1.1',
      '### M1.3: Right',
      '- Depends: M1.1',
      '## M2: B',
      '### M2.1: Join',
      '- Depends: M1.2, M1.3',
      '',
    ].join('\n'),
  )
  assert.deepEqual(parsed.errors, [])
})

test('errors are sorted by line and carry no line when not meaningful', () => {
  const parsed = parseRoadmap(
    [
      '### M1.9: Orphan',
      '## M1: A',
      '### M1.1: X',
      '- Depends: M7.7',
      '### M1.2: Y',
      '- Depends: M7.7, M1.3',
      '### M1.3: Z',
      '- Depends: M1.2, M7.7',
      '',
    ].join('\n'),
  )
  const lines = parsed.errors.map((error) => error.line)
  assert.deepEqual(lines, [...lines].sort((a, b) => a - b))
  assert.deepEqual([...codes(parsed)].sort(), [
    'dependency-cycle',
    'task-outside-milestone',
    'unknown-dependency',
    'unknown-dependency',
    'unknown-dependency',
  ])
  for (const error of parsed.errors) {
    assert.equal(typeof error.message, 'string')
    assert.ok(error.message.length > 0)
  }
})

test('content outside the rules is ignored', () => {
  const doc = [
    '# Roadmap: T',
    '',
    'Intro paragraph.',
    '',
    '## Other section',
    '### M9.1: Not in a milestone',
    '',
    '---',
    '',
    '| table | row |',
    '|---|---|',
    '',
    '#### M1.1.1: deeper heading outside',
    '',
    '## M1: Milestone',
    '> quote',
    '',
    '## M2',
    '### M2.1 Bare heading without colon',
    '## M3 : Spaced colon',
    '### M3.1: Valid',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.title, 'T')
  assert.deepEqual(parsed.milestones.map((milestone) => milestone.id), ['M1', 'M3'])
  assert.equal(parsed.milestones[0].description, '> quote')
  assert.deepEqual(parsed.milestones[1].tasks.map((task) => task.id), ['M3.1'])
  assert.deepEqual(codes(parsed), ['task-outside-milestone'])
})

test('a task heading closes the previous task; a milestone heading closes the previous milestone', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\nx1\n### M1.2: Y\ny1\n## M2: B\nz\n')
  assert.equal(parsed.milestones[0].tasks[0].description, 'x1')
  assert.equal(parsed.milestones[0].tasks[1].description, 'y1')
  assert.equal(parsed.milestones[1].description, 'z')
  assert.equal(parsed.milestones[0].description, '')
})

test('never throws on odd input', () => {
  for (const input of ['', '\n\n\n', '###', '##:', '#', '```\n```', '## M1: A\n### M1.1:\n- Depends:\n', '### M1.1: X']) {
    assert.doesNotThrow(() => parseRoadmap(input))
  }
  assert.deepEqual(taskIndex({}), new Map())
  assert.deepEqual(taskIndex(null), new Map())
  assert.deepEqual(taskIndex({ milestones: [{ id: 'M1', tasks: null }] }), new Map())
})

test('indented code: 4+-space indented headings after a blank line stay description', () => {
  const doc = [
    '## M1: A',
    '### M1.1: Real task',
    'Example:',
    '',
    '    ### M1.2: example task',
    '    text in code',
    '',
    '### M1.3: Another real task',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1', 'M1.3'])
  assert.equal(parsed.milestones[0].tasks[0].description, 'Example:\n\n    ### M1.2: example task\n    text in code')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: tab-indented headings and metadata are literal text', () => {
  const doc = [
    '## M1: A',
    '### M1.1: Real task',
    '',
    '\t### M1.9: tab task',
    '\t- Depends: M9.9',
    '',
    '### M1.2: Second real task',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1', 'M1.2'])
  const task = parsed.milestones[0].tasks[0]
  assert.deepEqual(task.depends, [])
  assert.equal(task.description, '\t### M1.9: tab task\n\t- Depends: M9.9')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: indented Depends / Done when are not metadata', () => {
  const doc = '## M1: A\n### M1.1: X\n\n    - Depends: M1.2\n    - Done when: indented\n\n'
  const parsed = parseRoadmap(doc)
  const task = parsed.milestones[0].tasks[0]
  assert.deepEqual(task.depends, [])
  assert.equal(task.doneWhen, null)
  assert.equal(task.description, '    - Depends: M1.2\n    - Done when: indented')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: a file that starts with an indented heading has no task', () => {
  const parsed = parseRoadmap('    ### M1.1: example\n    - Depends: M1.9\n')
  assert.deepEqual(parsed.milestones, [])
  assert.deepEqual(parsed.errors, [])
})

test('headings and metadata are recognized with up to 3 leading spaces', () => {
  const doc = '   ## M1: A\n  ### M1.1: X\n   - Depends: —\n   - Done when: bullet with 3 spaces\n'
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.milestones[0].id, 'M1')
  const task = parsed.milestones[0].tasks[0]
  assert.equal(task.id, 'M1.1')
  assert.deepEqual(task.depends, [])
  assert.equal(task.doneWhen, 'bullet with 3 spaces')
  assert.equal(task.description, '')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: an indented fence does not open a block', () => {
  const doc = '## M1: A\n### M1.1: X\n\n    ```\n### M1.2: after indented fence\n'
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1', 'M1.2'])
  assert.equal(parsed.milestones[0].tasks[0].description, '    ```')
})

test('metadata value keeps inline emphasis verbatim', () => {
  const doc = [
    '## M1: A',
    '### M1.1: X',
    '- Done when: preserve **bold** and __under__ and _it_',
    '- Depends: —',
    '### M1.2: Y',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.milestones[0].tasks[0].doneWhen, 'preserve **bold** and __under__ and _it_')
  assert.deepEqual(parsed.errors, [])
})

test('metadata label emphasis is tolerated and does not leak into the value', () => {
  const doc = [
    '## M1: A',
    '### M1.1: X',
    '- **Done when:** value with **bold**',
    '- **Depends:** M1.2',
    '### M1.2: Y',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  const task = parsed.milestones[0].tasks[0]
  assert.equal(task.doneWhen, 'value with **bold**')
  assert.deepEqual(task.depends, ['M1.2'])
  assert.deepEqual(parsed.errors, [])
})

test('legacy P headings report legacy-id and are skipped', () => {
  const parsed = parseRoadmap([
    '# Old',
    '## P1: Foundation',
    '### P1.1: CI setup',
    '## M1: New',
    '### M1.1: Kept',
  ].join('\n'))
  assert.deepEqual(codes(parsed), ['legacy-id', 'legacy-id'])
  assert.deepEqual(parsed.errors.map((error) => error.line), [2, 3])
  assert.match(parsed.errors[0].message, /use M-ids/)
  assert.deepEqual(parsed.milestones.map((milestone) => milestone.id), ['M1'])
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1'])
})

test('a legacy task heading under an M milestone is not added to it', () => {
  const parsed = parseRoadmap('## M1: New\n### P1.1: Old task\nOld body\n### M1.1: Kept')
  assert.deepEqual(codes(parsed), ['legacy-id'])
  assert.doesNotMatch(parsed.milestones[0].description, /P1\.1|Old body/)
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1'])
})

test('feedback marker: recorded with its task and milestone, never in a description', () => {
  const parsed = parseRoadmap([
    '## M1: A',
    '<!-- roadmap-feedback:fb-0 -->',
    '### M1.1: X',
    'Body.',
    '- Done when: works',
    '- Depends: —',
    '<!-- roadmap-feedback:fb-1 -->',
    '',
    '### M1.2: Y',
    '   <!--  roadmap-feedback:fb-2  -->',
    '## Notes',
    '<!-- roadmap-feedback:fb-3 -->',
  ].join('\n'))
  assert.deepEqual(parsed.feedbackMarkers, [
    { feedbackId: 'fb-0', milestoneId: 'M1', taskId: null, line: 2 },
    { feedbackId: 'fb-1', milestoneId: 'M1', taskId: 'M1.1', line: 7 },
    { feedbackId: 'fb-2', milestoneId: 'M1', taskId: 'M1.2', line: 10 },
    { feedbackId: 'fb-3', milestoneId: null, taskId: null, line: 12 },
  ])
  const [x, y] = parsed.milestones[0].tasks
  assert.equal(x.description, 'Body.')
  assert.equal(x.doneWhen, 'works')
  assert.equal(y.description, '')
  assert.equal(parsed.milestones[0].description, '')
  assert.deepEqual(parsed.errors, [])
})

test('feedback marker: inside a code block it is literal content, not a marker', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n```\n<!-- roadmap-feedback:fb-1 -->\n```\n\n    <!-- roadmap-feedback:fb-2 -->\n')
  assert.deepEqual(parsed.feedbackMarkers, [])
  assert.match(parsed.milestones[0].tasks[0].description, /fb-1[\s\S]*fb-2/)
})

test('feedback marker: a marker after a duplicate task heading belongs to no task', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n### M1.1: Again\n<!-- roadmap-feedback:fb-1 -->\n')
  assert.deepEqual(parsed.feedbackMarkers, [{ feedbackId: 'fb-1', milestoneId: 'M1', taskId: null, duplicateTaskId: 'M1.1', line: 4 }])
})

test('done when: indented continuation lines extend the criteria', () => {
  const parsed = parseRoadmap([
    '## M1: A',
    '### M1.1: X',
    '- Done when: first line',
    '  second line',
    '    third line',
    '- Depends: —',
    'Not criteria.',
    '### M1.2: Y',
    '- Done when: only',
    'unindented is description',
    '  still description',
  ].join('\n'))
  const [x, y] = parsed.milestones[0].tasks
  assert.equal(x.doneWhen, 'first line\nsecond line\nthird line')
  assert.equal(x.description, 'Not criteria.')
  assert.equal(y.doneWhen, 'only')
  assert.equal(y.description, 'unindented is description\n  still description')
})

test('done when: a continuation never starts after a blank line', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n- Done when: one\n\n  two\n')
  assert.equal(parsed.milestones[0].tasks[0].doneWhen, 'one')
  assert.equal(parsed.milestones[0].tasks[0].description, '  two')
})

test('duplicate-id: the error names the repeated id', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n### M1.1: Again\n## M1: B\n')
  assert.deepEqual(parsed.errors.map((error) => [error.code, error.id]), [['duplicate-id', 'M1.1'], ['duplicate-id', 'M1']])
})

test('feedback marker: under a duplicate task heading it names that heading', () => {
  const parsed = parseRoadmap('## M1: A\n### M1.1: X\n### M1.1: Again\n<!-- roadmap-feedback:fb-1 -->\n### M1.2: Y\n<!-- roadmap-feedback:fb-2 -->\n')
  assert.deepEqual(parsed.feedbackMarkers, [
    { feedbackId: 'fb-1', milestoneId: 'M1', taskId: null, duplicateTaskId: 'M1.1', line: 4 },
    { feedbackId: 'fb-2', milestoneId: 'M1', taskId: 'M1.2', line: 6 },
  ])
})
