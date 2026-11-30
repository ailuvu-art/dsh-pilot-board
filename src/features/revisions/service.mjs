/**
 * Revisions feature service (M3.1–M3.3, M4.1): immutable revisions (two types),
 * human decisions on one exact revision, artifacts attached to a revision and
 * feedback on it. It reaches the ledger and views only through the kernel.
 *
 * @typedef {import('../../core/service.mjs').StoredRevision} StoredRevision
 * @typedef {import('../../core/service.mjs').Revision} Revision
 * @typedef {import('../../core/service.mjs').DecisionRow} DecisionRow
 * @typedef {import('../../core/service.mjs').DecisionView} DecisionView
 * @typedef {import('../../core/service.mjs').DecisionEntry} DecisionEntry
 * @typedef {import('../../core/service.mjs').DecisionKind} DecisionKind
 * @typedef {import('../../core/service.mjs').Artifact} Artifact
 * @typedef {import('../../core/service.mjs').ArtifactKind} ArtifactKind
 * @typedef {import('../../core/service.mjs').RevisionFeedback} RevisionFeedback
 * @typedef {import('../../core/service.mjs').RevisionSummary} RevisionSummary
 * @typedef {import('../../core/service.mjs').RowTable} RowTable
 * @typedef {import('../../core/service.mjs').Caller} Caller
 */

import { randomUUID } from 'node:crypto'
import { fail, RoadmapError } from '../../core/errors.mjs'
import { isPlainString } from '../../core/service.mjs'

// UUID keys are shared across projects, whose writes run on different chains.
const pendingRevisionIds = new Set()

/** M3.2: the decisions a human can record on one exact revision. */
const DECISIONS = new Set(['approve', 'request-changes'])
/** Bound on a decision reason, well inside the HTTP body limit. */
const MAX_DECISION_REASON = 10_000

/** The revision types (M3.1), in board order: spec before its implementation steps. */
const REVISION_TYPES = Object.freeze(['spec', 'plan'])

/** M4.1: visual design artifacts an agent attaches to one exact revision. */
const ARTIFACT_KINDS = Object.freeze(['html', 'mermaid'])
const MAX_ARTIFACT_TITLE = 200
const MAX_ARTIFACT_CONTENT = 200_000
/** Bound on one revision feedback entry, well inside the HTTP body limit. */
const MAX_REVISION_FEEDBACK = 10_000
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Code-unit order, locale independent. @param {string} a @param {string} b */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Creation order of artifact and feedback rows: time, then ID. @param {{ at: number, id: string }} a @param {{ at: number, id: string }} b */
const compareCreated = (a, b) => (a.at ?? 0) - (b.at ?? 0) || compareText(a.id, b.id)

/**
 * Submission order within one task and type (M3.3): the stored number, then
 * the time, then the ID. M3.1 rows have neither field and sort first.
 * @param {StoredRevision} a @param {StoredRevision} b
 */
function compareRevisions(a, b) {
  return (a.number ?? 0) - (b.number ?? 0) || (a.at ?? 0) - (b.at ?? 0) || compareText(a.id, b.id)
}

/**
 * The read shape of a revision's decision row; an undecided revision is version 0.
 * @param {Revision} revision @param {DecisionRow|undefined} row @returns {DecisionView}
 */
function decisionView(revision, row) {
  const history = structuredClone(row?.entries ?? [])
  return {
    revisionId: revision.id,
    projectId: revision.projectId,
    taskId: revision.taskId,
    version: history.length,
    current: history.at(-1) ?? null,
    history,
  }
}

/**
 * Methods the revisions feature adds to the RoadmapService.
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ revisions?: import('../../core/service.mjs').RevisionTable, decisions?: import('../../core/service.mjs').DecisionTable,
 *           artifacts?: RowTable, revisionFeedback?: RowTable }} deps
 */
export function extendService(kernel, { revisions, decisions, artifacts, revisionFeedback }) {
  const { requireRecord, serialize, readRoadmap, viewOf, ownTaskOf, findTask, publish, republishShown, projectForCwd, now, logger } = kernel

  /**
   * Every well-formed revision row of one project (M3.3), as stored.
   * @param {string} projectId @returns {StoredRevision[]}
   */
  function revisionsOf(projectId) {
    if (revisions === undefined || revisions === null) return []
    return Array.from(revisions.entries(), ([key, row]) => (
      row?.projectId === projectId && row.id === key && REVISION_TYPES.includes(row.type)
        && typeof row.taskId === 'string' && typeof row.content === 'string' ? row : null))
      .filter(row => row !== null)
  }

  /**
   * The stored decision row of a revision, ignoring a row that does not match it.
   * @param {Revision} revision @returns {DecisionRow|undefined}
   */
  function ownDecisionRow(revision) {
    const row = decisions?.get(revision.id)
    if (row === undefined) return undefined
    if (row?.revisionId === revision.id && row.projectId === revision.projectId && Array.isArray(row.entries)) return row
    logger?.warn?.(`roadmap-board: ignoring a decision row that does not match revision ${revision.id}`)
    return undefined
  }

  /** M4.1: a stored artifact row that is what its key says, in this project. @param {string} key @param {any} row @param {string} projectId */
  function isArtifactRow(key, row, projectId) {
    return row?.id === key && row.projectId === projectId && typeof row.revisionId === 'string' && typeof row.taskId === 'string'
      && ARTIFACT_KINDS.includes(row.kind) && typeof row.title === 'string' && typeof row.content === 'string'
  }

  /** M4.1: a stored revision feedback row that is what its key says, in this project. @param {string} key @param {any} row @param {string} projectId */
  function isFeedbackRow(key, row, projectId) {
    return row?.id === key && row.projectId === projectId && typeof row.revisionId === 'string' && typeof row.taskId === 'string'
      && typeof row.text === 'string' && (row.artifactId === null || typeof row.artifactId === 'string')
  }

  /**
   * One project's rows of an M4.1 table, grouped by the revision they name and
   * sorted by creation. A row is only ever shown on that revision.
   * @param {RowTable|undefined} rows @param {string} projectId @param {(key: string, row: any, projectId: string) => boolean} valid
   * @returns {Map<string, any[]>}
   */
  function byRevision(rows, projectId, valid) {
    /** @type {Map<string, any[]>} */
    const grouped = new Map()
    if (rows === undefined || rows === null) return grouped
    for (const [key, row] of rows.entries()) {
      if (!valid(key, row, projectId)) continue
      if (!grouped.has(row.revisionId)) grouped.set(row.revisionId, [])
      grouped.get(row.revisionId).push(row)
    }
    for (const group of grouped.values()) group.sort(compareCreated)
    return grouped
  }

  /**
   * A fresh UUID that no row of `rows` (or a write in flight) uses.
   * @param {RowTable} rows @param {string} what
   */
  function newRowId(rows, what) {
    const id = randomUUID()
    if (pendingRevisionIds.has(id) || rows.get(id) !== undefined) {
      throw new RoadmapError(`${what}-id-collision`, `Could not allocate a unique ${what} ID.`, 500)
    }
    return id
  }

  /** Store a new row under its fresh ID, reserving the ID while the write runs. @param {RowTable} rows @param {string} id @param {any} row */
  async function putNewRow(rows, id, row) {
    pendingRevisionIds.add(id)
    try {
      await rows.put(id, row)
    } finally {
      pendingRevisionIds.delete(id)
    }
  }

  const api = {
    /** @param {Caller} op @param {{ type: unknown, content: unknown }} input @returns {Promise<StoredRevision>} */
    async submitRevision(op, { type, content }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      if ((type !== 'spec' && type !== 'plan') || typeof content !== 'string' || content.trim() === '') {
        throw new RoadmapError('invalid-revision', 'A revision needs a spec or plan type and nonblank Markdown content.', 400)
      }
      const projectId = await projectForCwd(op.cwd)
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const view = viewOf(record, await readRoadmap(record))
        const taskId = ownTaskOf(view, sessionId)
        if (taskId === null || findTask(view, taskId)?.task.status !== 'in_progress') {
          throw fail('not-claim-holder', 'An in-progress task claim is required to submit a revision.')
        }
        if (revisions === undefined || revisions === null) throw new RoadmapError('unavailable', 'Revision storage is unavailable.', 503)
        const id = randomUUID()
        if (pendingRevisionIds.has(id) || revisions.get(id) !== undefined) {
          throw new RoadmapError('revision-id-collision', 'Could not allocate a unique revision ID.', 500)
        }
        // M3.3: v1, v2 … per task and type, counted inside the project write slot.
        const number = 1 + revisionsOf(projectId).filter(other => other.taskId === taskId && other.type === type).length
        /** @type {StoredRevision} */
        const row = { id, projectId, taskId, type, author: sessionId, content, number, at: now() }
        pendingRevisionIds.add(id)
        try {
          await revisions.put(id, row)
        } finally {
          pendingRevisionIds.delete(id)
        }
        // An open board re-reads its revision list on the next frame.
        publish(projectId, view)
        return structuredClone(row)
      })
    },

    /**
     * The board's revision list (M3.3): every revision of the project, or of
     * one task, without content, with its version and current decision.
     * @param {{ projectId: string, taskId?: string }} query
     * @returns {{ revisions: RevisionSummary[] }}
     */
    listRevisions({ projectId, taskId }) {
      requireRecord(projectId)
      if (revisions === undefined || revisions === null) throw new RoadmapError('unavailable', 'Revision storage is unavailable.', 503)
      const rows = revisionsOf(projectId).filter(row => taskId === undefined || row.taskId === taskId)
      const byTask = new Map()
      for (const row of rows) {
        const key = JSON.stringify([row.taskId, row.type])
        if (!byTask.has(key)) byTask.set(key, [])
        byTask.get(key).push(row)
      }
      const groups = [...byTask.values()].sort((a, b) => compareText(a[0].taskId, b[0].taskId)
        || REVISION_TYPES.indexOf(a[0].type) - REVISION_TYPES.indexOf(b[0].type))
      // M4.1: attachments are listed on the revision they name, never on a later one.
      const listed = new Set(rows.map(row => row.id))
      const artifactRows = byRevision(artifacts, projectId, (key, row, project) => isArtifactRow(key, row, project) && listed.has(row.revisionId))
      const feedbackRows = byRevision(revisionFeedback, projectId, (key, row, project) => isFeedbackRow(key, row, project) && listed.has(row.revisionId))
      /** @type {RevisionSummary[]} */
      const list = []
      for (const group of groups) {
        group.sort(compareRevisions)
        group.forEach((row, position) => {
          const { content, ...rest } = structuredClone(row)
          list.push({
            ...rest,
            version: position + 1,
            length: content.length,
            decision: decisions === undefined || decisions === null ? null : decisionView(row, ownDecisionRow(row)),
            artifacts: (artifactRows.get(row.id) ?? []).filter(item => item.taskId === row.taskId).map(item => {
              // Drop the source before copying: a summary never carries it.
              const { content: source, ...summary } = item
              return { ...structuredClone(summary), length: source.length }
            }),
            feedback: (feedbackRows.get(row.id) ?? []).filter(item => item.taskId === row.taskId).map(item => structuredClone(item)),
          })
        })
      }
      return { revisions: list }
    },

    /** @param {{ projectId: string, revisionId: string }} query @returns {StoredRevision} */
    getRevision({ projectId, revisionId }) {
      if (typeof revisionId !== 'string' || revisionId.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(revisionId)) {
        throw new RoadmapError('invalid-revision-id', 'A canonical revision UUID is required.', 400)
      }
      const row = revisions?.get(revisionId)
      if (!row || row.projectId !== projectId) {
        throw new RoadmapError('unknown-revision', 'Revision not found in this project.', 404)
      }
      return structuredClone(row)
    },

    /**
     * The decision state of one exact revision (M3.2).
     * @param {{ projectId: string, revisionId: string }} query @returns {DecisionView}
     */
    getDecision({ projectId, revisionId }) {
      const revision = api.getRevision({ projectId, revisionId })
      if (decisions === undefined || decisions === null) throw new RoadmapError('unavailable', 'Decision storage is unavailable.', 503)
      return decisionView(revision, ownDecisionRow(revision))
    },

    /**
     * Record a human decision on one exact revision (M3.2). The decision is
     * keyed by the revision ID only, so it never applies to another revision.
     * `expectedVersion` is the decision version the caller's view showed; a
     * mismatch means the view is stale and nothing is written.
     * @param {{ projectId: string, revisionId: string, decision: unknown, reason?: unknown, expectedVersion: unknown }} input
     * @param {string} [actor]
     * @returns {Promise<DecisionView>}
     */
    async decideRevision({ projectId, revisionId, decision, reason, expectedVersion }, actor = 'human') {
      const revision = api.getRevision({ projectId, revisionId })
      if (!DECISIONS.has(decision)) {
        throw new RoadmapError('invalid-decision', 'A decision is "approve" or "request-changes".', 400)
      }
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
        throw new RoadmapError('invalid-decision', 'expectedVersion must be the decision version shown to you (0 when undecided).', 400)
      }
      if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > MAX_DECISION_REASON)) {
        throw new RoadmapError('invalid-decision', `A reason must be a string of at most ${MAX_DECISION_REASON} characters.`, 400)
      }
      const text = typeof reason === 'string' && reason.trim() !== '' ? reason : null
      if (decision === 'request-changes' && text === null) {
        throw new RoadmapError('decision-reason-required', 'Requesting changes needs a nonblank reason.', 400)
      }
      if (decisions === undefined || decisions === null) throw new RoadmapError('unavailable', 'Decision storage is unavailable.', 503)
      return serialize(revision.projectId, async () => {
        const row = ownDecisionRow(revision)
        const current = row?.entries.length ?? 0
        if (expectedVersion !== current) {
          throw new RoadmapError('stale-decision',
            `The decision on revision ${revision.id} changed since your view (now version ${current}); reload and decide again.`,
            409, { currentVersion: current })
        }
        /** @type {DecisionEntry} */
        const entry = { version: current + 1, decision: /** @type {DecisionKind} */ (decision), reason: text, actor, at: now() }
        /** @type {DecisionRow} */
        const next = { revisionId: revision.id, projectId: revision.projectId, taskId: revision.taskId, entries: [...(row?.entries ?? []), entry] }
        await decisions.put(revision.id, next)
        // Every open board (another tab too) re-reads the revision list.
        republishShown(revision.projectId)
        return decisionView(revision, next)
      })
    },

    /**
     * Attach a visual design artifact to one exact revision of the task this
     * session holds in progress (M4.1). The row names that revision only, so
     * a later revision never shows or inherits it. Immutable once stored.
     * @param {Caller} op @param {{ revisionId: unknown, kind: unknown, title: unknown, content: unknown }} input
     * @returns {Promise<Artifact>}
     */
    async attachArtifact(op, { revisionId, kind, title, content }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      if (!ARTIFACT_KINDS.includes(/** @type {any} */ (kind))) {
        throw new RoadmapError('invalid-artifact', 'An artifact kind is "html" or "mermaid".', 400)
      }
      if (typeof title !== 'string' || title.trim() === '' || /[\r\n]/.test(title.trim()) || title.trim().length > MAX_ARTIFACT_TITLE) {
        throw new RoadmapError('invalid-artifact', `An artifact title is one nonblank line of at most ${MAX_ARTIFACT_TITLE} characters.`, 400)
      }
      if (typeof content !== 'string' || content.trim() === '' || content.length > MAX_ARTIFACT_CONTENT) {
        throw new RoadmapError('invalid-artifact', `Artifact content must be nonblank and at most ${MAX_ARTIFACT_CONTENT} characters.`, 400)
      }
      const projectId = await projectForCwd(op.cwd)
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const view = viewOf(record, await readRoadmap(record))
        const taskId = ownTaskOf(view, sessionId)
        if (taskId === null || findTask(view, taskId)?.task.status !== 'in_progress') {
          throw fail('not-claim-holder', 'An in-progress task claim is required to attach an artifact.')
        }
        const revision = api.getRevision({ projectId, revisionId: /** @type {string} */ (revisionId) })
        if (revision.taskId !== taskId) {
          throw fail('not-claim-holder', `Revision ${revision.id} belongs to ${revision.taskId}; attach artifacts only to revisions of ${taskId}, the task this session holds.`)
        }
        if (artifacts === undefined || artifacts === null) throw new RoadmapError('unavailable', 'Artifact storage is unavailable.', 503)
        const id = newRowId(artifacts, 'artifact')
        /** @type {Artifact} */
        const row = {
          id, projectId, taskId, revisionId: revision.id, kind: /** @type {ArtifactKind} */ (kind), title: title.trim(), content, author: sessionId, at: now(),
        }
        await putNewRow(artifacts, id, row)
        publish(projectId, view)
        return structuredClone(row)
      })
    },

    /** One artifact with its content (M4.1). @param {{ projectId: string, artifactId: string }} query @returns {Artifact} */
    getArtifact({ projectId, artifactId }) {
      if (typeof artifactId !== 'string' || !CANONICAL_UUID.test(artifactId)) {
        throw new RoadmapError('invalid-artifact-id', 'A canonical artifact UUID is required.', 400)
      }
      requireRecord(projectId)
      if (artifacts === undefined || artifacts === null) throw new RoadmapError('unavailable', 'Artifact storage is unavailable.', 503)
      const row = artifacts.get(artifactId)
      if (!isArtifactRow(artifactId, row, projectId)) throw new RoadmapError('unknown-artifact', 'Artifact not found in this project.', 404)
      return structuredClone(row)
    },

    /**
     * The feedback on one exact revision (M4.1), oldest first.
     * @param {{ projectId: string, revisionId: string }} query @returns {{ feedback: RevisionFeedback[] }}
     */
    listRevisionFeedback({ projectId, revisionId }) {
      const revision = api.getRevision({ projectId, revisionId })
      if (revisionFeedback === undefined || revisionFeedback === null) throw new RoadmapError('unavailable', 'Feedback storage is unavailable.', 503)
      const rows = (byRevision(revisionFeedback, revision.projectId, isFeedbackRow).get(revision.id) ?? []).filter(row => row.taskId === revision.taskId)
      return { feedback: rows.map(row => structuredClone(row)) }
    },

    /**
     * Record human feedback on one exact revision (M4.1), optionally about one
     * of that revision's artifacts. Append-only; never moved to another revision.
     * @param {{ projectId: string, revisionId: string, artifactId?: unknown, text: unknown }} input
     * @param {string} [actor]
     * @returns {Promise<RevisionFeedback>}
     */
    async addRevisionFeedback({ projectId, revisionId, artifactId, text }, actor = 'human') {
      const revision = api.getRevision({ projectId, revisionId })
      if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_REVISION_FEEDBACK) {
        throw new RoadmapError('invalid-feedback', `Feedback must be nonblank text of at most ${MAX_REVISION_FEEDBACK} characters.`, 400)
      }
      const target = artifactId === undefined || artifactId === null || artifactId === '' ? null : artifactId
      if (target !== null && (typeof target !== 'string' || !CANONICAL_UUID.test(target))) {
        throw new RoadmapError('invalid-artifact-id', 'A canonical artifact UUID is required.', 400)
      }
      if (revisionFeedback === undefined || revisionFeedback === null) throw new RoadmapError('unavailable', 'Feedback storage is unavailable.', 503)
      return serialize(revision.projectId, async () => {
        if (target !== null) {
          const artifact = artifacts?.get(target)
          if (!isArtifactRow(target, artifact, revision.projectId) || artifact.revisionId !== revision.id) {
            throw new RoadmapError('unknown-artifact', 'Artifact not found on this revision.', 404)
          }
        }
        const id = newRowId(revisionFeedback, 'feedback')
        /** @type {RevisionFeedback} */
        const row = { id, projectId: revision.projectId, taskId: revision.taskId, revisionId: revision.id, artifactId: target, text, actor, at: now() }
        await putNewRow(revisionFeedback, id, row)
        republishShown(revision.projectId)
        return structuredClone(row)
      })
    },
  }
  return api
}
