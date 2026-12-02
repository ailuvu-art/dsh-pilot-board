/**
 * Build roadmap proposals (spec 2026-12-01-master-agent §4): render the edit,
 * validate it, and record what Confirm must find unchanged — the base commit,
 * the file's hash and the hash of the exact text it will write.
 */
import { createHash } from 'node:crypto'
import { fail } from './errors.mjs'
import { addMilestone, dropMilestone, lineDiff, newMilestoneId, restoreMilestone, validateEdit } from './roadmap-edit.mjs'

export const sha = text => createHash('sha256').update(text, 'utf8').digest('hex')
export const ROADMAP_KINDS = Object.freeze(['milestone-add', 'milestone-drop', 'milestone-restore'])
/** The head of a ROADMAP.md that a milestone-add creates. */
export const NEW_FILE = '# Roadmap\n\n'
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])
const pad = n => String(n).padStart(2, '0')
/** The host's local calendar date (YYYY-MM-DD) of `date`: the host time zone decides the drop date. */
export const localDay = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const today = now => localDay(new Date(now()))

/**
 * Re-run the edit for `payload` on `text` and return the text to write, exactly
 * as the edit renders it. Deterministic, so Confirm can recompute it.
 * Edit errors are already `proposal-invalid`.
 */
export function editRoadmap(text, kind, payload) {
  // M13.1: a missing ROADMAP.md (empty text at the tip) is created with a title line.
  if (kind === 'milestone-add') return addMilestone(text === '' ? NEW_FILE : text, payload).text
  if (kind === 'milestone-drop') return dropMilestone(text, payload?.milestoneId, { date: payload?.date, reason: payload?.reason }).text
  if (kind === 'milestone-restore') return restoreMilestone(text, payload?.milestoneId).text
  throw fail('proposal-invalid', `Unknown roadmap proposal kind ${String(kind)}; use ${ROADMAP_KINDS.join(', ')}.`)
}

/**
 * The commit subject Confirm writes (spec §4): `roadmap: <add|drop|restore> M<n> — <title or reason>`.
 * add: the new milestone's id and title; drop: the reason; restore: the title in the base file.
 */
export function commitSubject(text, kind, payload) {
  if (kind === 'milestone-add') return `roadmap: add ${addMilestone(text, payload).milestoneId} — ${String(payload.title).trim()}`
  if (kind === 'milestone-drop') return `roadmap: drop ${payload.milestoneId} — ${String(payload.reason).trim()}`
  return `roadmap: restore ${payload.milestoneId} — ${restoreMilestone(text, payload.milestoneId).title}`
}

/** Why the file's line endings cannot be kept by an edit, or null: mixed CRLF and LF, or a lone CR. */
export function lineEndingProblem(text) {
  const lone = /\r(?!\n)/.test(text)
  const mixed = text.includes('\r\n') && /(^|[^\r])\n/.test(text)
  if (!lone && !mixed) return null
  return `ROADMAP.md has ${lone ? 'a lone carriage return' : 'mixed CRLF and LF line endings'}; normalize the file's line endings first.`
}

/** Task ids with ledger history: those still in ROADMAP.md and the removed ones that keep status and timeline. */
const historyIds = view => [...(view?.milestones ?? []).flatMap(m => [m.id, ...(m.tasks ?? []).map(t => t.id)]), ...(view?.removedTasks ?? []).map(t => t.id)]

function payloadOf(kind, input, now, text, view) {
  // The id is chosen here and stored, so Confirm re-renders exactly the same text.
  if (kind === 'milestone-add') return { milestoneId: newMilestoneId(text, historyIds(view)), title: input.title, goal: input.goal ?? '', tasks: input.tasks }
  if (kind === 'milestone-drop') return { milestoneId: input.milestoneId, reason: input.reason, date: today(now) }
  return { milestoneId: input.milestoneId }
}

/** Claimed tasks of the dropped milestone and tasks elsewhere that depend on it. */
export function dropWarnings(view, milestoneId) {
  const warnings = []
  const milestone = view?.milestones?.find(m => m.id === milestoneId)
  for (const task of milestone?.tasks ?? []) {
    if (CLAIMED.has(task.status)) warnings.push(`${task.id} is ${task.status}${task.claim ? ` (session ${task.claim.sessionId})` : ''}; its claim is not released.`)
  }
  const ids = new Set((milestone?.tasks ?? []).map(task => task.id))
  for (const other of view?.milestones ?? []) {
    if (other.id === milestoneId) continue
    for (const task of other.tasks) if ((task.depends ?? []).some(dep => ids.has(dep))) warnings.push(`${task.id} depends on a task of ${milestoneId}.`)
  }
  return warnings
}

/** The one-line summary a proposal card and the Master's result line show. */
export function proposalSummary(kind, payload) {
  return kind === 'milestone-add'
    ? `Add milestone "${String(payload.title).trim()}" with ${payload.tasks.length} task(s)`
    : kind === 'milestone-drop' ? `Drop ${payload.milestoneId}: ${String(payload.reason).trim()}` : `Restore ${payload.milestoneId}`
}

/**
 * @param {{ file: { commit: string, text: string }|null, view: object, kind: string, input: object, now: () => number, edit?: typeof editRoadmap }} args
 * @returns {{ kind, payload: object & { commitSubject: string }, summary, diff, baseCommit, fileHash, afterHash, warnings: string[] }}
 */
export function roadmapProposal({ file, view, kind, input, now, edit = editRoadmap }) {
  if (!ROADMAP_KINDS.includes(kind)) throw fail('proposal-invalid', `Unknown roadmap proposal kind ${String(kind)}; use ${ROADMAP_KINDS.join(', ')}.`)
  if (file === null || file === undefined) throw fail('proposal-invalid', 'The base branch has no commit yet, so ROADMAP.md cannot be created there; make a first commit or switch the project to the stored roadmap.')
  const endings = lineEndingProblem(file.text)
  if (endings !== null) throw fail('proposal-invalid', endings)
  const payload = payloadOf(kind, input ?? {}, now, file.text, view)
  const after = edit(file.text, kind, payload)
  const problems = validateEdit(file.text, after)
  if (problems.length > 0) throw fail('proposal-invalid', `The change would break ROADMAP.md: ${problems.join('; ')}`)
  const diff = lineDiff(file.text, after)
  if (diff === '') throw fail('proposal-invalid', 'The change changes nothing in ROADMAP.md.')
  const summary = proposalSummary(kind, payload)
  return {
    kind, payload: { ...payload, commitSubject: commitSubject(file.text, kind, payload) }, summary, diff, baseCommit: file.commit, fileHash: sha(file.text), afterHash: sha(after),
    warnings: kind === 'milestone-drop' ? dropWarnings(view, payload.milestoneId) : [],
  }
}
