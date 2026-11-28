/**
 * Milestone feedback inbox (docs/superpowers/specs/2026-11-28-milestone-feedback-design.md).
 *
 * Post-acceptance feedback lives in its own table, apart from the task ledger:
 * nothing here writes a ledger event, so task states and counts never change.
 * The roadmap is read only to validate milestones, source tasks and link
 * targets, and to show a linked target's current status when listing.
 *
 * Every mutation of one project runs on that project's promise chain and
 * re-reads the latest record inside it, so two resolutions carrying the same
 * version cannot both win.
 *
 * @typedef {'pending'|'linked'|'closed'} FeedbackStatus
 * @typedef {'bug'|'addition'|'change'} FeedbackCategory
 * @typedef {{ actor: string, at: number, targetTaskId?: string, reason?: string }} FeedbackResolution
 * @typedef {{ id: string, projectId: string, milestoneId: string, sourceTaskId: string|null, text: string,
 *             category: FeedbackCategory|null, actor: string, createdAt: number, version: number,
 *             status: FeedbackStatus, resolution: FeedbackResolution|null }} FeedbackRecord
 * @typedef {{ list: (projectId: string) => Promise<FeedbackRecord[]>,
 *             get: (projectId: string, id: string) => Promise<FeedbackRecord|undefined>,
 *             put: (row: FeedbackRecord) => Promise<void> }} FeedbackTable
 * @typedef {import('./service.mjs').BoardView} BoardView
 */

import { randomUUID } from 'node:crypto'
import { fail } from './errors.mjs'

/** The single source of the category and status vocabularies (the storage schema derives from these). */
export const FEEDBACK_CATEGORIES = Object.freeze(['bug', 'addition', 'change'])
export const FEEDBACK_STATUSES = Object.freeze(['pending', 'linked', 'closed'])

const nonBlank = value => typeof value === 'string' && value.trim() !== ''
const absent = value => value === undefined || value === null

/**
 * The roadmap must be readable to validate a milestone or task: an unreadable
 * base branch or file is reported as such, not as an unknown id.
 * @param {BoardView} view
 */
function requireRoadmap(view) {
  const missing = view.errors?.find(error => error.code === 'roadmap-missing')
  if (missing !== undefined) throw fail('roadmap-missing', `${missing.message} Feedback needs a readable roadmap; retry once it is back.`)
}

/** @param {BoardView} view @param {string} taskId */
function findTask(view, taskId) {
  for (const milestone of view.milestones) {
    for (const task of milestone.tasks) if (task.id === taskId) return { task, milestone }
  }
  return null
}

/**
 * Create the feedback service.
 * @param {object} options
 * @param {FeedbackTable} options.table persistent rows (`feedbackTable(memoryTable())` in tests)
 * @param {(projectId: string) => Promise<BoardView>} options.readView current roadmap view; throws unknown-project
 * @param {() => number} [options.now] clock, epoch ms
 * @param {() => string} [options.createId] new feedback id
 */
export function createFeedbackService({ table, readView, now = Date.now, createId = () => `fb_${randomUUID()}` } = {}) {
  if (table === undefined || table === null) throw new TypeError('dsh-roadmap-board: createFeedbackService needs a table')
  if (typeof readView !== 'function') throw new TypeError('dsh-roadmap-board: createFeedbackService needs readView')

  /** @type {Map<string, Promise<unknown>>} one mutation chain per project */
  const chains = new Map()

  /** @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>} */
  function serialize(projectId, fn) {
    const previous = chains.get(projectId) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    chains.set(projectId, tail)
    void tail.then(() => {
      if (chains.get(projectId) === tail) chains.delete(projectId)
    })
    return run
  }

  /**
   * A record as the board sees it: a linked item carries its target's current
   * state, or `targetAvailable: false` once the target left the roadmap.
   * @param {FeedbackRecord} row @param {BoardView} view
   */
  function present(row, view) {
    if (row.status !== 'linked') return { ...row }
    // An unreadable roadmap says nothing about the target: unknown, not gone.
    if (view.errors?.some(error => error.code === 'roadmap-missing')) return { ...row, targetAvailable: null, target: null }
    const found = findTask(view, row.resolution?.targetTaskId)
    return {
      ...row,
      targetAvailable: found !== null,
      target: found === null ? null : { taskId: found.task.id, title: found.task.title, status: found.task.status, milestoneId: found.milestone.id },
    }
  }

  return {
    /**
     * Every feedback item of one milestone, oldest first.
     * @param {string} projectId @param {string} milestoneId
     */
    async list(projectId, milestoneId) {
      const view = await readView(projectId)
      const rows = (await table.list(projectId)).filter(row => row.milestoneId === milestoneId)
      rows.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return rows.map(row => present(row, view))
    },

    /**
     * Record new feedback on a milestone, optionally from one of its done tasks.
     * @param {string} projectId
     * @param {{ milestoneId: string, sourceTaskId?: string|null, text: string, category?: string|null }} input
     * @param {string} actor trusted board actor
     * @returns {Promise<FeedbackRecord>}
     */
    add(projectId, { milestoneId, sourceTaskId, text, category } = {}, actor) {
      return serialize(String(projectId), async () => {
        if (!nonBlank(text)) throw fail('invalid-feedback', 'Feedback text must not be blank.')
        if (!absent(category) && !FEEDBACK_CATEGORIES.includes(category)) {
          throw fail('invalid-feedback', `Category must be one of ${FEEDBACK_CATEGORIES.join(', ')}.`)
        }
        if (!absent(sourceTaskId) && !nonBlank(sourceTaskId)) throw fail('invalid-feedback', 'sourceTaskId must be a task id.')
        const view = await readView(projectId)
        requireRoadmap(view)
        const milestone = view.milestones.find(entry => entry.id === milestoneId)
        if (milestone === undefined) throw fail('unknown-milestone', `unknown milestone: ${String(milestoneId)}`)
        if (!absent(sourceTaskId)) {
          const task = milestone.tasks.find(entry => entry.id === sourceTaskId)
          if (task === undefined) throw fail('invalid-feedback', `Task ${sourceTaskId} is not in milestone ${milestone.id}.`)
          if (task.status !== 'done') throw fail('invalid-feedback', `Task ${sourceTaskId} is ${task.status}, not done; feedback is for accepted work.`)
        }
        /** @type {FeedbackRecord} */
        const row = {
          id: createId(),
          projectId,
          milestoneId: milestone.id,
          sourceTaskId: absent(sourceTaskId) ? null : sourceTaskId,
          text,
          category: absent(category) ? null : category,
          actor,
          createdAt: now(),
          version: 1,
          status: 'pending',
          resolution: null,
        }
        await table.put(row)
        return row
      })
    },

    /**
     * Link a pending item to an existing task, or close it with a reason.
     * @param {string} projectId @param {string} id
     * @param {{ version: number, targetTaskId?: string, reason?: string }} input
     * @param {string} actor trusted board actor
     */
    resolve(projectId, id, { version, targetTaskId, reason } = {}, actor) {
      return serialize(String(projectId), async () => {
        if (!Number.isInteger(version)) throw fail('invalid-feedback', 'version must be an integer.')
        const link = !absent(targetTaskId)
        const close = !absent(reason)
        if (link === close) throw fail('invalid-feedback', 'Give exactly one of targetTaskId and reason.')
        if (link && !nonBlank(targetTaskId)) throw fail('invalid-feedback', 'targetTaskId must be a task id.')
        if (close && !nonBlank(reason)) throw fail('invalid-feedback', 'A closing reason must not be blank.')

        const view = await readView(projectId)
        const current = await table.get(projectId, String(id))
        if (current === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
        if (current.status !== 'pending' || current.version !== version) {
          throw fail('feedback-conflict',
            current.status !== 'pending'
              ? `Feedback ${current.id} is already ${current.status}.`
              : `Feedback ${current.id} changed (version ${current.version}, not ${version}); reload and retry.`,
            { feedback: present(current, view) })
        }
        if (link) requireRoadmap(view)
        if (link && findTask(view, targetTaskId) === null) throw fail('invalid-feedback', `unknown task: ${targetTaskId}`)

        /** @type {FeedbackRecord} */
        const next = {
          ...current,
          version: current.version + 1,
          status: link ? 'linked' : 'closed',
          resolution: link ? { actor, at: now(), targetTaskId } : { actor, at: now(), reason },
        }
        await table.put(next)
        return present(next, view)
      })
    },
  }
}
