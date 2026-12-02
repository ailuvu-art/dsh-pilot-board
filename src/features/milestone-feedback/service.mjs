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
 * @typedef {import('./roadmap.mjs').Conversion} Conversion
 * @typedef {{ id: string, projectId: string, milestoneId: string, sourceTaskId: string|null, text: string,
 *             category: FeedbackCategory|null, actor: string, createdAt: number, version: number,
 *             status: FeedbackStatus, resolution: FeedbackResolution|null, conversion?: Conversion|null,
 *             retiredTaskIds?: string[], sessions?: { sessionId: string, at: number }[] }} FeedbackRecord
 * @typedef {{ list: (projectId: string) => Promise<FeedbackRecord[]>,
 *             get: (projectId: string, id: string) => Promise<FeedbackRecord|undefined>,
 *             put: (row: FeedbackRecord) => Promise<void> }} FeedbackTable
 * @typedef {import('../../core/service.mjs').BoardView & { feedbackMarkers?: import('../../core/parser.mjs').FeedbackMarker[] }} BoardView
 * @typedef {{ state: 'awaiting-publication'|'published' } | { state: 'conflict', conflict: { kind: string, message: string } }
 *         | { state: 'error', error: { code: string, message: string } }} Publication
 */

import { randomUUID } from 'node:crypto'
import { fail } from './errors.mjs'
import { checkPublication, nextTaskId, normalizeDraft, renderTaskMarkdown, verifyTaskMarkdown } from './roadmap.mjs'
import { createStoredFollowUps, isDbView } from './stored.mjs'

/** The single source of the category and status vocabularies (the storage schema derives from these). */
export const FEEDBACK_CATEGORIES = Object.freeze(['bug', 'addition', 'change'])
export const FEEDBACK_STATUSES = Object.freeze(['pending', 'linked', 'closed'])

const nonBlank = value => typeof value === 'string' && value.trim() !== ''
const absent = value => value === undefined || value === null
/** A pending item with a prepared follow-up task (link/close are locked). */
const converting = row => row.status === 'pending' && !absent(row.conversion)
const roadmapMissing = view => view.errors?.find(error => error.code === 'roadmap-missing')

/** @param {FeedbackRecord} row @returns {import('./roadmap.mjs').ConversionPreview} */
function previewOf(row) {
  const { taskId, baseCommit, destinationMilestoneId, title, criteria } = row.conversion
  return { taskId, baseCommit, markdown: renderTaskMarkdown({ taskId, title, criteria, feedbackId: row.id }), destinationMilestoneId }
}

/**
 * The conversion's publication state against a view.
 * @param {FeedbackRecord} row @param {BoardView} view @returns {Publication}
 */
function publicationOf(row, view) {
  const missing = roadmapMissing(view)
  if (missing !== undefined) return { state: 'error', error: { code: 'roadmap-missing', message: missing.message } }
  return checkPublication(row, view)
}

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
 * @param {(projectId: string) => boolean} [options.knowsProject] whether the Host knows a project
 *   (sync, no Git read); without it `counts` answers `{}` for an unknown project
 * @param {<T>(projectId: string, fn: () => Promise<T>) => Promise<T>} [options.serialize] the kernel's project
 *   write slot (M12.3); without it a private chain orders this service's writes
 * @param {{ read: Function, write: Function, publish?: Function }} [options.roadmaps] the stored-roadmap port
 *   (M12.3): in db mode a follow-up task is written into the document instead of published by hand
 */
export function createFeedbackService({ table, readView, now = Date.now, createId = () => `fb_${randomUUID()}`, knowsProject, serialize: shared, roadmaps } = {}) {
  if (table === undefined || table === null) throw new TypeError('dsh-roadmap-board: createFeedbackService needs a table')
  if (typeof readView !== 'function') throw new TypeError('dsh-roadmap-board: createFeedbackService needs readView')

  /** @type {Map<string, Promise<unknown>>} one mutation chain per project */
  const chains = new Map()

  const stored = roadmaps === undefined || roadmaps === null ? null : createStoredFollowUps(roadmaps, { now, publish: roadmaps.publish })
  /** Whether follow-ups of this view are written into the stored roadmap. */
  const writesDoc = view => stored !== null && isDbView(view)

  /** @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>} */
  function serialize(projectId, fn) {
    if (typeof shared === 'function') return shared(projectId, fn)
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
   * A pending conversion adds its `preview` (the Markdown to publish) and
   * `publication` state; `publication` overrides the computed one.
   * @param {FeedbackRecord} row @param {BoardView} view @param {Publication} [publication]
   */
  function present(row, view, publication) {
    if (converting(row)) return { ...row, preview: previewOf(row), publication: publication ?? publicationOf(row, view) }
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

  /**
   * Reconcile one pending conversion against a readable view, inside the
   * project queue: link it when the roadmap holds exactly its task.
   * @param {FeedbackRecord} row @param {BoardView} view
   * @returns {Promise<{ state: 'linked'|'awaiting-publication'|'conflict'|'error', feedback: object, conflict?: object, error?: object }>}
   */
  async function reconcileRow(row, view) {
    let publication = publicationOf(row, view)
    if (publication.state === 'awaiting-publication' && writesDoc(view)) {
      // db mode (§1.4): no marker yet, so insert the task (one document write), then link.
      const { destinationMilestoneId, taskId } = row.conversion
      if (!view.milestones.some(milestone => milestone.id === destinationMilestoneId)) {
        publication = { state: 'conflict', conflict: { kind: 'misplaced-marker',
          message: `Milestone ${destinationMilestoneId} was removed from the roadmap; cancel this draft and prepare ${taskId} again with another destination.` } }
      } else {
        const inserted = await stored.insert(row.projectId, await stored.withFollowUp(row.projectId, row))
        return link(row, await readView(row.projectId), inserted)
      }
    }
    if (publication.state !== 'published') {
      return { state: publication.state, feedback: present(row, view, publication),
        ...(publication.state === 'conflict' ? { conflict: publication.conflict } : {}),
        ...(publication.state === 'error' ? { error: publication.error } : {}) }
    }
    return link(row, view)
  }

  /**
   * Mark a prepared item linked to its own task (§1.4 step 3). `inserted`
   * (db mode) names the task just written and the new document version.
   * @param {FeedbackRecord} row @param {BoardView} view @param {{ task: object, roadmapVersion: number }} [inserted]
   */
  async function link(row, view, inserted) {
    /** @type {FeedbackRecord} */
    const next = {
      ...row,
      version: row.version + 1,
      status: 'linked',
      resolution: { actor: row.conversion.actor, at: now(), targetTaskId: row.conversion.taskId },
    }
    try {
      await table.put(next)
    } finally {
      // db mode has no git poll: publish the written task even when linking failed (the next list links it).
      if (inserted !== undefined) await stored.publish(row.projectId)
    }
    const answer = { state: 'linked', feedback: present(next, view) }
    if (inserted === undefined) return answer
    return { ...answer, task: inserted.task, feedbackVersion: next.version, roadmapVersion: inserted.roadmapVersion }
  }

  /**
   * Verify, persist and answer one draft (the reservation is saved before
   * returning). Runs inside the project queue.
   * @param {FeedbackRecord} current @param {BoardView} view
   * @param {{ milestoneId: string, taskId: string, title: string, criteria: string }} draft @param {string} by
   */
  async function save(current, view, { milestoneId, taskId, title: draftTitle, criteria: draftCriteria }, by) {
    verifyTaskMarkdown(renderTaskMarkdown({ taskId, title: draftTitle, criteria: draftCriteria, feedbackId: current.id }),
      { milestoneId, taskId, title: draftTitle, criteria: draftCriteria, feedbackId: current.id })
    /** @type {FeedbackRecord} */
    const next = {
      ...current,
      version: current.version + 1,
      conversion: {
        destinationMilestoneId: milestoneId,
        title: draftTitle,
        criteria: draftCriteria,
        taskId,
        baseCommit: view.project?.baseCommit ?? null,
        actor: by,
        createdAt: now(),
      },
    }
    await table.put(next)
    // `record` is the stored row, for a db-mode caller that links it next; the route answers feedback + preview.
    return { feedback: present(next, view), preview: previewOf(next), record: next }
  }

  /** The git-mode answer of a preparation: `{ feedback, preview }`. */
  const withoutRecord = ({ record, ...answer }) => answer

  /**
   * Every task id a new draft must avoid: roadmap tasks, removed tasks that
   * still hold ledger state, the task id of every other draft, and every
   * id retired by a cancel.
   * @param {string} projectId @param {BoardView} view
   */
  async function takenIds(projectId, view) {
    const taken = new Set()
    for (const milestone of view.milestones) for (const task of milestone.tasks) taken.add(task.id)
    for (const task of view.removedTasks ?? []) taken.add(task.id)
    for (const row of await table.list(projectId)) {
      if (!absent(row.conversion?.taskId)) taken.add(row.conversion.taskId)
      for (const retired of row.retiredTaskIds ?? []) taken.add(retired)
    }
    return taken
  }

  return {
    /**
     * Status counts of every milestone with feedback, from storage only: no
     * roadmap (Git) read, so a board shows every inbox count with one cheap
     * request. `pending` includes items with a prepared follow-up task, which
     * `prepared` also counts; a published draft stays `pending` until the
     * inbox list or a reconcile links it.
     * @param {string} projectId
     * @returns {Promise<Record<string, { pending: number, linked: number, closed: number, prepared: number }>>}
     */
    async counts(projectId) {
      if (typeof knowsProject === 'function' && !knowsProject(projectId)) throw fail('unknown-project', `unknown project: ${String(projectId)}`)
      /** @type {Record<string, { pending: number, linked: number, closed: number, prepared: number }>} */
      const out = {}
      for (const row of await table.list(projectId)) {
        const entry = out[row.milestoneId] ??= { pending: 0, linked: 0, closed: 0, prepared: 0 }
        if (FEEDBACK_STATUSES.includes(row.status)) entry[row.status] += 1
        if (converting(row)) entry.prepared += 1
      }
      return out
    },

    /**
     * Every feedback item of one milestone, oldest first.
     * @param {string} projectId @param {string} milestoneId
     */
    async list(projectId, milestoneId) {
      const view = await readView(projectId)
      const ofMilestone = async () => {
        const rows = (await table.list(projectId)).filter(row => row.milestoneId === milestoneId)
        rows.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        return rows
      }
      const rows = await ofMilestone()
      if (!rows.some(converting)) return rows.map(row => present(row, view))
      // Prepared conversions reconcile on load, on the project queue. A
      // failure is that item's state, never a failed listing.
      return serialize(String(projectId), async () => {
        const fresh = await readView(projectId)
        const out = []
        for (const row of await ofMilestone()) {
          if (!converting(row)) {
            out.push(present(row, fresh))
            continue
          }
          try {
            out.push((await reconcileRow(row, fresh)).feedback)
          } catch (error) {
            out.push(present(row, fresh, { state: 'error', error: { code: String(error?.code ?? 'internal'), message: String(error?.message ?? error) } }))
          }
        }
        return out
      })
    },

    /**
     * One stored item as the board sees it, or `unknown-feedback`.
     * @param {string} projectId @param {string} id
     */
    async get(projectId, id) {
      const row = await table.get(projectId, String(id))
      if (row === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
      return row
    },

    /**
     * Note an agent session opened from this item (M6.4), oldest first. Not a
     * triage step: the status and the version stay as they are, so a link or
     * close already prepared against this item still applies.
     * @param {string} projectId @param {string} id @param {{ sessionId: string }} input
     * @returns {Promise<object>} the item as the board sees it
     */
    recordSession(projectId, id, { sessionId } = {}) {
      return serialize(String(projectId), async () => {
        if (!nonBlank(sessionId)) throw fail('invalid-feedback', 'sessionId must be a session id.')
        const view = await readView(projectId)
        const current = await table.get(projectId, String(id))
        if (current === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
        /** @type {FeedbackRecord} */
        const next = { ...current, sessions: [...(current.sessions ?? []), { sessionId, at: now() }] }
        await table.put(next)
        return present(next, view)
      })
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
        if (converting(current)) {
          throw fail('feedback-conflict',
            `Feedback ${current.id} has a prepared follow-up task ${current.conversion.taskId}; publish it and reconcile before linking or closing.`,
            { feedback: present(current, view) })
        }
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

    /**
     * Prepare (or return the already prepared) follow-up task for a pending
     * item: reserve the next task id in the destination milestone and persist
     * the draft before answering. Nothing is written to the repository; the
     * human publishes `preview.markdown` through the normal Git process.
     * `regenerate: true` re-allocates against the latest base, and only after
     * reconciliation reported a task id collision.
     * @param {string} projectId @param {string} id
     * @param {{ version: number, destinationMilestoneId?: string|null, title?: string, criteria?: string, regenerate?: boolean }} input
     * @param {string} actor trusted board actor
     */
    prepareConversion(projectId, id, { version, destinationMilestoneId, title, criteria, regenerate } = {}, actor) {
      return serialize(String(projectId), async () => {
        if (!Number.isInteger(version)) throw fail('invalid-feedback', 'version must be an integer.')
        if (!absent(regenerate) && typeof regenerate !== 'boolean') throw fail('invalid-feedback', 'regenerate must be a boolean.')
        if (!absent(destinationMilestoneId) && !nonBlank(destinationMilestoneId)) throw fail('invalid-feedback', 'destinationMilestoneId must be a milestone id.')
        const view = await readView(projectId)
        const current = await table.get(projectId, String(id))
        if (current === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
        const conflictWith = message => fail('feedback-conflict', message, { feedback: present(current, view) })
        if (current.status !== 'pending') throw conflictWith(`Feedback ${current.id} is already ${current.status}.`)

        if (regenerate === true) {
          if (!converting(current)) throw conflictWith(`Feedback ${current.id} has no prepared follow-up task to regenerate.`)
          if (current.version !== version) throw conflictWith(`Feedback ${current.id} changed (version ${current.version}, not ${version}); reload and retry.`)
          requireRoadmap(view)
          const check = checkPublication(current, view)
          if (check.state !== 'conflict' || check.conflict.kind !== 'collision') {
            throw conflictWith(`Task ${current.conversion.taskId} of feedback ${current.id} has no id collision (${check.state === 'conflict' ? check.conflict.kind : check.state}); only a collision can be regenerated.`)
          }
          const { destinationMilestoneId: milestoneId, title: draftTitle, criteria: draftCriteria } = current.conversion
          if (!view.milestones.some(entry => entry.id === milestoneId)) throw fail('unknown-milestone', `unknown milestone: ${milestoneId}`)
          const taskId = nextTaskId(milestoneId, await takenIds(projectId, view))
          const saved = await save(current, view, { milestoneId, taskId, title: draftTitle, criteria: draftCriteria }, actor)
          // db mode: the new id is free, so reconciling inserts the task and links the item at once.
          return writesDoc(view) ? reconcileRow(saved.record, view) : withoutRecord(saved)
        }

        const draft = normalizeDraft({ title, criteria })
        const milestoneId = absent(destinationMilestoneId) ? current.milestoneId : destinationMilestoneId
        if (converting(current)) {
          const prepared = current.conversion
          if (prepared.destinationMilestoneId === milestoneId && prepared.title === draft.title && prepared.criteria === draft.criteria) {
            // A retry of the same preparation: the same draft, never a second one (db mode finishes it).
            if (writesDoc(view)) return reconcileRow(current, view)
            return { feedback: present(current, view), preview: previewOf(current) }
          }
          throw conflictWith(`Feedback ${current.id} already has a prepared follow-up task ${prepared.taskId}; publish it and reconcile.`)
        }
        if (current.version !== version) throw conflictWith(`Feedback ${current.id} changed (version ${current.version}, not ${version}); reload and retry.`)
        requireRoadmap(view)
        if (!view.milestones.some(entry => entry.id === milestoneId)) throw fail('unknown-milestone', `unknown milestone: ${String(milestoneId)}`)
        const taskId = nextTaskId(milestoneId, await takenIds(projectId, view))
        if (!writesDoc(view)) return withoutRecord(await save(current, view, { milestoneId, taskId, ...draft }, actor))
        // db mode (§1.4): verify the inserted document first, then save the draft, write the task, and link.
        const conversion = { destinationMilestoneId: milestoneId, taskId, title: draft.title, criteria: draft.criteria }
        const prepared = await stored.withFollowUp(String(projectId), { id: current.id, conversion })
        const saved = await save(current, view, { milestoneId, taskId, ...draft }, actor)
        const inserted = await stored.insert(String(projectId), prepared)
        return link(saved.record, await readView(projectId), inserted)
      })
    },

    /**
     * Check the latest committed base-branch roadmap for a prepared task and
     * link the item when exactly its task holds the marker. Retry-safe: an
     * item already linked to its prepared task answers `linked` again.
     * @param {string} projectId @param {string} id
     */
    reconcileConversion(projectId, id) {
      return serialize(String(projectId), async () => {
        const view = await readView(projectId)
        const current = await table.get(projectId, String(id))
        if (current === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
        if (current.status === 'linked' && !absent(current.conversion) && current.resolution?.targetTaskId === current.conversion.taskId) {
          return { state: 'linked', feedback: present(current, view) }
        }
        if (!converting(current)) {
          throw fail('feedback-conflict',
            current.status !== 'pending' ? `Feedback ${current.id} is already ${current.status}.` : `Feedback ${current.id} has no prepared follow-up task.`,
            { feedback: present(current, view) })
        }
        requireRoadmap(view)
        return reconcileRow(current, view)
      })
    },

    /**
     * Drop a prepared follow-up task so link, close or a new preparation are
     * possible again. The base branch is re-read first: when the item's
     * marker is already published correctly, the item is linked instead
     * (`state: 'linked'`); when a marker is on the base branch but misplaced
     * or duplicated, the cancel is `feedback-conflict` (fix the roadmap first).
     * A block that is still only on an unmerged branch is not tracked after a
     * cancel: merging it later adds an ordinary task that no feedback links.
     * @param {string} projectId @param {string} id @param {{ version: number }} input
     * @returns {Promise<{ state: 'cancelled'|'linked', feedback: object }>}
     */
    cancelConversion(projectId, id, { version } = {}) {
      return serialize(String(projectId), async () => {
        if (!Number.isInteger(version)) throw fail('invalid-feedback', 'version must be an integer.')
        const view = await readView(projectId)
        const current = await table.get(projectId, String(id))
        if (current === undefined) throw fail('unknown-feedback', `unknown feedback: ${String(id)}`)
        const conflictWith = message => fail('feedback-conflict', message, { feedback: present(current, view) })
        if (!converting(current)) {
          throw conflictWith(current.status !== 'pending' ? `Feedback ${current.id} is already ${current.status}.` : `Feedback ${current.id} has no prepared follow-up task to cancel.`)
        }
        if (current.version !== version) throw conflictWith(`Feedback ${current.id} changed (version ${current.version}, not ${version}); reload and retry.`)
        requireRoadmap(view)
        const check = checkPublication(current, view)
        if (check.state === 'published') {
          const linked = await reconcileRow(current, view)
          return { state: 'linked', feedback: linked.feedback }
        }
        if (check.state === 'conflict' && check.conflict.kind !== 'collision') {
          throw conflictWith(`Cannot cancel: the marker of feedback ${current.id} is on the base branch (${check.conflict.kind}). ${check.conflict.message}`)
        }
        /** @type {FeedbackRecord} */
        // The cancelled id stays reserved: a stale block merged later must surface as a conflict, never link.
        const next = { ...current, version: current.version + 1, conversion: null, retiredTaskIds: [...(current.retiredTaskIds ?? []), current.conversion.taskId] }
        await table.put(next)
        return { state: 'cancelled', feedback: present(next, view) }
      })
    },
  }
}
