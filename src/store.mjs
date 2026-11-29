/**
 * Persistence adapter (SPEC §9, P2.2 ledger compaction).
 *
 * Two storage domains:
 * - `dsh_roadmap_board_v2` (active): table `projects`, key = projectId, value =
 *   ProjectRecord with the retained events and compact checkpoints.
 *   Table `revisions` holds immutable spec/plan rows keyed by UUID.
 *   Table `decisions` holds the human decisions on one revision, keyed by its UUID.
 *   Table `artifacts` holds immutable artifacts, each on one revision, keyed by UUID.
 *   Table `revision_feedback` holds append-only feedback, each on one revision, keyed by UUID.
 * - `dsh_roadmap_board_archive_v2`: table `archives`, key = a deterministic
 *   encoding of `[projectId, taskId, seq]`, value = the archived LedgerEvent.
 *
 * - `dsh_roadmap_board_feedback_v1`: table `feedback`, key = a deterministic
 *   encoding of `[projectId, feedbackId]`, value = one milestone feedback record.
 *
 * The archive and feedback domains are opened lazily, on the first write or explicit history read:
 * DSH validates and loads every declared table of a domain at `open`, so an
 * eagerly opened archive table would hold every archived event in memory on
 * every normal load.
 * Real handles come from `ctx.storageDomain.open`; tests use `memoryTable()`.
 */

import { fail } from './errors.mjs'

/**
 * Active domain identity. `_v2` since the Milestone/Task rename (P3.1): records
 * now store `taskId`, so the old `dsh_roadmap_board` domain (with the pre-rename
 * id field) is left untouched and never opened. A new name, not a version bump: no migration.
 */
export const DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_v2', version: 1 })
/** Archive domain identity (P2.2); `_v2` for the same reason. */
export const ARCHIVE_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_archive_v2', version: 1 })

/** Milestone feedback domain identity (M6.1); kept apart from the task ledger. */
export const FEEDBACK_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_feedback_v1', version: 1 })

/**
 * Physical storage key of one feedback record: `[projectId, id]` encoded like
 * {@link archiveKey}, so any id is valid on every backend.
 * @param {string} projectId @param {string} id @returns {string}
 */
export function feedbackKey(projectId, id) {
  return `fb_${Buffer.from(JSON.stringify([projectId, id]), 'utf8').toString('base64url')}`
}

/**
 * The feedback service's table over a key/value table (`memoryTable()` in
 * tests, the opened domain's `feedback` table in production): one row per
 * `(projectId, id)`.
 * @param {{ get: (key: string) => any, entries: () => Iterable<[string, any]>, put: (key: string, value: any) => Promise<void> }} kv
 */
export function feedbackTable(kv) {
  return {
    /** @param {string} projectId @returns {Promise<any[]>} */
    list: async projectId => Array.from(kv.entries(), ([key, row]) =>
      row?.projectId === projectId && key === feedbackKey(projectId, row.id) ? row : null).filter(row => row !== null),
    /** @param {string} projectId @param {string} id */
    get: async (projectId, id) => {
      const row = kv.get(feedbackKey(projectId, id))
      return row?.projectId === projectId && row.id === id ? row : undefined
    },
    /** @param {{ projectId: string, id: string }} row */
    put: async row => { await kv.put(feedbackKey(row.projectId, row.id), row) },
  }
}

/**
 * Storage error codes after which a domain handle can no longer be used: DSH
 * reports `closed` after teardown and `unknown-state` once a write left the
 * medium unverifiable (the domain rejects every later call).
 */
const DEAD_HANDLE_CODES = new Set(['closed', 'unknown-state'])

/**
 * A feedback table whose domain opens on first use, so a normal board load
 * never reads it. Every storage failure (open or table call) surfaces as a
 * retryable `feedback-unavailable` (503), never a generic 500. A failed open
 * is not cached; a handle that reports `closed` or `unknown-state` is closed
 * and dropped, so the next call reopens the domain. After `close()` every call
 * is `feedback-unavailable` and the domain is never reopened.
 * @param {ArchiveOpener} opener
 */
export function lazyFeedbackTable(opener) {
  /** @type {Promise<ReturnType<typeof feedbackTable>> | null} */
  let pending = null
  let opened = null
  /** Set by close(): the table never reopens the domain afterwards. */
  let disposed = false
  const ensure = () => {
    if (disposed) return Promise.reject(new Error('feedback storage is closed'))
    pending ??= Promise.resolve()
      .then(() => opener.open(opener.spec()))
      .then((handle) => {
        opened = handle
        return feedbackTable(handle.table('feedback'))
      }, (error) => {
        pending = null
        throw error
      })
    return pending
  }
  const unavailable = error => fail('feedback-unavailable', `Feedback storage is unavailable; retry. (${String(error?.code ?? error?.message ?? error)})`)
  /** @template T @param {(rows: ReturnType<typeof feedbackTable>) => Promise<T>} fn @returns {Promise<T>} */
  async function call(fn) {
    let rows
    const current = ensure()
    try {
      rows = await current
    } catch (error) {
      throw unavailable(error)
    }
    try {
      return await fn(rows)
    } catch (error) {
      if (DEAD_HANDLE_CODES.has(error?.code) && pending === current && opened !== null) {
        const dead = opened
        pending = null
        opened = null
        await Promise.resolve().then(() => dead.close?.()).catch(() => {})
      }
      throw unavailable(error)
    }
  }
  return {
    list: projectId => call(rows => rows.list(projectId)),
    get: (projectId, id) => call(rows => rows.get(projectId, id)),
    put: row => call(rows => rows.put(row)),
    isOpen: () => opened !== null,
    close: async () => {
      disposed = true
      await pending?.catch(() => {})
      const handle = opened
      opened = null
      pending = null
      await handle?.close?.()
    },
  }
}

/**
 * Physical storage key of one archived event: a deterministic, reversible
 * encoding of the JSON tuple `[projectId, taskId, seq]`.
 *
 * The domain's logical key is that JSON tuple; this is the adapter's encoding
 * for the physical medium. DSH's per-record JSON backend accepts only
 * `/^[a-zA-Z0-9_-]+$/` record keys, so a literal JSON key would be rejected
 * there; base64url of the tuple is injective on the byte level (so two tuples
 * can never share a key) and valid on every backend.
 * @param {string} projectId @param {string} taskId @param {number} seq
 * @returns {string}
 */
export function archiveKey(projectId, taskId, seq) {
  return `ev_${Buffer.from(JSON.stringify([projectId, taskId, seq]), 'utf8').toString('base64url')}`
}

/** @returns a Map-backed table with the domain table API. */
export function memoryTable() {
  const map = new Map()
  return {
    get: key => map.get(key),
    entries: () => map.entries(),
    put: async (key, value) => { map.set(key, value) },
    delete: async key => map.delete(key),
    get size() { return map.size },
  }
}

/**
 * Wrap an opened archive domain as the service's key/value archive: the
 * service hands the logical JSON-tuple key, the adapter writes its physical
 * encoding. Writes are plain idempotent upserts, so retrying a compaction
 * after an interrupted write overwrites identical rows and never duplicates.
 * @param {{ table: (name: string) => any }} domain an opened domain handle
 */
export function archiveTable(domain) {
  const table = domain.table('archives')
  return {
    get: (/** @type {string} */ key) => table.get(archiveKey(...JSON.parse(key))),
    put: async (/** @type {string} */ key, /** @type {any} */ value) => {
      const [projectId, taskId, seq] = JSON.parse(key)
      await table.put(archiveKey(projectId, taskId, seq), value)
    },
    readTask(projectId, taskId, through) {
      return Array.from(table.entries(), ([key, event]) =>
        event.taskId === taskId && event.seq <= through && key === archiveKey(projectId, taskId, event.seq)
          ? event : null).filter(event => event !== null).sort((a, b) => a.seq - b.seq)
    },
    size: () => table.size,
  }
}

/**
 * @typedef {object} ArchiveOpener
 * @property {() => any} spec archive domain spec factory (lazy: needs the DSH packages)
 * @property {(spec: any) => Promise<any>} open opens the archive domain
 */

/**
 * @param {{ table: (name: string) => any, close?: () => Promise<void> }} domain opened active domain
 * @returns the active table plus the lazy archive binding; `close` closes both domains
 * @param {ArchiveOpener} [archives] how to open the archive domain; omit for none
 * @param {ArchiveOpener} [feedbackDomain] how to open the feedback domain; omit for none
 */
export function fromDomain(domain, archives, feedbackDomain) {
  const active = domain.table('projects')
  const feedback = feedbackDomain === undefined ? undefined : lazyFeedbackTable(feedbackDomain)
  /** @type {Promise<any> | null} */
  let pending = null
  let opened = null
  /** @type {ReturnType<typeof archiveTable> | null} */
  let archive = null

  /** Open the archive domain on first use. A failed open is not cached, so a retry can succeed. */
  function ensureArchive() {
    if (archive !== null) return Promise.resolve(archive)
    pending ??= Promise.resolve()
      .then(() => archives.open(archives.spec()))
      .then((handle) => {
        opened = handle
        archive = archiveTable(handle)
        return archive
      }, (error) => {
        pending = null
        throw error
      })
    return pending
  }

  return {
    table: active,
    revisions: domain.table('revisions'),
    decisions: domain.table('decisions'),
    artifacts: domain.table('artifacts'),
    revisionFeedback: domain.table('revision_feedback'),
    archives: {
      /** @param {string} key @param {any} value */
      put: async (key, value) => (await ensureArchive()).put(key, value),
      /** Explicit history access; a normal board load never calls this. */
      readTask: async (projectId, taskId, through) => (await ensureArchive()).readTask(projectId, taskId, through),
      /** Non-opening point lookup for diagnostics. */
      get: (/** @type {string} */ key) => (archive === null ? undefined : archive.get(key)),
      /** Whether the archive domain has been opened (diagnostics; opening is a read of the medium). */
      isOpen: () => archive !== null,
    },
    feedback,
    close: async () => {
      await feedback?.close()
      await pending?.catch(() => {})
      await opened?.close?.()
      await domain.close?.()
    },
  }
}

/** Upsert an exchange without mutating or dropping fields from the current record.
 * @param {import('./service.mjs').ProjectRecord} record
 * @param {import('./questions.mjs').Question} question
 */
export function withQuestion(record, question) {
  const questions = [...(record.questions ?? [])]
  const index = questions.findIndex(item => item.id === question.id)
  if (index < 0) questions.push(question)
  else questions[index] = question
  return { ...record, questions }
}

/** Build a fresh ProjectRecord. */
export function newProjectRecord({ projectId, commonDir, repoName, baseBranch, roadmapPath }, at) {
  return { projectId, commonDir, repoName, baseBranch, roadmapPath, events: [], updatedAt: at }
}
