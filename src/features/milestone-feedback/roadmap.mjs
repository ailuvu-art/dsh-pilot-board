/**
 * Milestone feedback → follow-up roadmap task (M6.2). Pure helpers:
 * validate the human's title and criteria, allocate a task id, render the
 * Markdown the human publishes, and judge whether the base-branch roadmap
 * holds that task.
 *
 * The plugin never writes the repository. The feedback record keeps a durable
 * draft (`conversion`); the published task carries the marker
 * `<!-- roadmap-feedback:<feedbackId> -->` on its own line, which the parser
 * records (`feedbackMarkers`) and never shows as content. Reconciliation
 * accepts exactly one marker inside the reserved task id under the selected
 * milestone.
 *
 * @typedef {{ destinationMilestoneId: string, title: string, criteria: string, taskId: string,
 *             baseCommit: string|null, actor: string, createdAt: number }} Conversion
 * @typedef {{ taskId: string, baseCommit: string|null, markdown: string, destinationMilestoneId: string }} ConversionPreview
 * @typedef {'collision'|'duplicate-marker'|'misplaced-marker'|'duplicate-task'} ConflictKind
 * @typedef {{ kind: ConflictKind, message: string, marker?: string, likelySame?: boolean }} PublicationConflict
 * @typedef {{ state: 'published' } | { state: 'awaiting-publication' }
 *         | { state: 'conflict', conflict: PublicationConflict }} PublicationCheck
 * @typedef {import('../../core/parser.mjs').FeedbackMarker} FeedbackMarker
 */

import { fail } from './errors.mjs'
import { parseRoadmap } from '../../core/parser.mjs'

/** Text that could open, close or forge a marker; rejected in title and criteria. */
const MARKER_LIKE = /<!--|-->|roadmap-feedback:/i

/**
 * Validate and normalize the human's title and criteria.
 * Title: one nonblank line, trimmed. Criteria: nonblank; CRLF normalized,
 * each line trimmed, blank lines dropped (they would end the bullet).
 * @param {{ title?: unknown, criteria?: unknown }} input
 * @returns {{ title: string, criteria: string }}
 */
export function normalizeDraft({ title, criteria } = {}) {
  if (typeof title !== 'string' || title.trim() === '') throw fail('invalid-feedback', 'A follow-up task needs a nonblank title.')
  if (/[\r\n]/.test(title.trim())) throw fail('invalid-feedback', 'The task title must be a single line.')
  if (typeof criteria !== 'string' || criteria.trim() === '') throw fail('invalid-feedback', 'A follow-up task needs nonblank done criteria.')
  const lines = criteria.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(line => line !== '')
  const normalized = { title: title.trim(), criteria: lines.join('\n') }
  for (const [field, value] of Object.entries(normalized)) {
    if (MARKER_LIKE.test(value)) throw fail('invalid-feedback', `The ${field} must not contain "<!--", "-->" or "roadmap-feedback:".`)
  }
  return normalized
}

/**
 * The next numeric task id in `milestoneId` after every id in `taken`
 * (roadmap tasks, removed tasks with ledger history, other drafts).
 * @param {string} milestoneId @param {Iterable<string>} taken @returns {string}
 */
export function nextTaskId(milestoneId, taken) {
  const prefix = `${milestoneId}.`
  let max = 0
  for (const id of taken) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) continue
    const n = id.slice(prefix.length)
    if (/^\d+$/.test(n)) max = Math.max(max, Number(n))
  }
  return `${prefix}${max + 1}`
}

/** The exact marker line of a feedback item. @param {string} feedbackId */
export const markerLine = feedbackId => `<!-- roadmap-feedback:${feedbackId} -->`

/**
 * The task block the human publishes.
 * @param {{ taskId: string, title: string, criteria: string, feedbackId: string }} draft
 * @returns {string} Markdown ending in a newline
 */
export function renderTaskMarkdown({ taskId, title, criteria, feedbackId }) {
  const [first, ...rest] = criteria.split('\n')
  return [
    `### ${taskId}: ${title}`,
    `- Done when: ${first}`,
    ...rest.map(line => `  ${line}`),
    '- Depends: —',
    markerLine(feedbackId),
    '',
  ].join('\n')
}

/**
 * Prove the rendered block parses as exactly the prepared task under its
 * milestone: same id, title and criteria, no dependencies, an empty
 * description, and the marker inside it. Rejects input whose Markdown would
 * read differently (for example a criteria line that looks like a heading).
 * @param {string} markdown
 * @param {{ milestoneId: string, taskId: string, title: string, criteria: string, feedbackId: string }} draft
 */
export function verifyTaskMarkdown(markdown, { milestoneId, taskId, title, criteria, feedbackId }) {
  const parsed = parseRoadmap(`## ${milestoneId}: Destination\n\n${markdown}`)
  const tasks = parsed.milestones[0]?.tasks ?? []
  const task = tasks[0]
  const ok = parsed.errors.length === 0
    && parsed.milestones.length === 1
    && tasks.length === 1
    && task.id === taskId
    && task.title === title
    && task.doneWhen === criteria
    && task.depends.length === 0
    && task.description === ''
    && parsed.feedbackMarkers.length === 1
    && parsed.feedbackMarkers[0].feedbackId === feedbackId
    && parsed.feedbackMarkers[0].taskId === taskId
  if (!ok) throw fail('invalid-feedback', 'The title or criteria would not read back as this task in ROADMAP.md (for example a line that looks like a heading, a Depends bullet or a code fence); rephrase it.')
}

/**
 * Where the base-branch roadmap stands for one conversion.
 * @param {{ id: string, conversion: Conversion }} row
 * @param {{ milestones: { id: string, tasks: { id: string, title?: string }[] }[], errors?: { code: string, message: string, id?: string }[],
 *           feedbackMarkers?: FeedbackMarker[] }} view a `readView` result (roadmap readable)
 * @returns {PublicationCheck}
 */
export function checkPublication(row, view) {
  const { taskId, destinationMilestoneId } = row.conversion
  const markers = (view.feedbackMarkers ?? []).filter(marker => marker.feedbackId === row.id)
  if (markers.length > 1) {
    // A stored roadmap has no line numbers (line 0): name the tasks instead.
    const where = markers.every(m => m.line > 0) ? `lines ${markers.map(m => m.line).join(', ')}` : `tasks ${markers.map(m => m.taskId).join(', ')}`
    return conflict('duplicate-marker', `The marker for ${row.id} appears ${markers.length} times (${where}); keep it only in task ${taskId}.`)
  }
  if (markers.length === 1) {
    const [marker] = markers
    if (marker.duplicateTaskId !== undefined) {
      const dup = marker.duplicateTaskId
      return conflict('misplaced-marker', `The marker for ${row.id} (line ${marker.line}) sits under a duplicate heading of ${dup}, which the roadmap ignores because an earlier ${dup} keeps that id. `
        + `If the earlier ${dup} is this follow-up, move the marker into it and remove the duplicate; otherwise remove the duplicate block, reconcile to get a collision, and regenerate for a unique id.`)
    }
    if (marker.taskId !== taskId || marker.milestoneId !== destinationMilestoneId) {
      const at = marker.line > 0 ? ` (line ${marker.line})` : ''
      const where = marker.taskId === null ? `outside a task${at}` : `in task ${marker.taskId}${at}`
      return conflict('misplaced-marker', `The marker for ${row.id} is ${where}; it belongs in task ${taskId} under milestone ${destinationMilestoneId}.`)
    }
    if ((view.errors ?? []).some(error => error.code === 'duplicate-id' && error.id === taskId)) {
      return conflict('duplicate-task', `Task id ${taskId} appears more than once in the roadmap; keep a single ${taskId}.`)
    }
    return { state: 'published' }
  }
  const existing = view.milestones.flatMap(milestone => milestone.tasks).find(task => task.id === taskId)
  if (existing !== undefined) {
    const marker = markerLine(row.id)
    const likelySame = existing.title === row.conversion.title
    return {
      state: 'conflict',
      conflict: {
        kind: 'collision',
        message: `Task ${taskId} ("${existing.title ?? taskId}") is on the base branch without this feedback's marker${likelySame ? ' and has the same title, so it is likely this follow-up' : ''}. `
          + `If it is this follow-up, add the line ${marker} inside task ${taskId} and reconcile; otherwise regenerate the draft for a new task id.`,
        marker,
        likelySame,
      },
    }
  }
  return { state: 'awaiting-publication' }
}

/** @param {ConflictKind} kind @param {string} message @returns {PublicationCheck} */
function conflict(kind, message) {
  return { state: 'conflict', conflict: { kind, message } }
}
