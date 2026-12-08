/**
 * Pure model of a stored roadmap document (docs/features/roadmap-store.md §2.2, §3.3).
 *
 * No I/O. Every function returns fresh objects and never mutates its inputs:
 * a returned document may be stored in a storage domain, whose records must
 * never be changed in place.
 */
import { RoadmapError } from './errors.mjs'
import { forgedDoneWhenLine, forgedLine, normalizeDoneWhen, normalizeFreeText } from './roadmap-text.mjs'

export { forgedLine, normalizeDoneWhen, normalizeFreeText }

export const DOC_BYTES_MAX = 1024 * 1024
export const MILESTONES_MAX = 100
export const TASKS_PER_MILESTONE_MAX = 100
export const TITLE_MAX = 300
export const DESCRIPTION_MAX = 16 * 1024
export const DONE_WHEN_MAX = 8 * 1024
export const DEPENDS_MAX = 50
export const ID_RE = /^M[1-9]\d*(\.[1-9]\d*)?$/
export const TASK_ID_RE = /^M[1-9]\d*\.[1-9]\d*$/
const MILESTONE_ID_RE = /^M[1-9]\d*$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const FEEDBACK_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const REASON_MAX = 1000
const FEEDBACK_ID_MAX = 200
const ACTIVE_STATES = new Set(['in_progress', 'blocked', 'review'])

// ---------------------------------------------------------------- schemas

export function roadmapDroppedSchema(z) {
  return z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().min(1).max(1000) })
}

export function roadmapTaskSchema(z) {
  return z.object({
    id: z.string().regex(TASK_ID_RE),
    title: z.string().min(1).max(TITLE_MAX),
    description: z.string().max(DESCRIPTION_MAX),
    doneWhen: z.string().min(1).max(DONE_WHEN_MAX).nullable(),
    depends: z.array(z.string().regex(TASK_ID_RE)).max(DEPENDS_MAX),
    feedbackId: z.string().min(1).max(200).nullable(),
  })
}

export function roadmapMilestoneSchema(z) {
  return z.object({
    id: z.string().regex(/^M[1-9]\d*$/),
    title: z.string().min(1).max(TITLE_MAX),
    description: z.string().max(DESCRIPTION_MAX),
    dropped: roadmapDroppedSchema(z).nullable(),
    tasks: z.array(roadmapTaskSchema(z)).max(TASKS_PER_MILESTONE_MAX),
  })
}

export function roadmapDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),
    title: z.string().min(1).max(TITLE_MAX).nullable(),
    preamble: z.string().max(DESCRIPTION_MAX),
    milestones: z.array(roadmapMilestoneSchema(z)).max(MILESTONES_MAX),
    importedFrom: z.object({
      commit: z.string().nullable(), path: z.string(), fileHash: z.string(), at: z.number().int(),
    }).nullable(),
    updatedAt: z.number().int(),
  })
}

// ---------------------------------------------------------------- normalization

/** @param {{ projectId: string, title?: string|null, now: number }} input */
export function emptyRoadmapDoc({ projectId, title, now }) {
  return { projectId, version: 1, title: title ?? null, preamble: '', milestones: [], importedFrom: null, updatedAt: now }
}

const normalizeTitle = (value) => (typeof value === 'string' ? value.trim() : '')

function normalizeDepends(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const raw of value) {
    const id = typeof raw === 'string' ? raw.trim() : raw
    if (!out.includes(id)) out.push(id)
  }
  return out
}

function normalizeDropped(value) {
  if (value === null || value === undefined || typeof value !== 'object') return null
  const text = (v) => (typeof v === 'string' ? v.trim() : v)
  return { date: text(value.date), reason: text(value.reason) }
}

function normalizeTask(task) {
  const feedbackId = typeof task?.feedbackId === 'string' ? task.feedbackId.trim() : null
  return {
    id: task?.id,
    title: normalizeTitle(task?.title),
    description: normalizeFreeText(task?.description),
    doneWhen: normalizeDoneWhen(task?.doneWhen),
    depends: normalizeDepends(task?.depends),
    feedbackId: feedbackId || null,
  }
}

function normalizeMilestone(milestone) {
  return {
    id: milestone?.id,
    title: normalizeTitle(milestone?.title),
    description: normalizeFreeText(milestone?.description),
    dropped: normalizeDropped(milestone?.dropped),
    tasks: Array.isArray(milestone?.tasks) ? milestone.tasks.map(normalizeTask) : [],
  }
}

/** A fresh, canonical copy of `doc` (see §1.3 `normalizeDoc`). */
export function normalizeDoc(doc) {
  const title = typeof doc?.title === 'string' ? doc.title.trim() : null
  const from = doc?.importedFrom
  return {
    projectId: doc?.projectId,
    version: doc?.version,
    title: title || null,
    preamble: normalizeFreeText(doc?.preamble),
    milestones: Array.isArray(doc?.milestones) ? doc.milestones.map(normalizeMilestone) : [],
    importedFrom: from && typeof from === 'object'
      ? { commit: from.commit ?? null, path: from.path, fileHash: from.fileHash, at: from.at }
      : null,
    updatedAt: doc?.updatedAt,
  }
}

// ---------------------------------------------------------------- validation

const fieldOf = (milestoneId, taskId, key) =>
  taskId ? `milestones.${milestoneId}.tasks.${taskId}.${key}` : `milestones.${milestoneId}.${key}`

function checkTitle(errors, value, field, nullable = false, markdownCompat = false) {
  const bad = (message) => errors.push({ code: 'invalid-roadmap-edit', message, field })
  if (value === null && nullable) return
  if (typeof value !== 'string' || value.trim() === '') return bad(`${field} must be a non-empty string.`)
  if (value.length > TITLE_MAX) return bad(`${field} is longer than ${TITLE_MAX} characters.`)
  if (/[\r\n]/.test(value)) return bad(`${field} must be a single line.`)
  if (value !== value.trim()) return bad(`${field} must not start or end with whitespace.`)
  if (!markdownCompat) return
  if (/\s#+$/.test(value)) return bad(`${field} must not end with a closing "#" sequence.`)
  const forged = forgedLine(value, 'title')
  if (forged) bad(`${field} must not be ${forged.reason}.`)
}

function checkText(errors, value, field, kind, markdownCompat = false) {
  const bad = (message, line) => errors.push({ code: 'invalid-roadmap-edit', message, field, ...(line ? { line } : {}) })
  if (typeof value !== 'string') return bad(`${field} must be a string.`)
  if (value.length > DESCRIPTION_MAX) return bad(`${field} is longer than ${DESCRIPTION_MAX} characters.`)
  if (value !== normalizeFreeText(value)) return bad(`${field} is not normalized (trailing whitespace, edge blank lines, or CR).`)
  if (!markdownCompat) return
  const forged = forgedLine(value, kind)
  if (forged) bad(`${field} line ${forged.line} is ${forged.reason}, which the Markdown format would read as structure.`, forged.line)
}

function checkDoneWhen(errors, value, field, markdownCompat = false) {
  const bad = (message) => errors.push({ code: 'invalid-roadmap-edit', message, field })
  if (value === null) return
  if (typeof value !== 'string' || value === '') return bad(`${field} must be a non-empty string or null.`)
  if (value.length > DONE_WHEN_MAX) return bad(`${field} is longer than ${DONE_WHEN_MAX} characters.`)
  if (value !== normalizeDoneWhen(value)) return bad(`${field} is not normalized (each line trimmed, no blank lines).`)
  if (!markdownCompat) return
  const lines = value.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const reason = forgedDoneWhenLine(lines[i])
    if (reason) return bad(`${field} line ${i + 1} is ${reason}.`)
  }
}

function checkDropped(errors, dropped, field) {
  if (dropped === null) return
  const bad = (message) => errors.push({ code: 'invalid-roadmap-edit', message, field })
  if (typeof dropped !== 'object') return bad(`${field} must be an object or null.`)
  if (typeof dropped.date !== 'string' || !DATE_RE.test(dropped.date)) bad(`${field}.date must be YYYY-MM-DD.`)
  const reason = dropped.reason
  if (typeof reason !== 'string' || reason.trim() === '') return bad(`${field}.reason must be a non-empty string.`)
  if (reason.length > REASON_MAX) return bad(`${field}.reason is longer than ${REASON_MAX} characters.`)
  if (/[\r\n]/.test(reason) || reason !== reason.trim()) bad(`${field}.reason must be a single trimmed line.`)
}

/** Report each distinct dependency cycle once (the parser's rules, over the doc). */
function findCycles(byId) {
  const color = new Map()
  const cycles = []
  const reported = new Set()
  const visit = (root) => {
    const path = [root]
    const frames = [{ id: root, index: 0 }]
    color.set(root, 1)
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]
      const deps = byId.get(frame.id).depends
      if (frame.index >= deps.length) {
        color.set(frame.id, 2)
        frames.pop()
        path.pop()
        continue
      }
      const dep = deps[frame.index]
      frame.index += 1
      if (!byId.has(dep)) continue
      const state = color.get(dep)
      if (state === 1) {
        const members = path.slice(path.indexOf(dep))
        const key = [...members].sort().join('>')
        if (!reported.has(key)) {
          reported.add(key)
          cycles.push({ from: frame.id, ids: [...members, dep] })
        }
      } else if (state === undefined) {
        color.set(dep, 1)
        path.push(dep)
        frames.push({ id: dep, index: 0 })
      }
    }
  }
  for (const id of byId.keys()) if (!color.has(id)) visit(id)
  return cycles
}

/**
 * Structural invariants of §2.2/§3.3 over a (normalized) document.
 * `taskStates` is accepted for signature parity; the delete guards live in the edit helpers.
 * @returns {{ errors: { code: string, message: string, field?: string, line?: number }[], warnings: string[] }}
 */
export function validateDoc(doc, { taskStates = new Map(), markdownCompat = false } = {}) {
  void taskStates
  const errors = []
  const warnings = []
  const bad = (code, message, field) => errors.push({ code, message, ...(field ? { field } : {}) })
  checkTitle(errors, doc?.title ?? null, 'title', true, markdownCompat)
  checkText(errors, doc?.preamble ?? '', 'preamble', 'preamble', markdownCompat)
  const milestones = Array.isArray(doc?.milestones) ? doc.milestones : []
  if (!Array.isArray(doc?.milestones)) bad('invalid-roadmap-edit', 'milestones must be an array.', 'milestones')
  if (milestones.length > MILESTONES_MAX) bad('invalid-roadmap-edit', `A roadmap holds at most ${MILESTONES_MAX} milestones.`, 'milestones')

  const seen = new Set()
  const byId = new Map()
  const feedbackOwners = new Map()
  for (const milestone of milestones) {
    const mid = milestone?.id
    const mField = (key) => fieldOf(mid, null, key)
    if (typeof mid !== 'string' || !MILESTONE_ID_RE.test(mid)) {
      bad('invalid-roadmap-edit', `Milestone id ${JSON.stringify(mid)} must look like M<n>.`, `milestones.${mid}.id`)
    } else if (seen.has(mid)) {
      bad('duplicate-roadmap-id', `Duplicate roadmap id ${mid}.`, mField('id'))
    }
    seen.add(mid)
    checkTitle(errors, milestone?.title, mField('title'), false, markdownCompat)
    checkText(errors, milestone?.description, mField('description'), 'description', markdownCompat)
    checkDropped(errors, milestone?.dropped ?? null, mField('dropped'))
    const tasks = Array.isArray(milestone?.tasks) ? milestone.tasks : []
    if (tasks.length > TASKS_PER_MILESTONE_MAX) {
      bad('invalid-roadmap-edit', `Milestone ${mid} holds more than ${TASKS_PER_MILESTONE_MAX} tasks.`, mField('tasks'))
    }
    for (const task of tasks) {
      const tid = task?.id
      const tField = (key) => fieldOf(mid, tid, key)
      if (typeof tid !== 'string' || !TASK_ID_RE.test(tid)) {
        bad('invalid-roadmap-edit', `Task id ${JSON.stringify(tid)} must look like M<n>.<k>.`, tField('id'))
      } else if (!tid.startsWith(`${mid}.`)) {
        bad('invalid-roadmap-edit', `Task ${tid} does not belong to milestone ${mid}.`, tField('id'))
      } else if (seen.has(tid)) {
        bad('duplicate-roadmap-id', `Duplicate roadmap id ${tid}.`, tField('id'))
      }
      seen.add(tid)
      if (!byId.has(tid)) byId.set(tid, { id: tid, mid, depends: Array.isArray(task?.depends) ? task.depends : [] })
      checkTitle(errors, task?.title, tField('title'), false, markdownCompat)
      checkText(errors, task?.description, tField('description'), 'description', markdownCompat)
      checkDoneWhen(errors, task?.doneWhen ?? null, tField('doneWhen'), markdownCompat)
      const depends = task?.depends
      if (!Array.isArray(depends) || depends.some((dep) => typeof dep !== 'string')) {
        bad('invalid-roadmap-edit', `${tField('depends')} must be an array of task ids.`, tField('depends'))
      } else {
        if (depends.length > DEPENDS_MAX) bad('invalid-roadmap-edit', `Task ${tid} has more than ${DEPENDS_MAX} dependencies.`, tField('depends'))
        if (new Set(depends).size !== depends.length) bad('invalid-roadmap-edit', `Task ${tid} lists a dependency twice.`, tField('depends'))
        if (depends.includes(tid)) bad('invalid-roadmap-edit', `Task ${tid} cannot depend on itself.`, tField('depends'))
      }
      const feedbackId = task?.feedbackId ?? null
      if (feedbackId !== null) {
        if (typeof feedbackId !== 'string' || feedbackId.length > FEEDBACK_ID_MAX || !FEEDBACK_ID_RE.test(feedbackId)) {
          bad('invalid-roadmap-edit', `Task ${tid} has an invalid feedbackId.`, tField('feedbackId'))
        } else if (feedbackOwners.has(feedbackId)) {
          bad('roadmap-invalid', `Tasks ${feedbackOwners.get(feedbackId)} and ${tid} carry the same feedbackId ${feedbackId}.`, tField('feedbackId'))
        } else {
          feedbackOwners.set(feedbackId, tid)
        }
      }
    }
  }

  for (const task of byId.values()) {
    for (const dep of task.depends) {
      if (dep !== task.id && !byId.has(dep)) {
        bad('unknown-dependency', `Task ${task.id} depends on unknown task ${dep}.`, fieldOf(task.mid, task.id, 'depends'))
      }
    }
  }
  const acyclic = new Map([...byId].map(([id, t]) => [id, { ...t, depends: t.depends.filter((d) => d !== id) }]))
  for (const cycle of findCycles(acyclic)) {
    const from = byId.get(cycle.from)
    bad('dependency-cycle', `Dependency cycle: ${cycle.ids.join(' → ')}`, fieldOf(from.mid, from.id, 'depends'))
  }
  return { errors, warnings }
}

// ---------------------------------------------------------------- projections and ids

/** The `ParsedRoadmap` shape the board view derives from (db mode). */
export function docToParsed(doc) {
  const feedbackMarkers = []
  const milestones = (doc?.milestones ?? []).map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    line: 0,
    dropped: m.dropped ? { date: m.dropped.date, reason: m.dropped.reason, line: 0 } : null,
    tasks: m.tasks.map((t) => {
      if (t.feedbackId) feedbackMarkers.push({ feedbackId: t.feedbackId, milestoneId: m.id, taskId: t.id, line: 0 })
      return { id: t.id, title: t.title, description: t.description, doneWhen: t.doneWhen, depends: [...t.depends], line: 0 }
    }),
  }))
  return { title: doc?.title ?? null, milestones, errors: [], feedbackMarkers }
}

/** Every milestone and task id in the document. */
export function docIds(doc) {
  const ids = new Set()
  for (const m of doc?.milestones ?? []) {
    ids.add(m.id)
    for (const t of m.tasks ?? []) ids.add(t.id)
  }
  return ids
}

const ID_PARTS = /^M(\d+)(?:\.(\d+))?$/

/** `M<n>` with n past every milestone number used by the doc and `reserved`. */
export function nextMilestoneId(doc, reserved = new Set()) {
  let max = 0
  for (const id of [...docIds(doc), ...reserved]) {
    const match = ID_PARTS.exec(String(id))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `M${max + 1}`
}

/** `<milestoneId>.<k>` with k past every task of that milestone in the doc and `reserved`. */
export function nextTaskId(doc, milestoneId, reserved = new Set()) {
  let max = 0
  for (const id of [...docIds(doc), ...reserved]) {
    const match = ID_PARTS.exec(String(id))
    if (match && match[2] !== undefined && `M${match[1]}` === milestoneId) max = Math.max(max, Number(match[2]))
  }
  return `${milestoneId}.${max + 1}`
}

// ---------------------------------------------------------------- edit helpers

const invalid = (message, details) => new RoadmapError('invalid-roadmap-edit', message, 400, details)
const unknownMilestone = (id) => new RoadmapError('unknown-milestone', `Unknown milestone ${id}.`, 404)
const unknownTask = (id) => new RoadmapError('unknown-task', `Unknown task ${id}.`, 404)

function assertTitle(value) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid('title must be a non-empty string.')
}
function assertOptionalString(value, name) {
  if (value !== undefined && typeof value !== 'string') throw invalid(`${name} must be a string.`)
}
function assertDoneWhen(value) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw invalid('doneWhen must be a string or null.')
}
function assertDepends(value) {
  if (value !== undefined && (!Array.isArray(value) || value.some((d) => typeof d !== 'string'))) {
    throw invalid('depends must be an array of task ids.')
  }
}

function findMilestoneIndex(doc, milestoneId) {
  const index = doc.milestones.findIndex((m) => m.id === milestoneId)
  if (index === -1) throw unknownMilestone(milestoneId)
  return index
}

function locateTask(doc, taskId) {
  for (let m = 0; m < doc.milestones.length; m += 1) {
    const t = doc.milestones[m].tasks.findIndex((task) => task.id === taskId)
    if (t !== -1) return { m, t }
  }
  throw unknownTask(taskId)
}

function insertAt(list, item, afterKey, afterId, unknown) {
  if (afterId === undefined) return [...list, item]
  if (afterId === null) return [item, ...list]
  const index = list.findIndex((entry) => entry[afterKey] === afterId)
  if (index === -1) throw unknown(afterId)
  return [...list.slice(0, index + 1), item, ...list.slice(index + 1)]
}

function assertPermutation(current, next, what) {
  const ok = Array.isArray(next) && next.length === current.length && new Set(next).size === next.length
    && next.every((id) => current.includes(id))
  if (!ok) throw invalid(`${what} must list exactly the current ids once each: ${current.join(', ') || '(none)'}.`)
}

function assertActiveFree(taskIds, taskStates) {
  const active = taskIds.filter((id) => ACTIVE_STATES.has(taskStates.get(id)))
  if (active.length > 0) {
    throw new RoadmapError('task-active', `Task ${active[0]} is ${taskStates.get(active[0])}; finish or release it first.`, 409, { taskIds: active })
  }
}

function assertNoDependents(doc, removedIds) {
  const removed = new Set(removedIds)
  const dependents = []
  for (const m of doc.milestones) {
    for (const t of m.tasks) {
      if (!removed.has(t.id) && t.depends.some((d) => removed.has(d))) dependents.push(t.id)
    }
  }
  if (dependents.length > 0) {
    throw new RoadmapError('task-has-dependents', `Other tasks depend on it: ${dependents.join(', ')}.`, 409, { dependents })
  }
}

/** @returns {{ doc: object, milestone: object }} */
export function addMilestoneDoc(doc, input = {}, { reserved = new Set() } = {}) {
  const base = normalizeDoc(doc)
  assertTitle(input.title)
  assertOptionalString(input.description, 'description')
  let id = input.id
  if (id === undefined || id === null) {
    id = nextMilestoneId(base, reserved)
  } else {
    if (typeof id !== 'string' || !MILESTONE_ID_RE.test(id)) throw invalid(`Milestone id ${JSON.stringify(id)} must look like M<n>.`)
    if (docIds(base).has(id) || reserved.has(id)) throw new RoadmapError('duplicate-roadmap-id', `Roadmap id ${id} is already used.`, 409)
  }
  const milestone = normalizeMilestone({ id, title: input.title, description: input.description ?? '', dropped: null, tasks: [] })
  const milestones = insertAt(base.milestones, milestone, 'id', input.afterMilestoneId, unknownMilestone)
  return { doc: { ...base, milestones }, milestone: normalizeMilestone(milestone) }
}

/** @returns {{ doc: object, milestone: object }} */
export function updateMilestoneDoc(doc, milestoneId, patch = {}, { today } = {}) {
  const base = normalizeDoc(doc)
  const index = findMilestoneIndex(base, milestoneId)
  const next = { ...base.milestones[index] }
  if (patch.title !== undefined) { assertTitle(patch.title); next.title = patch.title }
  if (patch.description !== undefined) { assertOptionalString(patch.description, 'description'); next.description = patch.description }
  if (patch.dropped === null) next.dropped = null
  else if (patch.dropped !== undefined) {
    const { date = today, reason } = patch.dropped ?? {}
    if (typeof reason !== 'string' || reason.trim() === '' || /[\r\n]/.test(reason.trim()) || reason.trim().length > REASON_MAX) {
      throw invalid(`A drop reason is required: one line of at most ${REASON_MAX} characters.`)
    }
    if (typeof date !== 'string' || !DATE_RE.test(date)) throw invalid('A drop date must be YYYY-MM-DD.')
    next.dropped = { date, reason }
  }
  const milestone = normalizeMilestone(next)
  const milestones = base.milestones.map((m, i) => (i === index ? milestone : m))
  return { doc: { ...base, milestones }, milestone: normalizeMilestone(milestone) }
}

export function dropMilestoneDoc(doc, milestoneId, { date, reason } = {}) {
  return updateMilestoneDoc(doc, milestoneId, { dropped: { date, reason } }, { today: date })
}

export function restoreMilestoneDoc(doc, milestoneId) {
  return updateMilestoneDoc(doc, milestoneId, { dropped: null })
}

/** @returns {{ doc: object, removed: object }} */
export function removeMilestoneDoc(doc, milestoneId, { taskStates = new Map() } = {}) {
  const base = normalizeDoc(doc)
  const index = findMilestoneIndex(base, milestoneId)
  const removed = base.milestones[index]
  const taskIds = removed.tasks.map((t) => t.id)
  assertActiveFree(taskIds, taskStates)
  assertNoDependents(base, taskIds)
  return { doc: { ...base, milestones: base.milestones.filter((_, i) => i !== index) }, removed }
}

export function reorderMilestones(doc, milestoneIds) {
  const base = normalizeDoc(doc)
  assertPermutation(base.milestones.map((m) => m.id), milestoneIds, 'milestoneIds')
  const byId = new Map(base.milestones.map((m) => [m.id, m]))
  return { doc: { ...base, milestones: milestoneIds.map((id) => byId.get(id)) } }
}

/** @returns {{ doc: object, task: object }} */
export function addTaskDoc(doc, milestoneId, input = {}, { reserved = new Set() } = {}) {
  const base = normalizeDoc(doc)
  const index = findMilestoneIndex(base, milestoneId)
  assertTitle(input.title)
  assertOptionalString(input.description, 'description')
  assertDoneWhen(input.doneWhen)
  assertDepends(input.depends)
  let id = input.id
  if (id === undefined || id === null) {
    id = nextTaskId(base, milestoneId, reserved)
  } else {
    if (typeof id !== 'string' || !TASK_ID_RE.test(id) || !id.startsWith(`${milestoneId}.`)) {
      throw invalid(`Task id ${JSON.stringify(id)} must look like ${milestoneId}.<k>.`)
    }
    if (docIds(base).has(id) || reserved.has(id)) throw new RoadmapError('duplicate-roadmap-id', `Roadmap id ${id} is already used.`, 409)
  }
  const task = normalizeTask({
    id, title: input.title, description: input.description ?? '', doneWhen: input.doneWhen ?? null,
    depends: input.depends ?? [], feedbackId: input.feedbackId ?? null,
  })
  const milestone = base.milestones[index]
  const tasks = insertAt(milestone.tasks, task, 'id', input.afterTaskId, unknownTask)
  const milestones = base.milestones.map((m, i) => (i === index ? { ...m, tasks } : m))
  return { doc: { ...base, milestones }, task: normalizeTask(task) }
}

/** @returns {{ doc: object, task: object }} */
export function updateTaskDoc(doc, taskId, patch = {}) {
  const base = normalizeDoc(doc)
  const { m, t } = locateTask(base, taskId)
  const next = { ...base.milestones[m].tasks[t] }
  if (patch.title !== undefined) { assertTitle(patch.title); next.title = patch.title }
  if (patch.description !== undefined) { assertOptionalString(patch.description, 'description'); next.description = patch.description }
  if (patch.doneWhen !== undefined) { assertDoneWhen(patch.doneWhen); next.doneWhen = patch.doneWhen }
  if (patch.depends !== undefined) { assertDepends(patch.depends); next.depends = patch.depends }
  const task = normalizeTask(next)
  const milestones = base.milestones.map((milestone, i) => (i === m
    ? { ...milestone, tasks: milestone.tasks.map((x, j) => (j === t ? task : x)) }
    : milestone))
  return { doc: { ...base, milestones }, task: normalizeTask(task) }
}

/** @returns {{ doc: object, removed: object }} */
export function removeTaskDoc(doc, taskId, { taskStates = new Map() } = {}) {
  const base = normalizeDoc(doc)
  const { m, t } = locateTask(base, taskId)
  assertActiveFree([taskId], taskStates)
  assertNoDependents(base, [taskId])
  const removed = base.milestones[m].tasks[t]
  const milestones = base.milestones.map((milestone, i) => (i === m
    ? { ...milestone, tasks: milestone.tasks.filter((_, j) => j !== t) }
    : milestone))
  return { doc: { ...base, milestones }, removed }
}

export function reorderTasks(doc, milestoneId, taskIds) {
  const base = normalizeDoc(doc)
  const index = findMilestoneIndex(base, milestoneId)
  const milestone = base.milestones[index]
  assertPermutation(milestone.tasks.map((t) => t.id), taskIds, 'taskIds')
  const byId = new Map(milestone.tasks.map((t) => [t.id, t]))
  const milestones = base.milestones.map((m, i) => (i === index ? { ...m, tasks: taskIds.map((id) => byId.get(id)) } : m))
  return { doc: { ...base, milestones } }
}
