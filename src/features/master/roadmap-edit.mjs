/**
 * Pure ROADMAP.md edits for Master proposals (spec 2026-12-01-master-agent §4):
 * add a whole milestone, drop one with a marker line, restore it, and render
 * the exact diff the human confirms. Nothing here touches the disk.
 */
import { parseRoadmap, taskIndex } from '../../core/parser.mjs'

const invalid = (message) => Object.assign(new Error(message), { code: 'proposal-invalid' })
const MARKER_LIKE = /<!--|-->/
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** One trimmed, nonblank, marker-free line. */
function line(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${field} must be nonblank text.`)
  const text = value.trim()
  if (/[\r\n]/.test(text)) throw invalid(`${field} must be a single line.`)
  if (MARKER_LIKE.test(text)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  return text
}

/** Optional multi-line text: trimmed lines, blank lines kept as paragraph breaks, no markers or headings. */
function block(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') return ''
  if (typeof value !== 'string') throw invalid(`${field} must be text.`)
  if (MARKER_LIKE.test(value)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd())
  if (lines.some(l => /^ {0,3}#{1,3}\s/.test(l) || /^\s*[-*+]\s+(\*\*|__)?\s*(done when|depends)/i.test(l))) throw invalid(`${field} must not contain headings or Done when / Depends bullets.`)
  return lines.join('\n').trim()
}

const normalize = text => String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

export function nextMilestoneId(parsed) {
  let max = 0
  for (const m of parsed.milestones) max = Math.max(max, Number(m.id.slice(1)))
  for (const id of taskIndex(parsed).keys()) max = Math.max(max, Number(id.slice(1).split('.')[0]))
  return `M${max + 1}`
}

export function addMilestone(text, draft) {
  const before = normalize(text)
  const parsed = parseRoadmap(before)
  const title = line(draft?.title, 'Milestone title')
  const goal = block(draft?.goal, 'Goal')
  const tasks = Array.isArray(draft?.tasks) ? draft.tasks : []
  if (tasks.length === 0 || tasks.length > 30) throw invalid('A milestone needs 1 to 30 tasks.')
  const milestoneId = nextMilestoneId(parsed)
  const taskIds = tasks.map((_, i) => `${milestoneId}.${i + 1}`)
  const known = taskIndex(parsed)
  const parts = [`## ${milestoneId}: ${title}`, '']
  if (goal !== '') parts.push(goal, '')
  tasks.forEach((task, i) => {
    const depends = (Array.isArray(task?.depends) ? task.depends : []).map((dep) => {
      const ref = String(dep).trim()
      if (/^\+\d+$/.test(ref)) {
        const n = Number(ref.slice(1))
        if (n < 1 || n > tasks.length || n === i + 1) throw invalid(`Task ${i + 1}: ${ref} is not another task of this milestone.`)
        return taskIds[n - 1]
      }
      if (!known.has(ref)) throw invalid(`Task ${i + 1}: unknown dependency ${ref}.`)
      return ref
    })
    parts.push(`### ${taskIds[i]}: ${line(task?.title, `Task ${i + 1} title`)}`)
    const description = block(task?.description, `Task ${i + 1} description`)
    if (description !== '') parts.push(description)
    parts.push(`- Done when: ${line(task?.doneWhen, `Task ${i + 1} Done when`)}`)
    parts.push(`- Depends: ${depends.length === 0 ? '—' : depends.join(', ')}`, '')
  })
  const head = before === '' || before.endsWith('\n\n') ? before : before.endsWith('\n') ? `${before}\n` : `${before}\n\n`
  return { text: `${head}${parts.join('\n').replace(/\n+$/, '')}\n`, milestoneId, taskIds }
}

function milestoneOf(parsed, milestoneId) {
  const milestone = parsed.milestones.find(m => m.id === milestoneId)
  if (milestone === undefined) throw invalid(`Unknown milestone ${String(milestoneId)}.`)
  return milestone
}

export function dropMilestone(text, milestoneId, { date, reason } = {}) {
  const before = normalize(text)
  const milestone = milestoneOf(parseRoadmap(before), milestoneId)
  if (milestone.dropped !== null) throw invalid(`${milestoneId} is already dropped.`)
  if (!DATE.test(String(date))) throw invalid('date must be YYYY-MM-DD.')
  const why = line(reason, 'Reason')
  const lines = before.split('\n')
  lines.splice(milestone.line, 0, `<!-- roadmap-dropped: ${date} | ${why} -->`)
  return { text: lines.join('\n') }
}

export function restoreMilestone(text, milestoneId) {
  const before = normalize(text)
  const milestone = milestoneOf(parseRoadmap(before), milestoneId)
  if (milestone.dropped === null) throw invalid(`${milestoneId} is not dropped.`)
  const lines = before.split('\n')
  lines.splice(milestone.dropped.line - 1, 1)
  return { text: lines.join('\n') }
}

export function lineDiff(before, after, file = 'ROADMAP.md') {
  const a = normalize(before).split('\n')
  const b = normalize(after).split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1 }
  const from = Math.max(0, start - 3)
  const toA = Math.min(a.length, endA + 3)
  const toB = Math.min(b.length, endB + 3)
  const out = [`--- a/${file}`, `+++ b/${file}`, `@@ -${from + 1},${toA - from} +${from + 1},${toB - from} @@`]
  for (let i = from; i < start; i += 1) out.push(` ${a[i]}`)
  for (let i = start; i < endA; i += 1) out.push(`-${a[i]}`)
  for (let i = start; i < endB; i += 1) out.push(`+${b[i]}`)
  for (let i = endA; i < toA; i += 1) out.push(` ${a[i]}`)
  return `${out.join('\n')}\n`
}

export function validateEdit(before, after) {
  const key = error => `${error.code}: ${error.message}`
  const seen = new Set(parseRoadmap(normalize(before)).errors.map(key))
  return parseRoadmap(normalize(after)).errors.map(key).filter(k => !seen.has(k))
}
