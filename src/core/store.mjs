/**
 * Persistence adapter (SPEC §9, P2.2 ledger compaction).
 *
 * Storage domains:
 * - `dsh_roadmap_board_v2` (active): table `projects`, key = projectId, value =
 *   ProjectRecord with the retained events and compact checkpoints.
 *   Tables `revisions`, `decisions`, `artifacts` and `revision_feedback` are
 *   passive legacy tables: still declared only so existing stores open; the
 *   board no longer reads or writes them.
 * - `dsh_roadmap_board_archive_v2`: table `archives`, key = a deterministic
 *   encoding of `[projectId, taskId, seq]`, value = the archived LedgerEvent.
 *
 * - `dsh_roadmap_board_feedback_v1`: table `feedback`, key = a deterministic
 *   encoding of `[projectId, feedbackId]`, value = one milestone feedback record.
 *
 * - `dsh_roadmap_board_agents_v1`: tables `mappings`, `delegations` and
 *   (M12.4) `definitions`, key = projectId, value = one agent directory document.
 *
 * - `dsh_roadmap_board_roadmaps_v1`: table `roadmaps`, key = projectId, value =
 *   one RoadmapDoc per project (docs/features/roadmap-store.md §2).
 *
 * The archive, feedback and agents domains are opened lazily, on first use:
 * DSH validates and loads every declared table of a domain at `open`, so an
 * eagerly opened archive table would hold every archived event in memory on
 * every normal load.
 * Real handles come from `ctx.storageDomain.open`; tests use `memoryTable()`.
 */

import { fail, RoadmapError } from './errors.mjs'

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

/** Agent model mappings and the delegation registry (M7.2, M7.3). */
export const AGENTS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_agents_v1', version: 1 })

/** Stored roadmap documents (M12.2): opened on the first db-mode read, roadmap-store call, or cutover. */
export const ROADMAPS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_roadmaps_v1', version: 1 })
/** Milestone pilot rows (M14.2). Storage-domain names allow `[a-z0-9_]` only, like the other domains. */
export const PILOTS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_pilots_v1', version: 1 })
/** PR/MR rows of the forge-sync feature (M17.2): table `change_requests`, opened on first use. */
export const CHANGE_REQUESTS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_change_requests_v1', version: 1 })

/** QA evidence content domain identity (M5.1): large, so opened only when evidence is written or read. */
export const QA_BLOB_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_qa_blobs_v1', version: 1 })

/** Physical key of a JSON tuple, valid on every backend (see {@link archiveKey}). */
const tupleKey = (prefix, tuple) => `${prefix}_${Buffer.from(JSON.stringify(tuple), 'utf8').toString('base64url')}`

/**
 * The agent service's tables over three key/value tables. `definitions`
 * defaults to a memory table (unit tests that only exercise mappings).
 * @param {{ mappings: any, delegations: any, definitions?: any }} kv
 */
export function agentTables({ mappings, delegations, definitions = memoryTable() }) {
  return {
    getMapping: async (projectId, agent) => {
      const row = mappings.get(tupleKey('am', [projectId, agent]))
      return row?.projectId === projectId && row.agent === agent ? row : undefined
    },
    listMappings: async projectId => Array.from(mappings.entries(), ([, row]) => row).filter(row => row?.projectId === projectId),
    putMapping: async row => { await mappings.put(tupleKey('am', [row.projectId, row.agent]), row) },
    deleteMapping: async (projectId, agent) => { await mappings.delete(tupleKey('am', [projectId, agent])) },
    listDelegations: async () => Array.from(delegations.entries(), ([, row]) => row).filter(row => typeof row?.childSessionId === 'string'),
    putDelegation: async row => { await delegations.put(tupleKey('dg', [row.projectId, row.childSessionId]), row) },
    /** @param {string} projectId */
    getDirectory: async projectId => {
      const doc = definitions.get(projectId)
      return doc?.projectId === projectId ? doc : undefined
    },
    putDirectory: async doc => { await definitions.put(doc.projectId, doc) },
  }
}

/** The agent tables over a lazily opened agents domain. @param {ArchiveOpener} opener */
export function lazyAgentTables(opener) {
  const domain = lazyDomain(opener, 'agents-unavailable', 'Agent storage')
  const tables = handle => agentTables({ mappings: handle.table('mappings'), delegations: handle.table('delegations'), definitions: handle.table('definitions') })
  /** @param {string} method */
  const via = method => (...args) => domain.call(handle => tables(handle)[method](...args))
  return {
    getMapping: via('getMapping'),
    listMappings: via('listMappings'),
    putMapping: via('putMapping'),
    deleteMapping: via('deleteMapping'),
    listDelegations: via('listDelegations'),
    putDelegation: via('putDelegation'),
    getDirectory: via('getDirectory'),
    putDirectory: via('putDirectory'),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}

/**
 * The roadmap documents over a lazily opened roadmaps domain (M12.2): one
 * `RoadmapDoc` per project, keyed by its project id (a valid record key as is).
 * @param {ArchiveOpener} opener
 */
export function lazyRoadmapTable(opener) {
  const domain = lazyDomain(opener, 'roadmap-store-unavailable', 'Roadmap storage')
  return {
    /** @param {string} projectId */
    get: projectId => domain.call(async handle => handle.table('roadmaps').get(projectId)),
    /** @param {string} projectId @param {any} doc */
    put: (projectId, doc) => domain.call(async handle => { await handle.table('roadmaps').put(projectId, doc) }),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}

/** The roadmap documents over a memory table, with the lazy table's async API (tests, no storage facility). */
export function memoryRoadmapTable(kv = memoryTable()) {
  return {
    get: async (/** @type {string} */ projectId) => kv.get(projectId),
    put: async (/** @type {string} */ projectId, /** @type {any} */ doc) => { await kv.put(projectId, doc) },
    isOpen: () => true,
    close: async () => {},
    kv,
  }
}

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
    /** @param {string} projectId @param {string} id */
    delete: async (projectId, id) => { await kv.delete(feedbackKey(projectId, id)) },
  }
}

/**
 * Storage error codes after which a domain handle can no longer be used: DSH
 * reports `closed` after teardown and `unknown-state` once a write left the
 * medium unverifiable (the domain rejects every later call).
 */
const DEAD_HANDLE_CODES = new Set(['closed', 'unknown-state'])

/**
 * A storage domain opened on first use. Every storage failure (open or call)
 * surfaces as a retryable `code` (503), never a generic 500. A failed open is
 * not cached; a handle that reports `closed` or `unknown-state` is closed and
 * dropped, so the next call reopens the domain. After `close()` every call
 * fails with `code` and the domain is never reopened.
 * @param {ArchiveOpener} opener @param {string} code @param {string} what e.g. "Feedback storage"
 */
export function lazyDomain(opener, code, what) {
  /** @type {Promise<any> | null} */
  let pending = null
  let opened = null
  let disposed = false
  const ensure = () => {
    if (disposed) return Promise.reject(new Error(`${what.toLowerCase()} is closed`))
    pending ??= Promise.resolve()
      .then(() => opener.open(opener.spec()))
      .then((handle) => {
        opened = handle
        return handle
      }, (error) => {
        pending = null
        throw error
      })
    return pending
  }
  const unavailable = error => fail(code, `${what} is unavailable; retry. (${String(error?.code ?? error?.message ?? error)})`)
  /** @template T @param {(handle: any) => Promise<T>} fn @returns {Promise<T>} */
  async function call(fn) {
    let handle
    const current = ensure()
    try {
      handle = await current
    } catch (error) {
      throw unavailable(error)
    }
    try {
      return await fn(handle)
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
    call,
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

export function pilotsTable(raw) {
  const all = () => Array.from(raw.entries(), ([, row]) => row)
  return {
    get: id => raw.get(id),
    put: row => raw.put(row.id, row),
    entries: () => raw.entries(),
    all,
    listByProject: projectId => all().filter(row => row.projectId === projectId),
  }
}

export function memoryPilotsTable(kv = memoryTable()) {
  return { ...pilotsTable(kv), entriesSync: () => kv.entries() }
}

/** @param {ArchiveOpener} opener */
export function lazyPilotsTable(opener) {
  const domain = lazyDomain(opener, 'roadmap-store-unavailable', 'Pilot storage')
  const rows = handle => pilotsTable(handle.table('pilots'))
  return {
    get: id => domain.call(async handle => rows(handle).get(id)),
    put: row => domain.call(async handle => rows(handle).put(row)),
    listByProject: projectId => domain.call(async handle => rows(handle).listByProject(projectId)),
    all: () => domain.call(async handle => rows(handle).all()),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}

/** Physical key of one forge-sync row: `cr_<base64url([projectId, subject, subjectId])>`. */
export function changeRequestKey(projectId, subject, subjectId) {
  return tupleKey('cr', [projectId, subject, subjectId])
}

/**
 * The forge-sync rows (M17.2) over a key/value table: one row per
 * `[projectId, subject, subjectId]`, keyed like the other tuple tables.
 * @param {{ get: (key: string) => any, entries: () => Iterable<[string, any]>, put: (key: string, value: any) => Promise<void> }} kv
 */
export function changeRequestsTable(kv) {
  const keyOf = changeRequestKey
  return {
    get: async (projectId, subject, subjectId) => {
      const row = kv.get(keyOf(projectId, subject, subjectId))
      return row?.projectId === projectId && row.subject === subject && row.subjectId === subjectId ? row : undefined
    },
    put: async row => { await kv.put(keyOf(row.projectId, row.subject, row.subjectId), row) },
    listByProject: async projectId => Array.from(kv.entries(), ([key, row]) =>
      row?.projectId === projectId && key === keyOf(projectId, row.subject, row.subjectId) ? row : null).filter(row => row !== null),
  }
}

/** Change-request rows over a memory table (tests, no storage facility). */
export function memoryChangeRequestsTable(kv = memoryTable()) {
  return { ...changeRequestsTable(kv), isOpen: () => true, close: async () => {}, kv }
}

/** Change-request rows over a lazily opened domain (M17.2). @param {ArchiveOpener} opener */
export function lazyChangeRequestsTable(opener) {
  const domain = lazyDomain(opener, 'roadmap-store-unavailable', 'Change request storage')
  const rows = handle => changeRequestsTable(handle.table('change_requests'))
  return {
    get: (projectId, subject, subjectId) => domain.call(handle => rows(handle).get(projectId, subject, subjectId)),
    put: row => domain.call(handle => rows(handle).put(row)),
    listByProject: projectId => domain.call(handle => rows(handle).listByProject(projectId)),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}

/** The feedback table over a lazily opened feedback domain (M6.1). @param {ArchiveOpener} opener */
export function lazyFeedbackTable(opener) {
  const domain = lazyDomain(opener, 'feedback-unavailable', 'Feedback storage')
  const rows = handle => feedbackTable(handle.table('feedback'))
  return {
    list: projectId => domain.call(handle => rows(handle).list(projectId)),
    get: (projectId, id) => domain.call(handle => rows(handle).get(projectId, id)),
    put: row => domain.call(handle => rows(handle).put(row)),
    delete: (projectId, id) => domain.call(handle => rows(handle).delete(projectId, id)),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}

/**
 * The QA evidence content table (M5.1) over a domain that opens on first use,
 * so a normal board load never reads (or holds in memory) any evidence. Rows
 * are keyed by the content's sha256, so identical captures are stored once.
 * Every storage failure is a retryable `unavailable` (503). A failed open is
 * not cached; a dead handle is dropped and reopened on the next call.
 * @param {ArchiveOpener} opener
 */
export function lazyBlobTable(opener) {
  /** @type {Promise<any> | null} */
  let pending = null
  let opened = null
  let disposed = false
  const ensure = () => {
    if (disposed) return Promise.reject(new Error('QA evidence storage is closed'))
    pending ??= Promise.resolve()
      .then(() => opener.open(opener.spec()))
      .then((handle) => {
        opened = handle
        return handle.table('blobs')
      }, (error) => {
        pending = null
        throw error
      })
    return pending
  }
  const unavailable = error => new RoadmapError('unavailable', `QA evidence storage is unavailable; retry. (${String(error?.code ?? error?.message ?? error)})`, 503)
  /** @template T @param {(rows: any) => Promise<T>|T} fn @returns {Promise<T>} */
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
    /** @param {string} key @returns {Promise<any>} */
    get: key => call(rows => rows.get(key)),
    /** @param {string} key @param {any} value */
    put: (key, value) => call(rows => rows.put(key, value)),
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

/** A memory blob table with the lazy table's async API (tests, no storage facility). */
export function memoryBlobTable(kv = memoryTable()) {
  return { get: async key => kv.get(key), put: async (key, value) => { await kv.put(key, value) }, isOpen: () => true, close: async () => {}, kv }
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
 * @property {() => any} spec domain spec factory (lazy: needs the DSH packages)
 * @property {(spec: any) => Promise<any>} open opens the domain
 */

/**
 * @param {{ table: (name: string) => any, close?: () => Promise<void> }} domain opened active domain
 * @param {ArchiveOpener} [archives] how to open the archive domain; omit for none
 * @param {ArchiveOpener} [feedbackDomain] how to open the feedback domain; omit for none
 * @param {ArchiveOpener} [agentsDomain] how to open the agents domain; omit for none
 * @param {ArchiveOpener} [qaBlobDomain] how to open the QA evidence content domain (M5.1); omit for none
 * @param {ArchiveOpener} [roadmapsDomain] how to open the roadmap documents domain (M12.2); omit for none
 * @param {ArchiveOpener} [pilotsDomain] how to open the pilot domain; omit for none
 * @param {ArchiveOpener} [changeRequestsDomain] how to open the forge-sync domain (M17.2); omit for none
 */
export function fromDomain(domain, archives, feedbackDomain, agentsDomain, qaBlobDomain, roadmapsDomain, pilotsDomain, changeRequestsDomain) {
  const active = domain.table('projects')
  const changeRequests = changeRequestsDomain === undefined ? undefined : lazyChangeRequestsTable(changeRequestsDomain)
  const pilots = pilotsDomain === undefined ? undefined : lazyPilotsTable(pilotsDomain)
  const roadmaps = roadmapsDomain === undefined ? undefined : lazyRoadmapTable(roadmapsDomain)
  const qaBlobs = qaBlobDomain === undefined ? undefined : lazyBlobTable(qaBlobDomain)
  const feedback = feedbackDomain === undefined ? undefined : lazyFeedbackTable(feedbackDomain)
  const agents = agentsDomain === undefined ? undefined : lazyAgentTables(agentsDomain)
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
    qaReports: domain.table('qa_reports'),
    qaEvidence: domain.table('qa_evidence'),
    masterSessions: domain.table('master_sessions'),
    masterProposals: domain.table('master_proposals'),
    qaBlobs,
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
    agents,
    roadmaps,
    pilots,
    changeRequests,
    close: async () => {
      await changeRequests?.close()
      await pilots?.close()
      await roadmaps?.close()
      await qaBlobs?.close()
      await agents?.close()
      await feedback?.close()
      await pending?.catch(() => {})
      await opened?.close?.()
      await domain.close?.()
    },
  }
}

/** Build a fresh ProjectRecord. */
export function newProjectRecord({ projectId, commonDir, repoName, baseBranch, roadmapPath, roadmapSource }, at) {
  const record = { projectId, commonDir, repoName, baseBranch, roadmapPath, events: [], updatedAt: at }
  return roadmapSource === 'db' ? { ...record, roadmapSource } : record
}
