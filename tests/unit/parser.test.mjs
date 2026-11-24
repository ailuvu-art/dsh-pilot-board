import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { parseRoadmap, planIndex } from '../../src/parser.mjs'

const FIXTURE = readFileSync(fileURLToPath(new URL('../fixtures/ROADMAP.md', import.meta.url)), 'utf8')

/** @param {ReturnType<typeof parseRoadmap>} parsed */
const codes = (parsed) => parsed.errors.map((error) => error.code)

/** @param {ReturnType<typeof parseRoadmap>} parsed */
const planById = (parsed, id) => planIndex(parsed).get(id)

test('fixture: title, phases, plans, lines', () => {
  const parsed = parseRoadmap(FIXTURE)
  assert.equal(parsed.title, 'Demo project')
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(
    parsed.phases.map((phase) => [phase.id, phase.title, phase.line]),
    [
      ['P1', 'Foundation', 3],
      ['P2', 'Core features', 14],
    ],
  )
  assert.equal(parsed.phases[0].description, 'Goal: get the basics in place.')
  assert.equal(parsed.phases[1].description, '')
  assert.deepEqual(
    parsed.phases[0].plans.map((plan) => [plan.id, plan.title, plan.line, plan.depends]),
    [
      ['P1.1', 'CI setup', 6, []],
      ['P1.2', 'Database schema', 11, ['P1.1']],
    ],
  )
  assert.deepEqual(parsed.phases[1].plans.map((plan) => plan.id), ['P2.1'])
})

test('fixture: plan fields', () => {
  const parsed = parseRoadmap(FIXTURE)
  const ci = planById(parsed, 'P1.1')
  assert.deepEqual(ci, {
    id: 'P1.1',
    title: 'CI setup',
    description: 'Set up the pipeline.',
    doneWhen: 'pipeline green on PR',
    depends: [],
    line: 6,
    phaseId: 'P1',
  })
  const login = planById(parsed, 'P2.1')
  assert.deepEqual(login.depends, ['P1.2', 'P1.1'])
  assert.equal(login.doneWhen, null)
  assert.equal(login.phaseId, 'P2')
})

test('planIndex maps every plan with its phaseId', () => {
  const parsed = parseRoadmap(FIXTURE)
  const index = planIndex(parsed)
  assert.ok(index instanceof Map)
  assert.deepEqual([...index.keys()], ['P1.1', 'P1.2', 'P2.1'])
  assert.equal(index.get('P1.2').phaseId, 'P1')
  assert.equal(index.get('P2.1').phaseId, 'P2')
})

test('empty input yields an empty roadmap', () => {
  assert.deepEqual(parseRoadmap(''), { title: null, phases: [], errors: [] })
  assert.deepEqual(parseRoadmap(), { title: null, phases: [], errors: [] })
  assert.deepEqual(parseRoadmap(null), { title: null, phases: [], errors: [] })
})

test('title: only the first heading is used and the Roadmap: prefix is stripped', () => {
  const parsed = parseRoadmap('# Roadmap:  My project  \n\n# Second title\n\n## P1: A\n')
  assert.equal(parsed.title, 'My project')
})

test('title: plain heading without prefix, and missing title', () => {
  assert.equal(parseRoadmap('# Just a name\n\n## P1: A\n').title, 'Just a name')
  assert.equal(parseRoadmap('## P1: A\n').title, null)
  assert.equal(parseRoadmap('no headings here').title, null)
})

test('extra whitespace in headings and bullets is tolerated', () => {
  const parsed = parseRoadmap(
    '#   Roadmap:   Spaced   \n\n##   P1 :   Phase one   \n###   P1.1 : Plan one   ##\n  -   Done when :  all green  \n  -  Depends  :   —  \n',
  )
  assert.equal(parsed.title, 'Spaced')
  assert.equal(parsed.phases[0].id, 'P1')
  assert.equal(parsed.phases[0].title, 'Phase one')
  const plan = parsed.phases[0].plans[0]
  assert.equal(plan.id, 'P1.1')
  assert.equal(plan.title, 'Plan one')
  assert.equal(plan.doneWhen, 'all green')
  assert.deepEqual(plan.depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('CRLF line endings keep 1-based line numbers and clean text', () => {
  const crlf = '﻿# Roadmap: Windows\r\n\r\n## P1: Phase\r\n### P1.1: Plan\r\nDo it.\r\n- Done when: done\r\n- Depends: —\r\n'
  const parsed = parseRoadmap(crlf)
  assert.equal(parsed.title, 'Windows')
  assert.equal(parsed.phases[0].line, 3)
  assert.equal(parsed.phases[0].plans[0].line, 4)
  assert.equal(parsed.phases[0].plans[0].description, 'Do it.')
  assert.equal(parsed.phases[0].plans[0].doneWhen, 'done')
  assert.deepEqual(parsed.phases[0].plans[0].depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('depends variants: placeholder forms mean no dependencies', () => {
  const forms = ['—', '-', 'none', 'None', '', '  ']
  for (const form of forms) {
    const parsed = parseRoadmap(`## P1: A\n### P1.1: X\n- Depends: ${form}\n`)
    assert.deepEqual(parsed.phases[0].plans[0].depends, [], `form ${JSON.stringify(form)}`)
    assert.deepEqual(parsed.errors, [], `form ${JSON.stringify(form)}`)
  }
})

test('depends variants: comma and space separated lists', () => {
  const doc = [
    '## P1: A',
    '### P1.1: One',
    '### P1.2: Two',
    '### P1.3: Three',
    '### P1.4: Comma list',
    '- Depends: P1.1, P1.2',
    '### P1.5: Space list',
    '- Depends: P1.1 P1.2',
    '### P1.6: Mixed list',
    '- Depends: P1.1,P1.2   P1.3,',
    '### P1.7: Backticks and emphasis',
    '- **Depends:** `P1.1`, P1.2',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.errors, [])
  const index = planIndex(parsed)
  assert.deepEqual(index.get('P1.4').depends, ['P1.1', 'P1.2'])
  assert.deepEqual(index.get('P1.5').depends, ['P1.1', 'P1.2'])
  assert.deepEqual(index.get('P1.6').depends, ['P1.1', 'P1.2', 'P1.3'])
  assert.deepEqual(index.get('P1.7').depends, ['P1.1', 'P1.2'])
  assert.deepEqual(index.get('P1.1').depends, [])
})

test('depends: dependencies may point to plans in another phase', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: One\n## P2: B\n### P2.1: Two\n- Depends: P1.1\n')
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(planIndex(parsed).get('P2.1').depends, ['P1.1'])
})

test('descriptions: markdown under phase and plan, metadata bullets excluded', () => {
  const doc = [
    '# Roadmap: T',
    '',
    '## P1: Phase',
    'Phase paragraph with **bold**.',
    '',
    '- Phase bullet',
    '',
    '### P1.1: Plan',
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
  assert.equal(parsed.phases[0].description, 'Phase paragraph with **bold**.\n\n- Phase bullet')
  const plan = parsed.phases[0].plans[0]
  assert.equal(plan.description, 'Line one.\nLine two.\n\n#### Detail heading\n```\ncode block stays in description\n```')
  assert.equal(plan.doneWhen, 'check both')
  assert.deepEqual(plan.depends, [])
})

test('descriptions: stray bullets naming depends outside a plan are content', () => {
  const parsed = parseRoadmap('## P1: A\n- Depends: P9.9\n### P1.1: X\n')
  assert.equal(parsed.phases[0].description, '- Depends: P9.9')
  assert.deepEqual(parsed.phases[0].plans[0].depends, [])
  assert.deepEqual(parsed.errors, [])
})

test('done when: first bullet wins, empty value becomes null', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: X\n- Done when: first\n- Done when: second\n### P1.2: Y\n')
  assert.equal(parsed.phases[0].plans[0].doneWhen, 'first')
  assert.equal(parsed.phases[0].plans[1].doneWhen, null)
})

test('code fences: headings inside fences are ignored, fences keep content', () => {
  const doc = [
    '## P1: Real phase',
    '```md',
    '## P9: Fake phase',
    '### P9.1: Fake plan',
    '- Depends: P9.2',
    '```',
    '### P1.1: Real plan',
    '~~~',
    '### P1.9: Fake nested',
    '~~~',
    '## P2: Second phase',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.phases.map((phase) => phase.id), ['P1', 'P2'])
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P1.1'])
  assert.deepEqual(parsed.errors, [])
  const description = parsed.phases[0].plans[0].description
  assert.match(description, /### P1\.9: Fake nested/)
  assert.match(description, /~~~/)
  assert.match(parsed.phases[0].description, /## P9: Fake phase/)
})

test('code fences: metadata bullets inside a fence are description text', () => {
  const doc = '## P1: A\n### P1.1: X\n```\n- Depends: P1.2\n- Done when: nope\n```\n### P1.2: Y\n'
  const parsed = parseRoadmap(doc)
  const plan = parsed.phases[0].plans[0]
  assert.deepEqual(plan.depends, [])
  assert.equal(plan.doneWhen, null)
  assert.equal(plan.description, '```\n- Depends: P1.2\n- Done when: nope\n```')
  assert.deepEqual(parsed.errors, [])
})

test('plans before any phase are reported as plan-outside-phase', () => {
  const parsed = parseRoadmap('# Roadmap: T\n\n### P1.1: Early\nText\n\n- Depends: P1.2\n\n## P1: Phase\n### P1.2: Inside\n')
  assert.equal(parsed.phases.length, 1)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P1.2'])
  assert.equal(parsed.errors.length, 1)
  assert.equal(parsed.errors[0].code, 'plan-outside-phase')
  assert.equal(parsed.errors[0].line, 3)
  assert.match(parsed.errors[0].message, /P1\.1/)
  assert.equal(planIndex(parsed).has('P1.1'), false)
})

test('plan-outside-phase: plan id under a different phase', () => {
  const parsed = parseRoadmap('## P1: A\n### P2.1: Misplaced\n## P2: B\n')
  assert.deepEqual(codes(parsed), ['plan-outside-phase'])
  assert.equal(parsed.errors[0].line, 2)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P2.1'])
  assert.equal(planIndex(parsed).get('P2.1').phaseId, 'P1')
})

test('duplicate-id: repeated plan id keeps the first and reports the second', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: First\nText\n### P1.1: Second\n')
  assert.deepEqual(codes(parsed), ['duplicate-id'])
  assert.equal(parsed.errors[0].line, 4)
  assert.match(parsed.errors[0].message, /P1\.1/)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.title), ['First'])
})

test('duplicate-id: repeated phase id keeps the first, later plans are not added twice', () => {
  const parsed = parseRoadmap('## P1: First\n### P1.1: X\n## P1: Second\nContent\n')
  assert.deepEqual(codes(parsed), ['duplicate-id'])
  assert.equal(parsed.errors[0].line, 3)
  assert.equal(parsed.phases.length, 1)
  assert.equal(parsed.phases[0].title, 'First')
})

test('unknown-dependency: missing plan id', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: X\nText here\n- Depends: P1.2, P9.9\n### P1.2: Y\n')
  assert.deepEqual(codes(parsed), ['unknown-dependency'])
  assert.equal(parsed.errors[0].line, 4, 'points at the Depends bullet')
  assert.match(parsed.errors[0].message, /P9\.9/)
  assert.deepEqual(planIndex(parsed).get('P1.1').depends, ['P1.2', 'P9.9'])
})

test('unknown-dependency: phase id is not a plan', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: X\n- Depends: P1\n')
  assert.deepEqual(codes(parsed), ['unknown-dependency'])
})

test('dependency-cycle: two-node cycle is reported once', () => {
  const parsed = parseRoadmap(
    '## P1: A\n### P1.1: X\n- Depends: P1.2\n### P1.2: Y\n- Depends: P1.1\n',
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
  assert.equal(parsed.errors.length, 1)
  assert.match(parsed.errors[0].message, /P1\.1/)
  assert.match(parsed.errors[0].message, /P1\.2/)
})

test('dependency-cycle: self-dependency', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: X\n- Depends: P1.1\n')
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
  assert.equal(parsed.errors[0].line, 2)
})

test('dependency-cycle: three-node cycle plus dependent is reported once', () => {
  const parsed = parseRoadmap(
    [
      '## P1: A',
      '### P1.1: X',
      '- Depends: P1.2',
      '### P1.2: Y',
      '- Depends: P1.3',
      '### P1.3: Z',
      '- Depends: P1.1',
      '### P1.4: W',
      '- Depends: P1.1',
      '',
    ].join('\n'),
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle'])
})

test('dependency-cycle: two independent cycles are both reported', () => {
  const parsed = parseRoadmap(
    '## P1: A\n### P1.1: X\n- Depends: P1.2\n### P1.2: Y\n- Depends: P1.1\n### P1.3: Z\n- Depends: P1.4\n### P1.4: W\n- Depends: P1.3\n',
  )
  assert.deepEqual(codes(parsed), ['dependency-cycle', 'dependency-cycle'])
})

test('acyclic diamonds and cross-phase chains are not cycles', () => {
  const parsed = parseRoadmap(
    [
      '## P1: A',
      '### P1.1: Root',
      '### P1.2: Left',
      '- Depends: P1.1',
      '### P1.3: Right',
      '- Depends: P1.1',
      '## P2: B',
      '### P2.1: Join',
      '- Depends: P1.2, P1.3',
      '',
    ].join('\n'),
  )
  assert.deepEqual(parsed.errors, [])
})

test('errors are sorted by line and carry no line when not meaningful', () => {
  const parsed = parseRoadmap(
    [
      '### P1.9: Orphan',
      '## P1: A',
      '### P1.1: X',
      '- Depends: P7.7',
      '### P1.2: Y',
      '- Depends: P7.7, P1.3',
      '### P1.3: Z',
      '- Depends: P1.2, P7.7',
      '',
    ].join('\n'),
  )
  const lines = parsed.errors.map((error) => error.line)
  assert.deepEqual(lines, [...lines].sort((a, b) => a - b))
  assert.deepEqual([...codes(parsed)].sort(), [
    'dependency-cycle',
    'plan-outside-phase',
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
    '### P9.1: Not in a phase',
    '',
    '---',
    '',
    '| table | row |',
    '|---|---|',
    '',
    '#### P1.1.1: deeper heading outside',
    '',
    '## P1: Phase',
    '> quote',
    '',
    '## P2',
    '### P2.1 Bare heading without colon',
    '## P3 : Spaced colon',
    '### P3.1: Valid',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.title, 'T')
  assert.deepEqual(parsed.phases.map((phase) => phase.id), ['P1', 'P3'])
  assert.equal(parsed.phases[0].description, '> quote')
  assert.deepEqual(parsed.phases[1].plans.map((plan) => plan.id), ['P3.1'])
  assert.deepEqual(codes(parsed), ['plan-outside-phase'])
})

test('a plan heading closes the previous plan; a phase heading closes the previous phase', () => {
  const parsed = parseRoadmap('## P1: A\n### P1.1: X\nx1\n### P1.2: Y\ny1\n## P2: B\nz\n')
  assert.equal(parsed.phases[0].plans[0].description, 'x1')
  assert.equal(parsed.phases[0].plans[1].description, 'y1')
  assert.equal(parsed.phases[1].description, 'z')
  assert.equal(parsed.phases[0].description, '')
})

test('never throws on odd input', () => {
  for (const input of ['', '\n\n\n', '###', '##:', '#', '```\n```', '## P1: A\n### P1.1:\n- Depends:\n', '### P1.1: X']) {
    assert.doesNotThrow(() => parseRoadmap(input))
  }
  assert.deepEqual(planIndex({}), new Map())
  assert.deepEqual(planIndex(null), new Map())
  assert.deepEqual(planIndex({ phases: [{ id: 'P1', plans: null }] }), new Map())
})

test('indented code: 4+-space indented headings after a blank line stay description', () => {
  const doc = [
    '## P1: A',
    '### P1.1: Real plan',
    'Example:',
    '',
    '    ### P1.2: example plan',
    '    text in code',
    '',
    '### P1.3: Another real plan',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P1.1', 'P1.3'])
  assert.equal(parsed.phases[0].plans[0].description, 'Example:\n\n    ### P1.2: example plan\n    text in code')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: tab-indented headings and metadata are literal text', () => {
  const doc = [
    '## P1: A',
    '### P1.1: Real plan',
    '',
    '\t### P1.9: tab plan',
    '\t- Depends: P9.9',
    '',
    '### P1.2: Second real plan',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P1.1', 'P1.2'])
  const plan = parsed.phases[0].plans[0]
  assert.deepEqual(plan.depends, [])
  assert.equal(plan.description, '\t### P1.9: tab plan\n\t- Depends: P9.9')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: indented Depends / Done when are not metadata', () => {
  const doc = '## P1: A\n### P1.1: X\n\n    - Depends: P1.2\n    - Done when: indented\n\n'
  const parsed = parseRoadmap(doc)
  const plan = parsed.phases[0].plans[0]
  assert.deepEqual(plan.depends, [])
  assert.equal(plan.doneWhen, null)
  assert.equal(plan.description, '    - Depends: P1.2\n    - Done when: indented')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: a file that starts with an indented heading has no plan', () => {
  const parsed = parseRoadmap('    ### P1.1: example\n    - Depends: P1.9\n')
  assert.deepEqual(parsed.phases, [])
  assert.deepEqual(parsed.errors, [])
})

test('headings and metadata are recognized with up to 3 leading spaces', () => {
  const doc = '   ## P1: A\n  ### P1.1: X\n   - Depends: —\n   - Done when: bullet with 3 spaces\n'
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.phases[0].id, 'P1')
  const plan = parsed.phases[0].plans[0]
  assert.equal(plan.id, 'P1.1')
  assert.deepEqual(plan.depends, [])
  assert.equal(plan.doneWhen, 'bullet with 3 spaces')
  assert.equal(plan.description, '')
  assert.deepEqual(parsed.errors, [])
})

test('indented code: an indented fence does not open a block', () => {
  const doc = '## P1: A\n### P1.1: X\n\n    ```\n### P1.2: after indented fence\n'
  const parsed = parseRoadmap(doc)
  assert.deepEqual(parsed.phases[0].plans.map((plan) => plan.id), ['P1.1', 'P1.2'])
  assert.equal(parsed.phases[0].plans[0].description, '    ```')
})

test('metadata value keeps inline emphasis verbatim', () => {
  const doc = [
    '## P1: A',
    '### P1.1: X',
    '- Done when: preserve **bold** and __under__ and _it_',
    '- Depends: —',
    '### P1.2: Y',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  assert.equal(parsed.phases[0].plans[0].doneWhen, 'preserve **bold** and __under__ and _it_')
  assert.deepEqual(parsed.errors, [])
})

test('metadata label emphasis is tolerated and does not leak into the value', () => {
  const doc = [
    '## P1: A',
    '### P1.1: X',
    '- **Done when:** value with **bold**',
    '- **Depends:** P1.2',
    '### P1.2: Y',
    '',
  ].join('\n')
  const parsed = parseRoadmap(doc)
  const plan = parsed.phases[0].plans[0]
  assert.equal(plan.doneWhen, 'value with **bold**')
  assert.deepEqual(plan.depends, ['P1.2'])
  assert.deepEqual(parsed.errors, [])
})
