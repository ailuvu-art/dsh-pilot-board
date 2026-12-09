// Pure roadmap document model (docs/features/roadmap-store.md §2.2, §3.3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEPENDS_MAX, DESCRIPTION_MAX, DONE_WHEN_MAX, MILESTONES_MAX, TASKS_PER_MILESTONE_MAX, TITLE_MAX,
  addMilestoneDoc, addTaskDoc, docToParsed, dropMilestoneDoc, emptyRoadmapDoc, nextMilestoneId, nextTaskId,
  normalizeDoc, removeMilestoneDoc, removeTaskDoc, reorderMilestones, reorderTasks, restoreMilestoneDoc,
  roadmapDocSchema, updateMilestoneDoc, updateTaskDoc, validateDoc,
} from '../../src/core/roadmap-doc.mjs'

/** zod resolution mirrors tests/unit/domain-schema.test.mjs (local, else a DSH checkout). */
function resolveZod() {
  const tried = []
  try {
    const zod = createRequire(import.meta.url)('zod')
    return { z: zod.z ?? zod }
  } catch { tried.push('local') }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    process.env.DSH_CHECKOUT,
    path.resolve(here, '../../../deepseek-harness'),
    path.resolve(here, '../../../../deepseek-harness'),
  ].filter(Boolean)
  for (const root of candidates) {
    for (const anchor of [path.join(root, 'packages/storage/storage-domain/package.json'), path.join(root, 'package.json')]) {
      if (!existsSync(anchor)) continue
      try {
        const zod = createRequire(anchor)('zod')
        return { z: zod.z ?? zod }
      } catch { tried.push(anchor) }
    }
  }
  return { z: null, tried }
}
const { z, tried } = resolveZod()
const zodSkip = z ? false : `zod not resolvable (tried ${tried?.join(', ')})`

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

const task = (id, extra = {}) => ({ id, title: `Task ${id}`, description: '', doneWhen: null, depends: [], feedbackId: null, ...extra })
const milestone = (id, tasks = [], extra = {}) => ({ id, title: `Milestone ${id}`, description: '', dropped: null, tasks, ...extra })
const makeDoc = (milestones, extra = {}) => deepFreeze({
  projectId: 'p1', version: 3, title: 'Demo', preamble: '', milestones, importedFrom: null, updatedAt: 5, ...extra,
})
const sample = () => makeDoc([
  milestone('M1', [task('M1.1'), task('M1.2', { depends: ['M1.1'] })]),
  milestone('M2', [task('M2.1', { depends: ['M1.2'] })]),
])
const ids = (doc) => doc.milestones.map((m) => `${m.id}[${m.tasks.map((t) => t.id).join(',')}]`).join(' ')

function throwsCode(fn, code, status) {
  let error
  try { fn() } catch (e) { error = e }
  assert.ok(error, `expected ${code}`)
  assert.equal(error.code, code, error.message)
  if (status) assert.equal(error.status, status)
  return error
}

test('emptyRoadmapDoc starts at version 1 with nothing in it', () => {
  assert.deepEqual(emptyRoadmapDoc({ projectId: 'p', title: 'T', now: 9 }), {
    projectId: 'p', version: 1, title: 'T', preamble: '', milestones: [], importedFrom: null, updatedAt: 9,
  })
  assert.equal(emptyRoadmapDoc({ projectId: 'p', now: 9 }).title, null)
})

test('normalizeDoc canonicalizes text, doneWhen and depends without mutating its input', () => {
  const input = makeDoc([{ id: 'M1', title: '  A  ', description: '\r\n\r\n  keep indent  \r\nnext\t\r\n\r\n', tasks: [
    { id: 'M1.1', title: ' T ', doneWhen: '  one \r\n\r\n  two  ', depends: ['M1.2', 'M1.2', ' M1.3'] },
    { id: 'M1.2', title: 'U', doneWhen: '   ', feedbackId: '' },
  ] }], { title: '  ', preamble: 'Intro  \n\n' })
  const out = normalizeDoc(input)
  assert.equal(out.title, null)
  assert.equal(out.preamble, 'Intro')
  assert.equal(out.milestones[0].title, 'A')
  assert.equal(out.milestones[0].description, '  keep indent\nnext')
  assert.equal(out.milestones[0].dropped, null)
  assert.deepEqual(out.milestones[0].tasks[0], { id: 'M1.1', title: 'T', description: '', doneWhen: 'one\ntwo', depends: ['M1.2', 'M1.3'], feedbackId: null })
  assert.equal(out.milestones[0].tasks[1].doneWhen, null)
  assert.equal(out.milestones[0].tasks[1].feedbackId, null)
  assert.notEqual(out.milestones, input.milestones)
})

test('id allocation advances past doc ids and reserved ids', () => {
  const doc = sample()
  assert.equal(nextMilestoneId(doc), 'M3')
  assert.equal(nextMilestoneId(doc, new Set(['M7.2'])), 'M8')
  assert.equal(nextMilestoneId(doc, new Set(['M9'])), 'M10')
  assert.equal(nextMilestoneId(makeDoc([])), 'M1')
  assert.equal(nextTaskId(doc, 'M1'), 'M1.3')
  assert.equal(nextTaskId(doc, 'M1', new Set(['M1.7', 'M2.9', 'M11.20'])), 'M1.8')
  assert.equal(nextTaskId(doc, 'M3'), 'M3.1')
  assert.equal(nextTaskId(makeDoc([milestone('M1'), milestone('M11', [task('M11.4')])]), 'M1'), 'M1.1')
})

test('addMilestoneDoc appends, prepends, inserts after, and allocates ids', () => {
  const doc = sample()
  const appended = addMilestoneDoc(doc, { title: ' New ', description: 'Goal' }, { reserved: new Set(['M4.1']) })
  assert.equal(appended.milestone.id, 'M5')
  assert.deepEqual(appended.milestone, { id: 'M5', title: 'New', description: 'Goal', dropped: null, tasks: [] })
  assert.equal(ids(appended.doc), 'M1[M1.1,M1.2] M2[M2.1] M5[]')
  assert.equal(appended.doc.version, 3, 'helpers never bump the version')
  assert.equal(ids(addMilestoneDoc(doc, { title: 'X', afterMilestoneId: null }).doc), 'M3[] M1[M1.1,M1.2] M2[M2.1]')
  assert.equal(ids(addMilestoneDoc(doc, { id: 'M9', title: 'X', afterMilestoneId: 'M1' }).doc), 'M1[M1.1,M1.2] M9[] M2[M2.1]')
})

test('addMilestoneDoc refuses bad, duplicate and reserved ids and unknown anchors', () => {
  const doc = sample()
  throwsCode(() => addMilestoneDoc(doc, { id: 'M2', title: 'X' }), 'duplicate-roadmap-id', 409)
  throwsCode(() => addMilestoneDoc(doc, { id: 'M4', title: 'X' }, { reserved: new Set(['M4']) }), 'duplicate-roadmap-id', 409)
  throwsCode(() => addMilestoneDoc(doc, { id: 'M0', title: 'X' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addMilestoneDoc(doc, { id: 'M1.5', title: 'X' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addMilestoneDoc(doc, { title: '  ' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addMilestoneDoc(doc, { title: 'X', description: 3 }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addMilestoneDoc(doc, { title: 'X', afterMilestoneId: 'M8' }), 'unknown-milestone', 404)
})

test('updateMilestoneDoc edits text, drops with a default date, and restores', () => {
  const doc = sample()
  const edited = updateMilestoneDoc(doc, 'M2', { title: 'Renamed', description: 'Why' })
  assert.equal(edited.milestone.title, 'Renamed')
  assert.equal(edited.doc.milestones[1].description, 'Why')
  const dropped = updateMilestoneDoc(doc, 'M2', { dropped: { reason: ' Not needed ' } }, { today: '2026-12-02' })
  assert.deepEqual(dropped.milestone.dropped, { date: '2026-12-02', reason: 'Not needed' })
  assert.deepEqual(dropMilestoneDoc(doc, 'M1', { date: '2026-01-02', reason: 'r' }).milestone.dropped, { date: '2026-01-02', reason: 'r' })
  assert.equal(restoreMilestoneDoc(deepFreeze(dropped.doc), 'M2').milestone.dropped, null)
  throwsCode(() => updateMilestoneDoc(doc, 'M2', { dropped: { reason: '' } }, { today: '2026-12-02' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => updateMilestoneDoc(doc, 'M2', { dropped: { reason: 'a\nb' } }, { today: '2026-12-02' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => updateMilestoneDoc(doc, 'M2', { dropped: { reason: 'x'.repeat(1001) } }, { today: '2026-12-02' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => updateMilestoneDoc(doc, 'M2', { dropped: { reason: 'r' } }), 'invalid-roadmap-edit', 400)
  throwsCode(() => updateMilestoneDoc(doc, 'M2', { title: '' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => updateMilestoneDoc(doc, 'M7', { title: 'x' }), 'unknown-milestone', 404)
})

test('removeMilestoneDoc guards active tasks and dependents in other milestones', () => {
  const doc = sample()
  throwsCode(() => removeMilestoneDoc(doc, 'M1'), 'task-has-dependents', 409)
  const error = throwsCode(() => removeMilestoneDoc(doc, 'M1'), 'task-has-dependents')
  assert.deepEqual(error.details.dependents, ['M2.1'])
  const states = new Map([['M2.1', 'in_progress']])
  throwsCode(() => removeMilestoneDoc(doc, 'M2', { taskStates: states }), 'task-active', 409)
  throwsCode(() => removeMilestoneDoc(doc, 'M2', { taskStates: new Map([['M2.1', 'review']]) }), 'task-active', 409)
  throwsCode(() => removeMilestoneDoc(doc, 'M2', { taskStates: new Map([['M2.1', 'blocked']]) }), 'task-active', 409)
  const removed = removeMilestoneDoc(doc, 'M2', { taskStates: new Map([['M2.1', 'done']]) })
  assert.equal(removed.removed.id, 'M2')
  assert.equal(ids(removed.doc), 'M1[M1.1,M1.2]')
  throwsCode(() => removeMilestoneDoc(doc, 'M5'), 'unknown-milestone', 404)
})

test('reorderMilestones and reorderTasks need an exact permutation', () => {
  const doc = sample()
  assert.equal(ids(reorderMilestones(doc, ['M2', 'M1']).doc), 'M2[M2.1] M1[M1.1,M1.2]')
  for (const bad of [['M1'], ['M1', 'M1'], ['M1', 'M2', 'M3'], ['M1', 'M3'], 'M1,M2']) {
    throwsCode(() => reorderMilestones(doc, bad), 'invalid-roadmap-edit', 400)
  }
  assert.equal(ids(reorderTasks(doc, 'M1', ['M1.2', 'M1.1']).doc), 'M1[M1.2,M1.1] M2[M2.1]')
  throwsCode(() => reorderTasks(doc, 'M1', ['M1.2']), 'invalid-roadmap-edit', 400)
  throwsCode(() => reorderTasks(doc, 'M1', ['M1.2', 'M2.1']), 'invalid-roadmap-edit', 400)
  throwsCode(() => reorderTasks(doc, 'M9', []), 'unknown-milestone', 404)
})

test('addTaskDoc appends, prepends, inserts after, and allocates past reservations', () => {
  const doc = sample()
  const added = addTaskDoc(doc, 'M1', { title: 'T', doneWhen: ' a \n b ', depends: ['M1.1', 'M1.1'] }, { reserved: new Set(['M1.4']) })
  assert.deepEqual(added.task, { id: 'M1.5', title: 'T', description: '', doneWhen: 'a\nb', depends: ['M1.1'], feedbackId: null })
  assert.equal(ids(added.doc), 'M1[M1.1,M1.2,M1.5] M2[M2.1]')
  assert.equal(ids(addTaskDoc(doc, 'M1', { title: 'T', afterTaskId: null }).doc), 'M1[M1.3,M1.1,M1.2] M2[M2.1]')
  assert.equal(ids(addTaskDoc(doc, 'M1', { id: 'M1.9', title: 'T', afterTaskId: 'M1.1' }).doc), 'M1[M1.1,M1.9,M1.2] M2[M2.1]')
})

test('addTaskDoc refuses bad, duplicate and reserved ids, bad fields and unknown targets', () => {
  const doc = sample()
  throwsCode(() => addTaskDoc(doc, 'M1', { id: 'M1.2', title: 'T' }), 'duplicate-roadmap-id', 409)
  throwsCode(() => addTaskDoc(doc, 'M1', { id: 'M1.4', title: 'T' }, { reserved: new Set(['M1.4']) }), 'duplicate-roadmap-id', 409)
  throwsCode(() => addTaskDoc(doc, 'M1', { id: 'M2.4', title: 'T' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addTaskDoc(doc, 'M1', { id: 'M1.0', title: 'T' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addTaskDoc(doc, 'M1', { title: '' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addTaskDoc(doc, 'M1', { title: 'T', doneWhen: 5 }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addTaskDoc(doc, 'M1', { title: 'T', depends: 'M1.1' }), 'invalid-roadmap-edit', 400)
  throwsCode(() => addTaskDoc(doc, 'M9', { title: 'T' }), 'unknown-milestone', 404)
  throwsCode(() => addTaskDoc(doc, 'M1', { title: 'T', afterTaskId: 'M2.1' }), 'unknown-task', 404)
})

test('updateTaskDoc patches only the given fields', () => {
  const doc = sample()
  const { task: updated, doc: next } = updateTaskDoc(doc, 'M2.1', { title: 'New', doneWhen: 'x', depends: [] })
  assert.deepEqual(updated, { id: 'M2.1', title: 'New', description: '', doneWhen: 'x', depends: [], feedbackId: null })
  assert.equal(next.milestones[1].tasks[0].title, 'New')
  assert.equal(updateTaskDoc(deepFreeze(next), 'M2.1', { doneWhen: null }).task.doneWhen, null)
  throwsCode(() => updateTaskDoc(doc, 'M2.9', { title: 'x' }), 'unknown-task', 404)
  throwsCode(() => updateTaskDoc(doc, 'M2.1', { description: null }), 'invalid-roadmap-edit', 400)
})

test('removeTaskDoc guards active tasks and dependents across milestones', () => {
  const doc = sample()
  const error = throwsCode(() => removeTaskDoc(doc, 'M1.2'), 'task-has-dependents', 409)
  assert.deepEqual(error.details.dependents, ['M2.1'])
  throwsCode(() => removeTaskDoc(doc, 'M2.1', { taskStates: new Map([['M2.1', 'review']]) }), 'task-active', 409)
  const removed = removeTaskDoc(doc, 'M2.1', { taskStates: new Map([['M2.1', 'todo']]) })
  assert.equal(removed.removed.id, 'M2.1')
  assert.equal(ids(removed.doc), 'M1[M1.1,M1.2] M2[]')
  throwsCode(() => removeTaskDoc(doc, 'M3.1'), 'unknown-task', 404)
})

test('validateDoc accepts a valid doc and reports dependency problems', () => {
  assert.deepEqual(validateDoc(sample()), { errors: [], warnings: [] })
  const codes = (doc) => validateDoc(deepFreeze(normalizeDoc(doc))).errors.map((e) => e.code)
  assert.deepEqual(codes(makeDoc([milestone('M1', [task('M1.1', { depends: ['M1.9'] })])])), ['unknown-dependency'])
  const self = validateDoc(makeDoc([milestone('M1', [task('M1.1', { depends: ['M1.1'] })])])).errors
  assert.deepEqual(self.map((e) => e.code), ['invalid-roadmap-edit'])
  assert.equal(self[0].field, 'milestones.M1.tasks.M1.1.depends')
  const cycle = validateDoc(makeDoc([
    milestone('M1', [task('M1.1', { depends: ['M2.1'] })]),
    milestone('M2', [task('M2.1', { depends: ['M1.1'] })]),
  ])).errors
  assert.deepEqual(cycle.map((e) => e.code), ['dependency-cycle'])
  assert.match(cycle[0].message, /M1\.1 → M2\.1 → M1\.1/)
})

test('validateDoc reports duplicate ids, foreign task ids and duplicate feedbackIds', () => {
  const dup = validateDoc(makeDoc([milestone('M1', [task('M1.1')]), milestone('M1')])).errors
  assert.deepEqual(dup.map((e) => e.code), ['duplicate-roadmap-id'])
  const foreign = validateDoc(makeDoc([milestone('M1', [task('M2.1')])])).errors
  assert.deepEqual(foreign.map((e) => e.code), ['invalid-roadmap-edit'])
  const twice = validateDoc(makeDoc([milestone('M1', [task('M1.1'), task('M1.1')])])).errors
  assert.deepEqual(twice.map((e) => e.code), ['duplicate-roadmap-id'])
  const feedback = validateDoc(makeDoc([milestone('M1', [task('M1.1', { feedbackId: 'fb' }), task('M1.2', { feedbackId: 'fb' })])])).errors
  assert.deepEqual(feedback.map((e) => e.code), ['roadmap-invalid'])
  assert.match(feedback[0].message, /M1\.1.*M1\.2/)
  const badFeedback = validateDoc(makeDoc([milestone('M1', [task('M1.1', { feedbackId: 'a b' })])])).errors
  assert.deepEqual(badFeedback.map((e) => e.code), ['invalid-roadmap-edit'])
})

test('validateDoc enforces caps and single-line titles', () => {
  const first = (doc) => validateDoc(doc).errors[0]
  const many = Array.from({ length: MILESTONES_MAX + 1 }, (_, i) => milestone(`M${i + 1}`))
  assert.equal(first(makeDoc(many)).code, 'invalid-roadmap-edit')
  assert.equal(validateDoc(makeDoc(many.slice(0, MILESTONES_MAX))).errors.length, 0)
  const tasks = Array.from({ length: TASKS_PER_MILESTONE_MAX + 1 }, (_, i) => task(`M1.${i + 1}`))
  assert.equal(first(makeDoc([milestone('M1', tasks)])).field, 'milestones.M1.tasks')
  assert.equal(first(makeDoc([milestone('M1', [], { title: 'x'.repeat(TITLE_MAX + 1) })])).field, 'milestones.M1.title')
  assert.equal(validateDoc(makeDoc([milestone('M1', [], { title: 'x'.repeat(TITLE_MAX) })])).errors.length, 0)
  assert.equal(first(makeDoc([milestone('M1', [], { title: 'a\nb' })])).field, 'milestones.M1.title')
  assert.equal(first(makeDoc([], { title: 'x'.repeat(TITLE_MAX + 1) })).field, 'title')
  assert.equal(first(makeDoc([milestone('M1', [], { description: 'x'.repeat(DESCRIPTION_MAX + 1) })])).field, 'milestones.M1.description')
  assert.equal(first(makeDoc([milestone('M1', [task('M1.1', { doneWhen: 'x'.repeat(DONE_WHEN_MAX + 1) })])])).field, 'milestones.M1.tasks.M1.1.doneWhen')
  const deps = Array.from({ length: DEPENDS_MAX + 1 }, (_, i) => `M1.${i + 2}`)
  const depTasks = [task('M1.1', { depends: deps }), ...deps.map((id) => task(id))]
  assert.equal(first(makeDoc([milestone('M1', depTasks)])).field, 'milestones.M1.tasks.M1.1.depends')
  assert.equal(first(makeDoc([milestone('M1', [], { dropped: { date: '2026-1-1', reason: 'r' } })])).field, 'milestones.M1.dropped')
})

test('validateDoc applies the free-text structure rules', () => {
  const field = (doc) => validateDoc(doc, { markdownCompat: true }).errors[0]?.field
  assert.equal(field(makeDoc([], { preamble: 'a\n#### any heading' })), 'preamble')
  assert.equal(field(makeDoc([], { preamble: '```\nok\n```\n\n    # indented code is fine' })), undefined)
  assert.equal(field(makeDoc([milestone('M1', [task('M1.1', { description: '### P1.2: legacy' })])])), 'milestones.M1.tasks.M1.1.description')
  assert.equal(field(makeDoc([milestone('M1', [], { description: '<!-- roadmap-dropped: 2026-01-01 | x -->' })])), 'milestones.M1.description')
  assert.equal(field(makeDoc([milestone('M1', [], { description: '~~~\n## inside\n~~~\n### Notes\n<!-- note -->' })])), undefined)
  assert.equal(field(makeDoc([milestone('M1', [], { description: '````\n```\n## still inside' })])), 'milestones.M1.description')
  assert.equal(field(makeDoc([milestone('M1', [], { description: '- **Depends**: M1.1' })])), 'milestones.M1.description')

  // Default markdownCompat (false) allows headings, comments, and structural bullets in free text.
  assert.deepEqual(validateDoc(makeDoc([], { preamble: 'a\n#### any heading' })).errors, [])
  assert.deepEqual(validateDoc(makeDoc([
    milestone('M1', [task('M1.1', { description: '### P1.2: legacy', doneWhen: 'ok\n- Done when: nested' })], { description: '- **Depends**: M1.1' }),
  ])).errors, [])
})

test('docToParsed projects the document onto the ParsedRoadmap shape', () => {
  const doc = makeDoc([milestone('M1', [task('M1.1', { feedbackId: 'fb1', depends: [] })], { dropped: { date: '2026-01-01', reason: 'r' } })])
  const parsed = docToParsed(doc)
  assert.deepEqual(parsed, {
    title: 'Demo',
    milestones: [{
      id: 'M1', title: 'Milestone M1', description: '', line: 0, dropped: { date: '2026-01-01', reason: 'r', line: 0 },
      tasks: [{ id: 'M1.1', title: 'Task M1.1', description: '', doneWhen: null, depends: [], line: 0 }],
    }],
    errors: [],
    feedbackMarkers: [{ feedbackId: 'fb1', milestoneId: 'M1', taskId: 'M1.1', line: 0 }],
  })
  assert.notEqual(parsed.milestones[0].tasks[0].depends, doc.milestones[0].tasks[0].depends)
})

test('schema: maximum accepted values parse and one over fails', { skip: zodSkip }, () => {
  const schema = roadmapDocSchema(z)
  const fullTask = (id) => task(id, { title: 'x'.repeat(TITLE_MAX), description: 'd'.repeat(DESCRIPTION_MAX), doneWhen: 'w'.repeat(DONE_WHEN_MAX), feedbackId: 'f'.repeat(200) })
  const max = {
    projectId: 'p', version: 1, title: 't'.repeat(TITLE_MAX), preamble: 'p'.repeat(DESCRIPTION_MAX),
    milestones: [milestone('M1', [
      { ...fullTask('M1.1'), depends: Array.from({ length: DEPENDS_MAX }, (_, i) => `M1.${i + 2}`) },
      ...Array.from({ length: TASKS_PER_MILESTONE_MAX - 1 }, (_, i) => task(`M1.${i + 2}`)),
    ], { dropped: { date: '2026-01-01', reason: 'r'.repeat(1000) } }),
    ...Array.from({ length: MILESTONES_MAX - 1 }, (_, i) => milestone(`M${i + 2}`))],
    importedFrom: { commit: null, path: 'ROADMAP.md', fileHash: 'h', at: 1 },
    updatedAt: 1,
  }
  assert.equal(schema.safeParse(max).success, true)
  // A reopen re-parses the stored JSON: the maximum document comes back intact.
  assert.deepEqual(schema.parse(JSON.parse(JSON.stringify(max))), max)
  const over = [
    (d) => { d.title = 't'.repeat(TITLE_MAX + 1) },
    (d) => { d.preamble = 'p'.repeat(DESCRIPTION_MAX + 1) },
    (d) => { d.milestones.push(milestone(`M${MILESTONES_MAX + 1}`)) },
    (d) => { d.milestones[0].tasks.push(task('M1.999')) },
    (d) => { d.milestones[0].tasks[0].depends.push('M1.99') },
    (d) => { d.milestones[0].tasks[0].doneWhen = 'w'.repeat(DONE_WHEN_MAX + 1) },
    (d) => { d.milestones[0].tasks[0].description = 'd'.repeat(DESCRIPTION_MAX + 1) },
    (d) => { d.milestones[0].tasks[0].feedbackId = 'f'.repeat(201) },
    (d) => { d.milestones[0].dropped.reason = 'r'.repeat(1001) },
    (d) => { d.milestones[0].id = 'M0' },
    (d) => { d.version = 0 },
  ]
  for (const mutate of over) {
    const copy = structuredClone(max)
    mutate(copy)
    assert.equal(schema.safeParse(copy).success, false, mutate.toString())
  }
})
