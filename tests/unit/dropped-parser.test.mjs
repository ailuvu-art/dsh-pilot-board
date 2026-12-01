import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRoadmap, DROPPED_MARKER } from '../../src/core/parser.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Kept
### M1.1: One
- Done when: x
- Depends: —

## M2: Gone
<!-- roadmap-dropped: 2026-12-01 | Out of scope | after redesign -->
Goal text.

### M2.1: Two
- Done when: y
- Depends: M1.1
<!-- roadmap-dropped: 2026-12-02 | inside a task: ignored -->
`

test('a marker under the milestone heading marks it dropped; the reason keeps later pipes', () => {
  const parsed = parseRoadmap(ROADMAP)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.milestones[0].dropped, null)
  assert.deepEqual(parsed.milestones[1].dropped, { date: '2026-12-01', reason: 'Out of scope | after redesign', line: 9 })
  assert.equal(parsed.milestones[1].description, 'Goal text.')
})

test('a marker inside a task, a fenced block or before any milestone is ignored, never content', () => {
  const parsed = parseRoadmap(ROADMAP)
  assert.equal(parsed.milestones[1].tasks[0].description, '')
  const fenced = parseRoadmap('## M1: A\n```\n<!-- roadmap-dropped: 2026-12-01 | x -->\n```\n')
  assert.equal(fenced.milestones[0].dropped, null)
  const outside = parseRoadmap('<!-- roadmap-dropped: 2026-12-01 | x -->\n## M1: A\n')
  assert.equal(outside.milestones[0].dropped, null)
})

test('the first marker wins; a malformed marker is plain content', () => {
  const twice = parseRoadmap('## M1: A\n<!-- roadmap-dropped: 2026-12-01 | first -->\n<!-- roadmap-dropped: 2026-12-03 | second -->\n')
  assert.equal(twice.milestones[0].dropped.reason, 'first')
  assert.equal(DROPPED_MARKER.test('<!-- roadmap-dropped: 12/01/2026 | x -->'), false)
  assert.equal(DROPPED_MARKER.test('<!-- roadmap-dropped: 2026-12-01 |  -->'), false)
})
