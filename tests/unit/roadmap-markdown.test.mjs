// Lossless ROADMAP.md import / deterministic export (docs/features/roadmap-store.md §6).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  importRoadmapMarkdown, renderRoadmapMarkdown, semanticProjection, sourceInventory, verifyDoc,
} from '../../src/core/roadmap-markdown.mjs'
import { DOC_BYTES_MAX, DESCRIPTION_MAX, normalizeDoc } from '../../src/core/roadmap-doc.mjs'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const meta = { projectId: 'p1', now: 1000, source: 'markdown' }
const imp = (text, extra = {}) => importRoadmapMarkdown(text, { ...meta, ...extra })

function rejects(text, { line, match } = {}) {
  let error
  try { imp(text) } catch (e) { error = e }
  assert.ok(error, 'expected the import to be rejected')
  assert.equal(error.code, 'roadmap-invalid')
  assert.equal(error.status, 422)
  assert.ok(Array.isArray(error.details?.errors) && error.details.errors.length > 0)
  if (line !== undefined) assert.ok(error.details.errors.some((e) => e.line === line), `no error on line ${line}: ${JSON.stringify(error.details.errors)}`)
  if (match) assert.match(error.message, match)
  return error
}

function roundTrips(doc) {
  const text = renderRoadmapMarkdown(doc)
  const again = imp(text)
  assert.deepEqual(semanticProjection(again), semanticProjection(doc))
  assert.equal(renderRoadmapMarkdown(again), text)
  return { text, again }
}

const task = (id, extra = {}) => ({ id, title: `Task ${id}`, description: '', doneWhen: null, depends: [], feedbackId: null, ...extra })
const doc = (milestones, extra = {}) => normalizeDoc({
  projectId: 'p1', version: 1, title: 'Demo', preamble: '', milestones, importedFrom: null, updatedAt: 1, ...extra,
})
const milestone = (id, tasks = [], extra = {}) => ({ id, title: `Milestone ${id}`, description: '', dropped: null, tasks, ...extra })

for (const [name, rel] of [['fixture', '../fixtures/ROADMAP.md'], ['repository', '../../ROADMAP.md']]) {
  test(`${name} ROADMAP.md: import → render → import has an empty semantic diff and a byte-identical render`, () => {
    const first = imp(read(rel))
    assert.ok(first.milestones.length > 0)
    const { text } = roundTrips(first)
    assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'))
    assert.equal(verifyDoc(first).errors.length, 0)
  })
}

test('the fixture imports to the expected document', () => {
  const d = imp(read('../fixtures/ROADMAP.md'))
  assert.equal(d.title, 'Demo project')
  assert.equal(d.preamble, '')
  assert.deepEqual(d.milestones.map((m) => m.id), ['M1', 'M2'])
  assert.deepEqual(d.milestones[0].tasks[0], {
    id: 'M1.1', title: 'CI setup', description: 'Set up the pipeline.', doneWhen: 'pipeline green on PR', depends: [], feedbackId: null,
  })
  assert.deepEqual(d.milestones[1].tasks[0].depends, ['M1.2', 'M1.1'])
  assert.equal(d.version, 1)
  assert.equal(d.updatedAt, 1000)
})

test('the repository ROADMAP.md keeps its preamble, dropped markers and feedback marker', () => {
  const d = imp(read('../../ROADMAP.md'))
  assert.match(d.preamble, /^MVP, hardening/)
  assert.equal(d.milestones.find((m) => m.id === 'M2').dropped.date, '2026-12-01')
  assert.equal(d.milestones.find((m) => m.id === 'M6').tasks.find((t) => t.id === 'M6.4').feedbackId, 'fb_a8fd518b-a182-4007-9c2e-74a2e68a7291')
})

test('preamble round-trips, including inner blank lines and indentation', () => {
  const d = imp('# Roadmap: X\n\nIntro line.   \n\n  indented keep\n- a list\n\n## M1: A\n### M1.1: T\n- Depends: —\n')
  assert.equal(d.preamble, 'Intro line.\n\n  indented keep\n- a list')
  const { text } = roundTrips(d)
  assert.ok(text.startsWith('# Roadmap: X\n\nIntro line.\n\n  indented keep\n- a list\n\n## M1: A\n'))
  assert.equal(sourceInventory(text).preamble, d.preamble)
})

test('a second Done when bullet on one task is rejected naming its line, in any emphasis form', () => {
  rejects('## M1: A\n### M1.1: T\n- Done when: x\n- Done when: y\n', { line: 4, match: /second Done when/ })
  rejects('## M1: A\n### M1.1: T\n- Done when: x\n- **Done when:** y\n- Depends: —\n', { line: 4 })
  rejects('## M1: A\n### M1.1: T\n* __Done when__: x\n\nmore\n+ Done when: y\n', { line: 6 })
})

test('a heading in the preamble is rejected as lost content', () => {
  rejects('# Roadmap: X\n\nIntro\n\n### Notes\ntext\n\n## M1: A\n', { line: 5 })
  rejects('#### Deep\n## M1: A\n', { line: 1 })
  rejects('# Roadmap: X\n# Another title\n## M1: A\n', { line: 2 })
})

test('a non-milestone ## heading with content is rejected (the parser drops it)', () => {
  rejects('# Roadmap: X\n\n## M1: A\n### M1.1: T\n- Depends: —\n\n## Notes\nthis would vanish\n', { line: 7, match: /Notes/ })
  rejects('## M1: A\n# Second H1 later\ntext\n', { line: 2 })
})

test('duplicate, legacy and orphaned task headings are rejected', () => {
  rejects('## M1: A\n### M1.1: T\n### M1.1: Again\nlost\n', { line: 3 })
  rejects('## M1: A\n### P1.1: Old\n', { line: 2 })
  rejects('## M1: A\n## Notes\n### M1.2: orphan\n', { line: 3 })
  rejects('## M1: A\n### M1.1: T\n- Depends: M9.9\n')
  rejects('## M1: A\n### M1.1: T\n<!-- roadmap-dropped: 2026-01-01 | stray -->\n', { line: 3 })
})

test('feedback markers map to feedbackId; stray or repeated markers are rejected', () => {
  const d = imp('## M1: A\n### M1.1: T\n- Depends: —\n<!-- roadmap-feedback:fb_1 -->\n### M1.2: U\n- Depends: M1.1\n')
  assert.equal(d.milestones[0].tasks[0].feedbackId, 'fb_1')
  assert.equal(d.milestones[0].tasks[1].feedbackId, null)
  const { text } = roundTrips(d)
  assert.match(text, /- Depends: —\n<!-- roadmap-feedback:fb_1 -->\n/)
  rejects('## M1: A\n### M1.1: T\n<!-- roadmap-feedback:fb_1 -->\n<!-- roadmap-feedback:fb_2 -->\n', { line: 4 })
  rejects('## M1: A\n<!-- roadmap-feedback:fb_1 -->\n### M1.1: T\n', { line: 2 })
  rejects('## M1: A\n### M1.1: T\n<!-- roadmap-feedback:fb_1 -->\n### M1.2: U\n<!-- roadmap-feedback:fb_1 -->\n', { match: /same feedbackId/ })
})

test('a dropped milestone round-trips with its date and reason directly under the heading', () => {
  const d = imp('## M1: A\nGoal text.\n<!-- roadmap-dropped: 2026-12-01 | Not needed — superseded -->\n### M1.1: T\n')
  assert.deepEqual(d.milestones[0].dropped, { date: '2026-12-01', reason: 'Not needed — superseded' })
  const { text } = roundTrips(d)
  assert.ok(text.startsWith('## M1: A\n<!-- roadmap-dropped: 2026-12-01 | Not needed — superseded -->\nGoal text.\n'))
})

test('a multi-line doneWhen round-trips with two-space continuation lines', () => {
  const d = imp('## M1: A\n### M1.1: T\n- Done when: first\n  second line\n    third\n- Depends: —\n')
  assert.equal(d.milestones[0].tasks[0].doneWhen, 'first\nsecond line\nthird')
  const { text } = roundTrips(d)
  assert.match(text, /- Done when: first\n {2}second line\n {2}third\n- Depends: —/)
})

test('empty depends renders an em dash; a null doneWhen omits the bullet', () => {
  const text = renderRoadmapMarkdown(doc([milestone('M1', [task('M1.1')])]))
  assert.equal(text, '# Roadmap: Demo\n\n## M1: Milestone M1\n\n### M1.1: Task M1.1\n- Depends: —\n')
})

test('a null title omits the H1; meta.title fills only a file without an H1', () => {
  const d = doc([milestone('M1')], { title: null, preamble: 'Hello' })
  assert.equal(renderRoadmapMarkdown(d), 'Hello\n\n## M1: Milestone M1\n')
  assert.equal(renderRoadmapMarkdown(doc([], { title: null })), '\n')
  assert.equal(imp('## M1: A\n', { title: 'repo-name' }).title, 'repo-name')
  assert.equal(imp('# Roadmap: Real\n## M1: A\n', { title: 'repo-name' }).title, 'Real')
  assert.equal(imp('## M1: A\n').title, null)
  roundTrips(d)
})

test('importedFrom depends on the source', () => {
  const base = { path: 'ROADMAP.md', fileHash: 'h1' }
  assert.deepEqual(imp('## M1: A\n', { ...base, source: 'git', commit: 'abc' }).importedFrom, { commit: 'abc', path: 'ROADMAP.md', fileHash: 'h1', at: 1000 })
  assert.deepEqual(imp('## M1: A\n', { ...base, source: 'worktree' }).importedFrom, { commit: null, path: 'ROADMAP.md', fileHash: 'h1', at: 1000 })
  assert.equal(imp('## M1: A\n', { ...base, source: 'markdown' }).importedFrom, null)
})

test('CRLF and a BOM import like LF text', () => {
  const lf = imp('# Roadmap: X\n\nIntro\n\n## M1: A\nDesc\n### M1.1: T\n- Done when: a\n  b\n- Depends: —\n')
  const crlf = imp('\uFEFF# Roadmap: X\r\n\r\nIntro\r\n\r\n## M1: A\r\nDesc\r\n### M1.1: T\r\n- Done when: a\r\n  b\r\n- Depends: —\r\n')
  assert.deepEqual(semanticProjection(crlf), semanticProjection(lf))
})

test('verifyDoc refuses free text that would forge structure', () => {
  const cases = [
    [{ description: 'intro\n## X' }, 'description'],
    [{ description: '- Depends: M1.1' }, 'description'],
    [{ description: '- **Done when:** x' }, 'description'],
    [{ description: '### M1.9: fake task' }, 'description'],
    [{ description: '<!-- roadmap-feedback:fb_9 -->' }, 'description'],
    [{ description: '```js\nconst a = 1' }, 'description'],
    [{ doneWhen: 'ok\n## x' }, 'doneWhen'],
    [{ doneWhen: 'ok\n- Depends: M1.1' }, 'doneWhen'],
    [{ doneWhen: 'ok\n```' }, 'doneWhen'],
  ]
  for (const [patch, key] of cases) {
    const { errors } = verifyDoc(doc([milestone('M1', [task('M1.1'), task('M1.2', patch)])]))
    assert.equal(errors[0]?.code, 'invalid-roadmap-edit', JSON.stringify(patch))
    assert.equal(errors[0].field, `milestones.M1.tasks.M1.2.${key}`)
  }
  assert.equal(verifyDoc(doc([milestone('M1', [], { description: '# H1' })])).errors[0].field, 'milestones.M1.description')
  assert.equal(verifyDoc(doc([], { preamble: '### Notes' })).errors[0].field, 'preamble')
  assert.equal(verifyDoc(doc([], { title: 'Closing #' })).errors[0].field, 'title')
})

test('a balanced fence with a fake milestone and a ### subheading are content and round-trip', () => {
  const description = 'Intro\n\n### Notes\nSome notes.\n\n```md\n## M9: x\n- Depends: M1.1\n```\n\n#### Deep heading\n<!-- an ordinary comment -->\n\n    ## indented code'
  const d = doc([milestone('M1', [task('M1.1', { description, doneWhen: 'all good\nreally' })], { description: 'Goal.\n\n### Context\nwhy' })])
  assert.deepEqual(verifyDoc(d), { errors: [], warnings: [] })
  const { again } = roundTrips(d)
  assert.equal(again.milestones[0].tasks[0].description, description)
  assert.equal(again.milestones.length, 1)
})

test('verifyDoc enforces DOC_BYTES_MAX on the rendered UTF-8 bytes', () => {
  const big = 'x'.repeat(DESCRIPTION_MAX)
  const count = Math.ceil(DOC_BYTES_MAX / DESCRIPTION_MAX) + 1
  const milestones = Array.from({ length: count }, (_, i) => milestone(`M${i + 1}`, [], { description: big }))
  const { errors } = verifyDoc(doc(milestones))
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'invalid-roadmap-edit')
  assert.match(errors[0].message, /bytes/)
})

test('sourceInventory lists structure, Done when bullets, markers, and loss headings', () => {
  const inv = sourceInventory('# Roadmap: X\nPre\n## M1: A\n### Sub\n### M1.1: T\n- Done when: a\n<!-- roadmap-feedback:f1 -->\n```\n## M5: in fence\n```\n## Notes\n')
  assert.equal(inv.titleLine, 1)
  assert.equal(inv.preamble, 'Pre')
  assert.deepEqual(inv.milestones, [{ id: 'M1', line: 3 }])
  assert.deepEqual(inv.tasks, [{ id: 'M1.1', milestoneId: 'M1', line: 5 }])
  assert.deepEqual(inv.doneWhenBullets, [{ taskId: 'M1.1', line: 6 }])
  assert.deepEqual(inv.feedbackMarkers, [{ id: 'f1', taskId: 'M1.1', milestoneId: 'M1', line: 7 }])
  assert.deepEqual(inv.lossHeadings, [{ level: 2, text: 'Notes', line: 11 }])
})
