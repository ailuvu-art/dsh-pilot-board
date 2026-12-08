/**
 * Master roadmap proposals on a stored roadmap (M12.3; docs/features/roadmap-store.md §7.2).
 *
 * In db mode a proposal pins the document version and the hash of its
 * rendered Markdown, stores a payload with every `+N` dependency already
 * resolved, and Confirm writes `version + 1` through the Kernel's document
 * port — no git, so a dirty main tree never blocks it. Recovery after a crash
 * between the document write and the proposal close: a document at
 * `baseVersion + 1` that renders to `afterHash` is this proposal's own write.
 */
import { createHash } from 'node:crypto'
import { RoadmapError } from '../../core/errors.mjs'
import { fold } from '../../core/ledger.mjs'
import { DOC_BYTES_MAX, addMilestoneDoc, addTaskDoc, docIds, emptyRoadmapDoc, nextMilestoneId, updateMilestoneDoc, validateDoc } from '../../core/roadmap-doc.mjs'
import { renderRoadmapMarkdown } from '../../core/roadmap-markdown.mjs'
import { fail } from './errors.mjs'
import { lineDiff } from './roadmap-edit.mjs'

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex')
const DIFF_FILE = 'ROADMAP.md (db)'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const invalid = message => fail('proposal-invalid', message)
const nonBlank = value => typeof value === 'string' && value.trim() !== ''

/** The rendered Markdown hash of a document (version and timestamps are not rendered). */
export const docHash = doc => sha(renderRoadmapMarkdown(doc))

/**
 * The uninitialized roadmap of a project with no stored document (M13.1;
 * docs/features/onboarding.md): version 0, titled like the roadmap editor's
 * first document, so the first Confirm writes version 1. `updatedAt` is not
 * rendered (the hash ignores it) and Confirm overwrites it, so 0 is fine.
 */
export const blankDoc = record => ({ ...emptyRoadmapDoc({ projectId: record.projectId, title: record.repoName, now: 0 }), version: 0 })

/** A pure-model edit error becomes `proposal-invalid`; anything else is rethrown. */
function asInvalid(fn) {
  try {
    return fn()
  } catch (error) {
    if (error instanceof RoadmapError && error.code !== 'proposal-invalid' && error.status < 500) throw invalid(error.message)
    throw error
  }
}

function milestoneOf(doc, milestoneId) {
  const milestone = doc.milestones.find(entry => entry.id === milestoneId)
  if (milestone === undefined) throw invalid(`Unknown milestone ${String(milestoneId)}.`)
  return milestone
}

/**
 * Apply one Master proposal to a document: pure, deterministic, so Confirm can
 * recompute it. Errors are `proposal-invalid`.
 * @param {object} doc @param {'milestone-add'|'milestone-drop'|'milestone-restore'} kind @param {object} payload
 * @returns {object} the edited document (version unchanged)
 */
export function applyMasterProposal(doc, kind, payload) {
  return asInvalid(() => {
    if (kind === 'milestone-add') {
      const { milestoneId, title, goal = '', tasks = [] } = payload ?? {}
      let next = addMilestoneDoc(doc, { id: milestoneId, title, description: goal }).doc
      tasks.forEach((task, i) => {
        next = addTaskDoc(next, milestoneId, {
          id: `${milestoneId}.${i + 1}`, title: task.title, description: task.description ?? '', doneWhen: task.doneWhen, depends: task.depends ?? [],
        }).doc
      })
      return next
    }
    if (kind === 'milestone-drop') {
      if (milestoneOf(doc, payload?.milestoneId).dropped !== null) throw invalid(`${payload.milestoneId} is already dropped.`)
      if (typeof payload?.date !== 'string' || !DATE.test(payload.date)) throw invalid('date must be YYYY-MM-DD.')
      return updateMilestoneDoc(doc, payload.milestoneId, { dropped: { date: payload.date, reason: String(payload.reason ?? '').trim() } }).doc
    }
    if (kind === 'milestone-restore') {
      if (milestoneOf(doc, payload?.milestoneId).dropped === null) throw invalid(`${payload.milestoneId} is not dropped.`)
      return updateMilestoneDoc(doc, payload.milestoneId, { dropped: null }).doc
    }
    throw invalid(`Unknown roadmap proposal kind ${String(kind)}.`)
  })
}

/** Ledger states of the project, for the document checks. */
const taskStatesOf = record => new Map([...fold(record.events, record.checkpoints)].map(([id, state]) => [id, state.status]))

/** Verify an edited document like every stored write; a failure is `proposal-invalid`. */
function assertValid(doc, record) {
  const { errors } = validateDoc(doc, { taskStates: taskStatesOf(record), markdownCompat: false })
  if (errors.length > 0) throw invalid(`The change would break the roadmap: ${errors.map(error => error.message).join('; ')}`)
  const bytes = Buffer.byteLength(JSON.stringify(doc), 'utf8')
  if (bytes > DOC_BYTES_MAX) throw invalid(`The stored roadmap is ${bytes} bytes; the limit is ${DOC_BYTES_MAX}.`)
}

/** The milestone-add payload with ids allocated and `+N` resolved. */
function addPayload(doc, input, reserved) {
  if (!nonBlank(input.title)) throw invalid('Milestone title must be nonblank text.')
  const tasks = Array.isArray(input.tasks) ? input.tasks : []
  if (tasks.length === 0 || tasks.length > 30) throw invalid('A milestone needs 1 to 30 tasks.')
  const milestoneId = nextMilestoneId(doc, reserved)
  const known = docIds(doc)
  const resolved = tasks.map((task, i) => {
    if (!nonBlank(task?.title)) throw invalid(`Task ${i + 1} title must be nonblank text.`)
    if (!nonBlank(task?.doneWhen)) throw invalid(`Task ${i + 1} Done when must be nonblank text.`)
    const depends = (Array.isArray(task.depends) ? task.depends : []).map((dep) => {
      const ref = String(dep).trim()
      if (/^\+\d+$/.test(ref)) {
        const n = Number(ref.slice(1))
        if (n < 1 || n > tasks.length || n === i + 1) throw invalid(`Task ${i + 1}: ${ref} is not another task of this milestone.`)
        return `${milestoneId}.${n}`
      }
      if (!known.has(ref) || !ref.includes('.')) throw invalid(`Task ${i + 1}: unknown dependency ${ref}.`)
      return ref
    })
    return { title: task.title.trim(), description: typeof task.description === 'string' ? task.description : '', doneWhen: task.doneWhen.trim(), depends: [...new Set(depends)] }
  })
  return { milestoneId, title: input.title.trim(), goal: typeof input.goal === 'string' ? input.goal : '', tasks: resolved }
}

/**
 * Draft a db-mode proposal: `{ kind, payload, summary, diff, baseCommit: null, fileHash, afterHash }`.
 * @param {{ doc: object|null, record: object, kind: string, input: object, today: string, reserved: Set<string> }} args
 */
export function dbRoadmapProposal({ doc: stored, record, kind, input, today, reserved }) {
  // No stored document yet: draft on the blank roadmap at version 0 (M13.1).
  const doc = stored ?? blankDoc(record)
  let payload
  if (kind === 'milestone-add') payload = addPayload(doc, input, new Set([...reserved, ...docIds(doc)]))
  else if (kind === 'milestone-drop') {
    if (!nonBlank(input.reason) || /[\r\n]/.test(input.reason.trim())) throw invalid('Reason must be one nonblank line.')
    payload = { milestoneId: input.milestoneId, reason: input.reason.trim(), date: today }
  } else payload = { milestoneId: input.milestoneId }
  const after = applyMasterProposal(doc, kind, payload)
  assertValid(after, record)
  const before = renderRoadmapMarkdown(doc)
  const rendered = renderRoadmapMarkdown(after)
  const diff = lineDiff(before, rendered, DIFF_FILE)
  if (diff === '') throw invalid('The change changes nothing in the roadmap.')
  return {
    kind, payload: { source: 'db', ...payload, baseVersion: doc.version, commitSubject: null },
    diff, baseCommit: null, fileHash: sha(before), afterHash: sha(rendered),
  }
}

/**
 * Confirm a db-mode proposal inside the project slot (§7.2, §1.4).
 * @param {{ proposal: object, payload: object, record: object, readDoc: Function, writeDoc: Function, now: () => number, stale: (reason: string) => Promise<never> }} args
 * @returns {Promise<{ commit: null, warnings: string[], resultVersion: number, resultHash: string, written: boolean }>}
 */
export async function applyDbProposal({ proposal, payload, record, readDoc, writeDoc, now, stale }) {
  const base = payload.baseVersion
  const doc = (await readDoc(record.projectId)) ?? (base === 0 ? blankDoc(record) : null)
  if (doc !== null && doc.version === base + 1 && docHash(doc) === proposal.afterHash) {
    // Written before a crash closed the proposal: close it without writing again.
    return { commit: null, warnings: [], resultVersion: doc.version, resultHash: proposal.afterHash, written: false }
  }
  if (doc === null || doc.version !== base || docHash(doc) !== proposal.fileHash) {
    return stale(`The roadmap changed since this proposal was drafted (version ${doc?.version ?? 0}, drafted on ${base}).`)
  }
  let after
  try {
    after = applyMasterProposal(doc, proposal.kind, payload)
    assertValid(after, record)
  } catch (error) {
    if (error?.code !== 'proposal-invalid') throw error
    return stale(`The change no longer applies: ${error.message}`)
  }
  if (docHash(after) !== proposal.afterHash) return stale('The change no longer renders the same diff.')
  const next = { ...after, projectId: record.projectId, version: doc.version + 1, updatedAt: now() }
  await writeDoc(record.projectId, next)
  return { commit: null, warnings: [], resultVersion: next.version, resultHash: proposal.afterHash, written: true }
}
