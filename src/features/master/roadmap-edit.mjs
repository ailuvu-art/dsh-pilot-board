/**
 * Pure ROADMAP.md edits for Master proposals (spec 2026-12-01-master-agent §4):
 * add a whole milestone, drop one with a marker line, restore it, and render
 * the exact diff the human confirms. Nothing here touches the disk.
 *
 * Edits work on LF text internally; the result keeps the input's line endings
 * (CRLF when the input has any "\r\n") and its leading BOM, so writing it back
 * changes only the intended lines.
 */
import { DROPPED_MARKER, parseRoadmap, taskIndex } from '../../core/parser.mjs'
import { fail } from './errors.mjs'

const invalid = message => fail('proposal-invalid', message)
const MARKER_LIKE = /<!--|-->/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const ATX_CLOSING = /\s#+\s*$/

/** One trimmed, nonblank, marker-free line. */
function line(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${field} must be nonblank text.`)
  const text = value.trim()
  if (/[\r\n]/.test(text)) throw invalid(`${field} must be a single line.`)
  if (MARKER_LIKE.test(text)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  return text
}

/** A heading title: one line that does not end in a Markdown closing "#" sequence (lost on parse). */
function titleLine(value, field) {
  const text = line(value, field)
  if (ATX_CLOSING.test(text)) throw invalid(`${field} must not end with a space followed by "#" characters.`)
  return text
}

/** Optional multi-line text: trimmed lines, blank lines kept as paragraph breaks, no markers, headings or fences. */
function block(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') return ''
  if (typeof value !== 'string') throw invalid(`${field} must be text.`)
  if (MARKER_LIKE.test(value)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd())
  if (lines.some(l => /^ {0,3}#{1,3}\s/.test(l) || /^\s*[-*+]\s+(\*\*|__)?\s*(done when|depends)/i.test(l))) throw invalid(`${field} must not contain headings or Done when / Depends bullets.`)
  if (lines.some(l => FENCE.test(l))) throw invalid(`${field} must not contain code fence lines (\`\`\` or ~~~).`)
  return lines.join('\n').trim()
}

const normalize = text => String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

/** How to write LF text back in the input's style: CRLF if it had any "\r\n", BOM if it had one. */
function styleOf(text) {
  const raw = String(text ?? '')
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const crlf = raw.includes('\r\n')
  return lf => `${bom}${crlf ? lf.replace(/\n/g, '\r\n') : lf}`
}

function validDate(date) {
  if (typeof date !== 'string' || !DATE.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

export function nextMilestoneId(parsed) {
  let max = 0
  for (const m of parsed.milestones) max = Math.max(max, Number(m.id.slice(1)))
  for (const id of taskIndex(parsed).keys()) max = Math.max(max, Number(id.slice(1).split('.')[0]))
  return `M${max + 1}`
}

const milestoneNumber = id => Number(/^M(\d+)(?:\.|$)/.exec(String(id))?.[1] ?? 0)

/**
 * The id a new milestone gets: after every id in ROADMAP.md and after every id
 * in `historyIds` (task ids still in the ledger, such as removed tasks), so a
 * new milestone never inherits another task's status or timeline.
 */
export function newMilestoneId(text, historyIds = []) {
  const next = milestoneNumber(nextMilestoneId(parseRoadmap(normalize(text))))
  return `M${Math.max(next, ...historyIds.map(id => milestoneNumber(id) + 1))}`
}

const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i])

/** Parse the result and require the new milestone to read back exactly as rendered, with no new errors. */
function roundTrip(before, after, milestoneId, title, rendered) {
  const milestone = parseRoadmap(after).milestones.find(m => m.id === milestoneId)
  if (milestone === undefined) throw invalid(`Round-trip check failed: ${milestoneId} is not found after the edit.`)
  if (milestone.title !== title) throw invalid(`Round-trip check failed: ${milestoneId} title reads back as "${milestone.title}".`)
  if (!same(milestone.tasks.map(t => t.id), rendered.map(t => t.id))) throw invalid(`Round-trip check failed: ${milestoneId} tasks read back as ${milestone.tasks.map(t => t.id).join(', ') || 'none'}.`)
  milestone.tasks.forEach((task, i) => {
    const want = rendered[i]
    if (task.title !== want.title) throw invalid(`Round-trip check failed: ${task.id} title reads back as "${task.title}".`)
    if (task.doneWhen !== want.doneWhen) throw invalid(`Round-trip check failed: ${task.id} Done when reads back as "${task.doneWhen}".`)
    if (!same(task.depends, want.depends)) throw invalid(`Round-trip check failed: ${task.id} depends read back as ${task.depends.join(', ') || 'none'}.`)
  })
  const errors = validateEdit(before, after)
  if (errors.length > 0) throw invalid(`The edit would make the roadmap invalid: ${errors.join('; ')}`)
}

export function addMilestone(text, draft) {
  const write = styleOf(text)
  const before = normalize(text)
  const parsed = parseRoadmap(before)
  const title = titleLine(draft?.title, 'Milestone title')
  const goal = block(draft?.goal, 'Goal')
  const tasks = Array.isArray(draft?.tasks) ? draft.tasks : []
  if (tasks.length === 0 || tasks.length > 30) throw invalid('A milestone needs 1 to 30 tasks.')
  const next = nextMilestoneId(parsed)
  const milestoneId = draft?.milestoneId === undefined ? next : String(draft.milestoneId)
  if (!/^M[1-9]\d*$/.test(milestoneId) || milestoneNumber(milestoneId) < milestoneNumber(next)) throw invalid(`Milestone id ${milestoneId} is not free; the next free id is ${next} or later.`)
  const taskIds = tasks.map((_, i) => `${milestoneId}.${i + 1}`)
  const known = taskIndex(parsed)
  const parts = [`## ${milestoneId}: ${title}`, '']
  if (goal !== '') parts.push(goal, '')
  const rendered = tasks.map((task, i) => {
    const resolved = (Array.isArray(task?.depends) ? task.depends : []).map((dep) => {
      const ref = String(dep).trim()
      if (/^\+\d+$/.test(ref)) {
        const n = Number(ref.slice(1))
        if (n < 1 || n > tasks.length || n === i + 1) throw invalid(`Task ${i + 1}: ${ref} is not another task of this milestone.`)
        return taskIds[n - 1]
      }
      if (!known.has(ref)) throw invalid(`Task ${i + 1}: unknown dependency ${ref}.`)
      return ref
    })
    const depends = [...new Set(resolved)]
    const taskTitle = titleLine(task?.title, `Task ${i + 1} title`)
    const doneWhen = line(task?.doneWhen, `Task ${i + 1} Done when`)
    parts.push(`### ${taskIds[i]}: ${taskTitle}`)
    const description = block(task?.description, `Task ${i + 1} description`)
    if (description !== '') parts.push(description)
    parts.push(`- Done when: ${doneWhen}`)
    parts.push(`- Depends: ${depends.length === 0 ? '—' : depends.join(', ')}`, '')
    return { id: taskIds[i], title: taskTitle, doneWhen, depends }
  })
  const head = before === '' || before.endsWith('\n\n') ? before : before.endsWith('\n') ? `${before}\n` : `${before}\n\n`
  const after = `${head}${parts.join('\n').replace(/\n+$/, '')}\n`
  roundTrip(before, after, milestoneId, title, rendered)
  return { text: write(after), milestoneId, taskIds }
}

function milestoneOf(parsed, milestoneId) {
  const milestone = parsed.milestones.find(m => m.id === milestoneId)
  if (milestone === undefined) throw invalid(`Unknown milestone ${String(milestoneId)}.`)
  return milestone
}

export function dropMilestone(text, milestoneId, { date, reason } = {}) {
  const write = styleOf(text)
  const before = normalize(text)
  const milestone = milestoneOf(parseRoadmap(before), milestoneId)
  if (milestone.dropped !== null) throw invalid(`${milestoneId} is already dropped.`)
  if (!validDate(date)) throw invalid('date must be a real calendar date in YYYY-MM-DD form.')
  const why = line(reason, 'Reason')
  const lines = before.split('\n')
  lines.splice(milestone.line, 0, `<!-- roadmap-dropped: ${date} | ${why} -->`)
  return { text: write(lines.join('\n')) }
}

export function restoreMilestone(text, milestoneId) {
  const write = styleOf(text)
  const before = normalize(text)
  const parsed = parseRoadmap(before)
  const milestone = milestoneOf(parsed, milestoneId)
  if (milestone.dropped === null) throw invalid(`${milestoneId} is not dropped.`)
  const lines = before.split('\n')
  // Every marker line in the milestone's own text: from its heading to its first task, or to the next milestone.
  const next = parsed.milestones[parsed.milestones.indexOf(milestone) + 1]
  const end = milestone.tasks[0]?.line ?? next?.line ?? lines.length + 1
  const kept = lines.filter((l, i) => !(i + 1 > milestone.line && i + 1 < end && DROPPED_MARKER.test(l)))
  const after = kept.join('\n')
  if (milestoneOf(parseRoadmap(after), milestoneId).dropped !== null) throw invalid(`${milestoneId} still reads as dropped after removing its markers.`)
  return { text: write(after), title: milestone.title }
}

/** Lines with their terminator, so "x" (no final newline) and "x\n" differ, as they do for git. */
const linesOf = text => normalize(text).match(/[^\n]*\n|[^\n]+$/g) ?? []

/** git's range form: "start,count", "start" when count is 1, and start = line before when count is 0. */
const range = (from, count) => (count === 1 ? `${from + 1}` : `${count === 0 ? from : from + 1},${count}`)

/**
 * One unified-diff hunk from the first to the last changed line with 3 lines of
 * context; '' when nothing changed. A line without a final newline is followed
 * by "\ No newline at end of file", as git writes it.
 */
export function lineDiff(before, after, file = 'ROADMAP.md') {
  const a = linesOf(before)
  const b = linesOf(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  if (start === a.length && start === b.length) return ''
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1 }
  const from = Math.max(0, start - 3)
  const toA = Math.min(a.length, endA + 3)
  const toB = Math.min(b.length, endB + 3)
  const out = [`--- a/${file}`, `+++ b/${file}`, `@@ -${range(from, toA - from)} +${range(from, toB - from)} @@`]
  const emit = (sign, value) => {
    out.push(`${sign}${value.replace(/\n$/, '')}`)
    if (!value.endsWith('\n')) out.push('\\ No newline at end of file')
  }
  for (let i = from; i < start; i += 1) emit(' ', a[i])
  for (let i = start; i < endA; i += 1) emit('-', a[i])
  for (let i = start; i < endB; i += 1) emit('+', b[i])
  for (let i = endA; i < toA; i += 1) emit(' ', a[i])
  return `${out.join('\n')}\n`
}

export function validateEdit(before, after) {
  const key = error => `${error.code}: ${error.message}`
  const seen = new Set(parseRoadmap(normalize(before)).errors.map(key))
  return parseRoadmap(normalize(after)).errors.map(key).filter(k => !seen.has(k))
}
