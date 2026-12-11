/**
 * RoadmapService: the one implementation of the board (SPEC §2, §3, §5–§7, §9;
 * CONTRACTS.md `src/service.mjs`).
 *
 * - Structure (milestones, tasks, dependencies) comes from the base-branch
 *   `ROADMAP.md` through the parser; status and claims come from the ledger and
 *   are **always derived** by folding it — nothing here stores a status.
 * - The `BoardView` is the single payload for REST, SSE, and the agent tools.
 * - Every write of one project runs on that project's promise chain, so two
 *   sessions claiming at the same moment cannot both win.
 * - Per-project live state (last view, subscribers, head-check throttle) is in
 *   memory, keyed by project id; the ledger in the table is the source of truth.
 *
 * @typedef {import('./ledger.mjs').LedgerEvent} LedgerEvent
 * @typedef {import('./ledger.mjs').TaskState} TaskState
 * @typedef {import('./ledger.mjs').Claim} Claim
 * @typedef {'todo'|'in_progress'|'blocked'|'review'|'done'|'dropped'} Status
 * @typedef {{ id: string, title: string, description: string, doneWhen: string|null, depends: string[],
 *             status: Status, claim: Claim|null, chatSessionIds: string[], lastSummary: string|null,
 *             blockerReason: string|null, needsHumanInput: boolean, timeline: LedgerEvent[],
 *             target: { branch: string, worktree: string|null, synced?: true }|null,
 *             integration: { outcome: string|null, text: string, at: number, commit?: string, detail?: string }|null,
 *             mergeable: boolean }} TaskView
 * @typedef {{ id: string, title: string, description: string, progress: { done: number, total: number },
 *             dropped: { date: string, reason: string }|null, tasks: TaskView[] }} MilestoneView
 * @typedef {{ code: string, message: string, line?: number }} ViewError
 * @typedef {{ projectId: string, repoName: string, baseBranch: string, roadmapPath: string,
 *             baseCommit: string|null, verifyCommand: string, roadmapSource: 'git'|'db',
 *             roadmapVersion: number|null, configVersion: number }} ProjectView
 * @typedef {{ v: 1, project: ProjectView, title: string|null, errors: ViewError[], milestones: MilestoneView[],
 *             removedTasks: TaskView[], updatedAt: number, integrating: { taskId: string, step: string }|null,
 *             agentsRevision?: number }} BoardView
 * @typedef {{ projectId: string, commonDir: string, repoName: string, baseBranch: string, roadmapPath: string,
 *             events: LedgerEvent[], updatedAt: number, sequenceFloor?: number,
 *             checkpoints?: import('./ledger.mjs').Checkpoint[], verifyCommand?: string,
 *             roadmapSource?: 'git'|'db', configVersion?: number,
 *             syncMode?: 'local'|'origin', remoteName?: string,
 *             originPush?: { outcome: 'pushed'|'failed', reason: string|null, at: number,
 *                            commit: string|null, branch: string, remote: string } }} ProjectRecord
 * @typedef {{ projectId: string }} BoardCaller
 * @typedef {{ put: (key: string, value: LedgerEvent) => Promise<void>,
 *             readTask: (projectId: string, taskId: string, through: number) => Promise<LedgerEvent[]> }} ArchiveTable
 * @typedef {{ get: (key: string) => ProjectRecord|undefined, entries: () => IterableIterator<[string, ProjectRecord]>,
 *             put: (key: string, value: ProjectRecord) => Promise<void> }} Table
 * @typedef {typeof import('./git.mjs')} GitModule
 * @typedef {{ parsed: ReturnType<import('./parser.mjs').parseRoadmap>, commit: string|null, missing: boolean, unmerged: string[],
 *             roadmapVersion?: number|null, docUpdatedAt?: number|null, missingMessage?: string|null }} Telemetry
 * @typedef {import('./roadmap-doc.mjs').RoadmapDoc} RoadmapDoc
 * @typedef {{ get: (projectId: string) => Promise<RoadmapDoc|undefined>, put: (projectId: string, doc: RoadmapDoc) => Promise<void>,
 *             isOpen: () => boolean, close: () => Promise<void> }} RoadmapTable
 * @typedef {{ sessionId: string, cwd: string }} Caller
 * @typedef {{ get: (key: string) => any, entries: () => Iterable<[string, any]>, put: (key: string, value: any) => Promise<void> }} RowTable
 */

import { fail, RoadmapError } from './errors.mjs'
import { firstSightSource, probeCaller as probeCallerGit } from './first-sight.mjs'
import { approvalMessage, collectFeedback, feedbackMessage, undeliverableMarker } from './feedback-text.mjs'
import * as gitModule from './git.mjs'
import { applyCommand, capEvents, checkpointClaim, findRawClaim, fold } from './ledger.mjs'
import { parseRoadmap, taskIndex } from './parser.mjs'
import { docToParsed } from './roadmap-doc.mjs'
import { memoryRoadmapTable, memoryTable, newProjectRecord } from './store.mjs'
import { applySyncSettings } from './sync-settings.mjs'
import { ACTIVE, TIMELINE_LIMIT, blankRoadmap, decorateView, deriveView, emptyView, isPlainString, lastSeq, needsUnmerged, sourceOf, targetOf } from './view.mjs'

export { approvalMessage, collectFeedback, feedbackMessage, isPlainString }

// Overlapping service instances using the same table must share write slots.
// This is in-process coordination, not a cross-process storage lock.
/** @type {WeakMap<Table, Map<string, Promise<unknown>>>} */
const tableChains = new WeakMap()

/** Store only the metadata that applyCommand uses to construct a reopen. */
function claimMetadata(claim) {
  if (!claim) return undefined
  const { sessionId, worktree, branch } = claim
  return { sessionId, worktree, branch }
}

/**
 * Create the roadmap service.
 * @param {object} options
 * @param {Table} options.table store table (`memoryTable()` in tests)
 * @param {ArchiveTable} [options.archives] archive table for compacted events; without it no task is compacted
 * @param {ReturnType<import('./config.mjs').resolveConfig>} options.config
 * @param {GitModule} [options.git] injectable git module (tests pass a fake)
 * @param {() => number} [options.now] clock, epoch ms
 * @param {(sessionId: string) => boolean} [options.sessionExists] used by ledger `reopen`
 * @param {(sessionId: string, message: string) => Promise<{ ok: boolean, code?: string }>} [options.deliverFeedback]
 * @param {{ info?: Function, warn?: Function }} [options.logger]
 * @param {RoadmapTable} [options.roadmaps] stored roadmap documents (lazy domain); memory when omitted
 * @param {(projectId: string) => Promise<any[]>} [options.reservationsOf] milestone feedback rows (reserved/retired task ids)
 * @param {(doc: RoadmapDoc) => RoadmapDoc} [options.parseRoadmapDoc] the storage schema's parse (src/domain.mjs); throws on an invalid document
 * @param {ReadonlyArray<(kernel: Kernel) => Record<string, Function> & { close?: () => Promise<void> }>} [options.extensions]
 *   feature services (`extendService`); their methods join the returned service, `close` joins its close
 * @returns {RoadmapService}
 */
export function createRoadmapService({
  table,
  archives,
  config,
  git = gitModule,
  now = Date.now,
  sessionExists,
  deliverFeedback,
  logger,
  roadmaps = memoryRoadmapTable(memoryTable()),
  reservationsOf,
  parseRoadmapDoc,
  projectSyncPorts = {},
  extensions = [],
} = {}) {
  if (table === undefined || table === null) throw new TypeError('dsh-pilot-board: createRoadmapService needs a table')
  if (config === undefined || config === null) throw new TypeError('dsh-pilot-board: createRoadmapService needs a config')

  const gitOptions = { timeoutMs: config.gitTimeoutMs }
  /** Compaction needs somewhere to put archived events; without it the ledger is only note-capped. */
  const archive = archives !== undefined && archives !== null && typeof archives.put === 'function' && typeof archives.readTask === 'function' ? archives : null

  /**
   * @typedef {object} LiveState
   * @property {BoardView} view last computed view
   * @property {Set<(view: BoardView) => void>} subscribers
   * @property {boolean} headChecked whether `baseHead` ran since the last force
   * @property {number} lastHeadCheck clock value of that run
   * @property {{ taskId: string, step: string }|null} integrating progress of the running integration
   * @property {boolean} [watchEnabled] whether open boards poll git (unset: true unless the project reads 'db')
   * @property {number} agentsRevision in-memory counter of agent-definition changes
   */
  /** @type {Map<string, LiveState>} */
  const live = new Map()
  const chains = tableChains.get(table) ?? new Map()
  tableChains.set(table, chains)

  /** @param {string} projectId @returns {LiveState} */
  function liveOf(projectId) {
    let state = live.get(projectId)
    if (state === undefined) {
      state = { view: emptyView(config.baseBranch, config.roadmapPath), subscribers: new Set(), headChecked: false, lastHeadCheck: -Infinity, integrating: null, agentsRevision: 0 }
      live.set(projectId, state)
    }
    return state
  }

  /**
   * Refuse a human change to a task while the integrator merges it (M8.1).
   * Without a task id, refuse while any task of the project is being merged.
   * @param {string} projectId @param {string} [taskId]
   */
  function assertNotIntegrating(projectId, taskId) {
    const merging = live.get(projectId)?.integrating?.taskId
    if (merging === undefined || merging === null) return
    if (taskId === undefined) throw fail('integration-running', `Task ${merging} is being merged; wait for it to finish.`)
    if (merging === taskId) throw fail('integration-running', `Task ${taskId} is being merged; wait for it to finish.`)
  }

  /** `409 config-version-conflict` unless `base` is absent or the stored config version. @param {ProjectRecord} record @param {unknown} base */
  function assertConfigVersion(record, base) {
    if (base === undefined) return
    const current = record.configVersion ?? 1
    if (base !== current) throw fail('config-version-conflict', `Project settings changed (version ${current}); reload and try again.`, { configVersion: current })
  }

  /** @param {string} projectId @returns {Promise<RoadmapDoc|null>} */
  async function readRoadmapDoc(projectId) {
    return (await roadmaps.get(projectId)) ?? null
  }

  /** Schema-check, then store a document; the caller holds `serialize`. @param {string} projectId @param {RoadmapDoc} next */
  async function writeRoadmapDoc(projectId, next) {
    let doc = next // storage validates only at the next open, so parse first: a bad document would brick every project then
    try { if (typeof parseRoadmapDoc === 'function') doc = parseRoadmapDoc(next) } catch (error) { throw fail('roadmap-invalid', `The roadmap document does not fit its storage schema: ${String(error?.message ?? error).slice(0, 500)}`) }
    await roadmaps.put(projectId, doc)
  }

  /** Task ids held by milestone feedback drafts and cancelled drafts. @param {string} projectId @returns {Promise<Set<string>>} */
  async function feedbackReservations(projectId) {
    const ids = new Set()
    if (typeof reservationsOf !== 'function') return ids
    for (const row of (await reservationsOf(projectId)) ?? []) {
      if (typeof row?.conversion?.taskId === 'string') ids.add(row.conversion.taskId)
      for (const id of row?.retiredTaskIds ?? []) if (typeof id === 'string') ids.add(id)
    }
    return ids
  }

  /** @param {string} projectId @returns {number} the new agents revision */
  function bumpAgentsRevision(projectId) {
    const state = liveOf(projectId)
    state.agentsRevision += 1
    return state.agentsRevision
  }

  /** Whether open boards of the project poll git. @param {string} projectId @param {LiveState} state */
  function watching(projectId, state) {
    return state.watchEnabled ?? sourceOf(table.get(projectId)) === 'git'
  }

  /** Start the head-check timer when someone watches a git project. @param {string} projectId @param {LiveState} state */
  function armWatch(projectId, state) {
    if (state.watch || state.subscribers.size === 0 || !watching(projectId, state)) return
    // SPEC §3: while a board is open, check the base-branch head every
    // pollIntervalMs (refresh itself is throttled and publishes on change).
    state.watch = setInterval(() => {
      api.refresh(projectId).catch((error) => logger?.warn?.(`roadmap-board: head check failed for ${projectId}: ${String(error?.message ?? error)}`))
    }, config.pollIntervalMs)
    state.watch.unref?.()
  }

  /** @param {LiveState} state */
  function disarmWatch(state) {
    if (state.watch) clearInterval(state.watch)
    state.watch = null
  }

  /** Enable or disable git polling for a project (off in db mode). @param {string} projectId @param {boolean} enabled */
  function setWatchEnabled(projectId, enabled) {
    const state = liveOf(projectId)
    state.watchEnabled = enabled === true
    if (state.watchEnabled) armWatch(projectId, state)
    else disarmWatch(state)
  }

  /** @param {string} projectId @returns {ProjectRecord} */
  function requireRecord(projectId) {
    const record = typeof projectId === 'string' ? table.get(projectId) : undefined
    if (record === undefined) throw fail('unknown-project', `unknown project: ${String(projectId)}`)
    return record
  }

  /**
   * Publish a view: store it, notify subscribers (each failure contained).
   * @param {string} projectId @param {BoardView} view
   */
  function publish(projectId, view) {
    const state = liveOf(projectId)
    const shown = { ...view, viewRevision: (state.view?.viewRevision ?? 0) + 1, agentsRevision: state.agentsRevision, integrating: state.integrating ?? null }
    state.view = shown
    for (const fn of [...state.subscribers]) {
      try {
        fn(shown)
      } catch (error) {
        logger?.warn?.(`roadmap-board: subscriber failed: ${String(error?.message ?? error)}`)
      }
    }
    return shown
  }

  /** Unmerged branches, asked only when a done task has its own branch. @param {ProjectRecord} record @param {Map<string, any>} states */
  async function unmergedOf(record, states) {
    if (typeof git.unmergedBranches !== 'function' || !needsUnmerged(states, record)) return []
    try {
      return await git.unmergedBranches(record.commonDir, record.baseBranch, gitOptions)
    } catch (error) {
      logger?.warn?.(`roadmap-board: cannot list unmerged branches: ${String(error?.message ?? error)}`)
      return []
    }
  }

  /**
   * Read the roadmap: the base-branch `ROADMAP.md` ('git') or the stored
   * document ('db', no git file read). A missing branch/file/document is a
   * state of the board (`roadmap-missing`), never an exception (CONTRACTS).
   * @param {ProjectRecord} record @returns {Promise<Telemetry>}
   */
  async function readRoadmap(record) {
    const unmerged = await unmergedOf(record, fold(record.events, record.checkpoints))
    if (sourceOf(record) === 'db') {
      const doc = await readRoadmapDoc(record.projectId)
      return {
        parsed: doc === null ? { ...blankRoadmap(), feedbackMarkers: [] } : docToParsed(doc),
        commit: null,
        // M13.1: no document yet is a blank board at version 0, not an error.
        missing: false,
        unmerged,
        roadmapVersion: doc?.version ?? 0,
        docUpdatedAt: doc?.updatedAt ?? null,
      }
    }
    let file = null
    try {
      file = await git.readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions)
    } catch (error) {
      logger?.warn?.(`roadmap-board: cannot read ${record.roadmapPath} on ${record.baseBranch}: ${String(error?.message ?? error)}`)
    }
    if (file === null || file === undefined || typeof file.text !== 'string') {
      return { parsed: blankRoadmap(), commit: null, missing: true, unmerged }
    }
    return { parsed: parseRoadmap(file.text), commit: file.commit ?? null, missing: false, unmerged }
  }

  /**
   * View for a freshly read roadmap, including the `roadmap-missing` error.
   * @param {ProjectRecord} record @param {Telemetry} telemetry @returns {BoardView}
   */
  function viewOf(record, telemetry) {
    const states = fold(record.events, record.checkpoints)
    const view = deriveView(telemetry.parsed, record, { states, roadmapVersion: telemetry.roadmapVersion ?? null, docUpdatedAt: telemetry.docUpdatedAt ?? null })
    return decorateView(view, {
      states, record, unmerged: telemetry.unmerged, commit: telemetry.commit, missing: telemetry.missing, missingMessage: telemetry.missingMessage ?? null,
    })
  }

  /**
   * Run `fn` on the project's write chain; a failed write does not break the chain.
   * @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>}
   */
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
   * The replay context every command validation and fold of a project shares:
   * its checkpoints (status of archived prefixes) and its sequence floor.
   * @param {ProjectRecord} record
   */
  function ledgerContext(record) {
    return { checkpoints: record.checkpoints, sequenceFloor: record.sequenceFloor }
  }

  /** Successful recoveries only, keyed by the legacy checkpoint entry. */
  const legacyChatLinks = new WeakMap()

  /**
   * Recover legacy checkpoint links by replaying the archived prefix, not raw claim metadata.
   * A failed archive read leaves its checkpoint as is (`chatSessionIds` undefined, so the
   * fold falls back to the checkpoint's last claimant) and lists the task in `incomplete`;
   * nothing is cached for it, so a later call retries.
   * @param {ProjectRecord} record @returns {Promise<{ record: ProjectRecord, incomplete: Set<string> }>}
   */
  async function restoreChatLinks(record) {
    /** @type {Set<string>} */
    const incomplete = new Set()
    if (!archive?.readTask || !record.checkpoints?.some(entry => entry.state.chatSessionIds === undefined)) return { record, incomplete }
    const checkpoints = []
    for (const entry of record.checkpoints) {
      if (entry.state.chatSessionIds !== undefined) {
        checkpoints.push(entry)
        continue
      }
      let recovered = legacyChatLinks.get(entry)
      if (!recovered) {
        let prefix
        try {
          prefix = await archive.readTask(record.projectId, entry.taskId, entry.seq)
        } catch (error) {
          logger?.warn?.(`roadmap-board: cannot recover chat links of ${entry.taskId}: ${String(error?.message ?? error)}`)
          incomplete.add(entry.taskId)
          checkpoints.push(entry)
          continue
        }
        const replayed = fold(prefix.filter(event => event.taskId === entry.taskId && event.seq <= entry.seq)).get(entry.taskId)
        recovered = replayed ? { ...entry, state: { ...entry.state, chatSessionIds: replayed.chatSessionIds ?? [] } } : entry
        legacyChatLinks.set(entry, recovered)
      }
      checkpoints.push(recovered)
    }
    return { record: { ...record, checkpoints }, incomplete }
  }

  /**
   * Append events to the ledger and compact completed tasks, then recompute
   * the view (status is derived by the fold) and publish. Runs inside a
   * write slot, so archives and the record write as one serialized step.
   *
   * A completed task holding more than the timeline window (`TIMELINE_LIMIT`)
   * of events archives its oldest events first — one `put` per event under the
   * deterministic key `JSON.stringify([projectId, taskId, seq])` — and only
   * then writes the record with its checkpoint. If an archive write fails, the
   * record is left exactly as it was and the same transition can be retried.
   *
   * Fails with `unavailable` (503) and writes nothing when the write would
   * recompact a task whose legacy checkpoint chat links could not be recovered
   * from the archive (`restoreChatLinks` marked it incomplete); folding the
   * fallback links into a new checkpoint would lose them for good.
   *
   * @param {string} projectId @param {LedgerEvent[]} appended @param {Telemetry} telemetry
   * @returns {Promise<BoardView>}
   */
  async function persist(projectId, appended, telemetry) {
    const { record: current, incomplete } = await restoreChatLinks(requireRecord(projectId))
    const events = [...current.events, ...appended]
    const checkpoints = new Map((current.checkpoints ?? []).map(entry => [entry.taskId, entry]))
    if (archive) {
      for (const [taskId, state] of fold(events, current.checkpoints)) {
        // Active tasks keep their full history; only a completed task is compacted.
        if (state.status !== 'done' || state.events.length <= TIMELINE_LIMIT) continue
        // Never fold fallback links into a new checkpoint as if they were the full history.
        if (incomplete.has(taskId)) throw new RoadmapError('unavailable', `Cannot recover the archived chat links of ${taskId}; retry later.`, 503)
        const prefix = state.events.slice(0, -TIMELINE_LIMIT)
        const previous = checkpoints.get(taskId)
        // Fold the removed prefix on top of the previous checkpoint; its state
        // fields survive, its events do not (they are archived).
        const { events: removed, ...seed } = fold(prefix, previous ? [previous] : []).get(taskId)
        const lastClaim = claimMetadata(findRawClaim(removed, seed.lastClaimant) ?? checkpointClaim(previous, seed.lastClaimant))
        for (const event of removed) {
          await archive.put(JSON.stringify([projectId, event.taskId, event.seq]), event)
        }
        checkpoints.set(taskId, { taskId, seq: removed.at(-1).seq, state: seed, lastClaim })
      }
    }
    const next = {
      ...current,
      // A checkpointed task keeps only events beyond its high-water mark; the
      // note cap applies after that (retained events, never the archive).
      events: capEvents(events.filter(event => event.seq > (checkpoints.get(event.taskId)?.seq ?? -Infinity)), config.maxEventsPerProject),
      // The floor outlives the archived events, so no sequence number is reused.
      sequenceFloor: Math.max(current.sequenceFloor ?? 0, lastSeq(events)),
      updatedAt: now(),
    }
    if (checkpoints.size) next.checkpoints = [...checkpoints.values()].map(checkpoint => {
      if (!archive?.readTask) return checkpoint
      // Normalize old checkpoints on ledger writes. Their prefix is already in the archive.
      const { taskId, seq, state } = checkpoint
      return { taskId, seq, state, lastClaim: claimMetadata(checkpointClaim(checkpoint, state.lastClaimant)) }
    })
    await table.put(projectId, next)
    // The fold after this write may hold a newly done task with its own branch:
    // ask for unmerged branches now, or the answer says `mergeable: false`.
    const after = fold(next.events, next.checkpoints)
    const recheck = needsUnmerged(after, next) && !needsUnmerged(fold(current.events, current.checkpoints), current)
    return publish(projectId, viewOf(next, recheck ? { ...telemetry, unmerged: await unmergedOf(next, after) } : telemetry))
  }

  /**
   * Validate `commands` in order against the current ledger, then record them,
   * inside the project's write slot. `beforePersist(record, { telemetry, index }, commands)`
   * runs after validation and before writing; throwing writes nothing.
   * @param {string} projectId
   * @param {Record<string, any>[] | ((view: BoardView) => Record<string, any>[])} commands
   * @returns {Promise<BoardView>}
   */
  function commit(projectId, commands, beforePersist) {
    return serialize(projectId, async () => {
      const record = requireRecord(projectId)
      const telemetry = await readRoadmap(record)
      const index = taskIndex(telemetry.parsed)
      const events = Array.isArray(record.events) ? record.events : []
      // Removed tasks can be released so their claims never pin a session.
      // A merge can itself remove its task: finish just that verified merge and approval.
      const known = new Set([...events.map((event) => event.taskId), ...(record.checkpoints ?? []).map((entry) => entry.taskId)])
      const ctx = {
        ...ledgerContext(record),
        taskExists: (taskId) => index.has(taskId),
        dependsOf: (taskId) => index.get(taskId)?.depends ?? [],
        sessionExists: typeof sessionExists === 'function' ? sessionExists : undefined,
      }
      const ctxFor = (command) => !index.has(command.taskId) && known.has(command.taskId) &&
        (command.kind === 'release' || (command.kind === 'integrate' && command.outcome === 'merged') ||
          (command.kind === 'approve' && command.mergedCommit && fold(events, record.checkpoints).get(command.taskId)?.events?.some(
            event => event.kind === 'integrate' && event.outcome === 'merged' && event.commit === command.mergedCommit)))
        ? { ...ctx, taskExists: () => true }
        : ctx
      const at = now(), appended = []
      const batch = typeof commands === 'function' ? commands(viewOf(record, telemetry)) : commands
      if (!batch.length) return publish(projectId, viewOf((await restoreChatLinks(record)).record, telemetry))
      for (const command of batch) {
        if (command.kind !== 'integrate' && !(command.kind === 'approve' && command.mergedCommit)) {
          assertNotIntegrating(projectId, command.taskId)
        }
        const candidateEvents = [...events, ...appended]
        let context = ctxFor(command)
        const event = applyCommand(candidateEvents, { ...command, at }, context)
        if (event.kind === 'reopen' && event.sessionId && archive?.readTask) {
          const checkpoint = record.checkpoints?.find(entry => entry.taskId === event.taskId)
          const state = fold(candidateEvents, record.checkpoints).get(event.taskId)
          // The fold only accepts a reopen to the last claimant, but a legacy checkpoint
          // may cache no claim metadata for it; its raw claim is then only in the archive.
          if (checkpoint && !findRawClaim(state.events, event.sessionId) && !checkpointClaim(checkpoint, event.sessionId)) {
            const prefix = await archive.readTask(projectId, event.taskId, checkpoint.seq)
            context = { ...context, reopenClaim: findRawClaim(prefix, event.sessionId) }
            appended.push(applyCommand(candidateEvents, { ...command, at }, context))
            continue
          }
        }
        appended.push(event)
      }
      await beforePersist?.(record, { telemetry, index }, commands)
      return persist(projectId, appended, telemetry)
    })
  }

  const probeCaller = cwd => probeCallerGit(git, cwd, { gitOptions, logger })

  /**
   * Resolve (and on first sight create) the project of a working directory.
   * @param {string} cwd @returns {Promise<string>}
   */
  async function projectForCwd(cwd) {
    if (!isPlainString(cwd)) throw fail('not-a-project', 'the session has no working directory')
    let project
    try {
      project = await git.resolveProject(cwd, gitOptions)
    } catch (error) {
      throw fail('not-a-project', `${cwd} is not inside a git repository: ${String(error?.message ?? error)}`)
    }
    if (project === null || project === undefined || !isPlainString(project.projectId)) {
      throw fail('not-a-project', `${cwd} is not inside a git repository`)
    }
    liveOf(project.projectId)
    if (table.get(project.projectId) !== undefined) return project.projectId
    return serialize(project.projectId, async () => {
      if (table.get(project.projectId) === undefined) {
        const { projectId, commonDir, repoName } = project
        const where = { baseBranch: config.baseBranch, roadmapPath: config.roadmapPath }
        // M13.1: no roadmap file on the base branch starts a blank stored roadmap.
        const roadmapSource = await firstSightSource(git, { commonDir, ...where, gitOptions, logger })
        const initial = newProjectRecord({ projectId, commonDir, repoName, ...where, roadmapSource }, now())
        const hydrated = typeof projectSyncPorts?.hydrateFirstSight === 'function' ? await projectSyncPorts.hydrateFirstSight(initial) : null
        const record = hydrated ?? initial
        await table.put(record.projectId, record)
        if (hydrated !== null) {
          setWatchEnabled(record.projectId, false)
          publish(record.projectId, viewOf(record, await readRoadmap(record)))
        }
      }
      return project.projectId
    })
  }

  /**
   * Re-read the base branch unless the head was checked within
   * `pollIntervalMs` and no force was asked (CONTRACTS "Head check").
   * @param {string} projectId @param {{ force?: boolean }} [options] @returns {Promise<BoardView>}
   */
  async function refresh(projectId, options = {}) {
    const record = requireRecord(projectId)
    const state = liveOf(projectId)
    const force = options?.force === true
    if (sourceOf(record) === 'db') {
      // The stored document is in memory: no head check, no throttle.
      return publish(projectId, viewOf((await restoreChatLinks(record)).record, await readRoadmap(record)))
    }
    const stamp = now()
    if (!force && state.headChecked && stamp - state.lastHeadCheck < config.pollIntervalMs) return state.view

    let head
    try {
      head = await git.baseHead(record.commonDir, record.baseBranch, gitOptions)
    } catch (error) {
      logger?.warn?.(`roadmap-board: cannot read head of ${record.baseBranch}: ${String(error?.message ?? error)}`)
      head = null
    }
    state.headChecked = true
    state.lastHeadCheck = stamp

    // Throttled miss after a miss: keep the error without another file read.
    if (!force && head === null && state.view.errors.some((error) => error.code === 'roadmap-missing')) return state.view

    const { record: hydrated, incomplete } = await restoreChatLinks(record)
    // An incomplete recovery must not throttle the next refresh, so it retries.
    if (incomplete.size) state.headChecked = false
    return publish(projectId, viewOf(hydrated, await readRoadmap(record)))
  }

  /**
   * Project, current view and caller probe for an agent operation: read the
   * base branch first (SPEC §3: every `roadmap_*` call re-reads).
   * @param {Caller} caller
   */
  async function prepare(caller) {
    if (!isPlainString(caller?.sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
    const projectId = await projectForCwd(caller.cwd)
    const record = requireRecord(projectId)
    // Advisory: the scratch view only feeds the upfront checks in `claim`; it
    // is NOT published, so one tool call announces at most one mutation.
    const telemetry = await readRoadmap(record)
    return { projectId, record, telemetry, view: viewOf(record, telemetry) }
  }

  /**
   * @param {BoardView} view @param {string} taskId @returns {{ task: TaskView, milestone: MilestoneView|null }}
   */
  function findTask(view, taskId) {
    for (const milestone of view.milestones) {
      for (const task of milestone.tasks) if (task.id === taskId) return { task, milestone }
    }
    for (const task of view.removedTasks) if (task.id === taskId) return { task, milestone: null }
    throw fail('unknown-task', `unknown task: ${String(taskId)}. Call roadmap_status for the task ids.`)
  }

  const claimGuards = []
  function addClaimGuard(fn) { if (typeof fn === 'function') claimGuards.push(fn) }
  const guardClaim = (view, task, milestone, sessionId) => { for (const guard of claimGuards) guard({ projectId: view.project.projectId, view, task, milestone, sessionId }) }

  /** @param {BoardView} view @param {string} sessionId @returns {string[]} */
  function claimableOf(view, sessionId) {
    if (ownTaskOf(view, sessionId) !== null) return []
    const status = new Map(view.milestones.flatMap(({ tasks }) => tasks.map(task => [task.id, task.status])))
    const out = []
    for (const milestone of view.milestones) {
      for (const task of milestone.tasks) {
        if (task.status !== 'todo' || !task.depends.every(dep => status.get(dep) === 'done')) continue
        try { guardClaim(view, task, milestone, sessionId) } catch { continue }
        out.push(task.id)
      }
    }
    return out
  }

  /**
   * Upfront claim checks on a view (SPEC §5); `sessionId` optional.
   * @param {BoardView} view @param {string} taskId @param {string} [sessionId] @returns {TaskView}
   */
  function assertClaimable(view, taskId, sessionId) {
    const target = findTask(view, taskId)
    if (target.task.status === 'dropped') throw fail('milestone-dropped', `task ${taskId} is in dropped milestone ${target.milestone?.id ?? ''}; restore the milestone first`)
    guardClaim(view, target.task, target.milestone, sessionId)
    if (target.task.status !== 'todo' || target.task.claim !== null) {
      throw fail('already-claimed', `task ${taskId} is already claimed${target.task.claim ? ` by session ${target.task.claim.sessionId}` : ''} (${target.task.status})`)
    }
    // A dependency that names no task can never be done, so it is open
    // (SPEC §4 ignores an unknown dependency id; the call fails with
    // `dependencies-open`, not "unknown task").
    const open = target.task.depends.filter((dep) => findDependency(view, dep) !== 'done')
    if (open.length) throw fail('dependencies-open', `task ${taskId} has open dependencies: ${open.join(', ')}`)
    // SPEC §5: at most one active claim per session; `review` counts, so a
    // session waiting for review cannot take another task.
    if (typeof sessionId === 'string') {
      const own = ownTaskOf(view, sessionId)
      if (own !== null) throw fail('session-has-claim', `session ${sessionId} already holds a claim on ${own}`)
    }
    return target.task
  }

  /**
   * The session's active claim from the derived view (no extra fold), in any
   * of the ledger's active states — `in_progress`, `blocked`, or `review`.
   * @param {BoardView} view @param {string} sessionId @returns {string|null}
   */
  function ownTaskOf(view, sessionId) {
    for (const milestone of view.milestones) {
      for (const task of milestone.tasks) {
        if (task.claim?.sessionId === sessionId && ACTIVE.has(task.status)) return task.id
      }
    }
    return null
  }

  /**
   * One agent write (note/submit/block/unblock). A block may carry the
   * explicit human-input marker; the ledger validates it.
   * @param {Caller & { taskId?: string, text?: string, needsHumanInput?: boolean }} op
   * @param {'note'|'submit'|'block'|'unblock'} kind
   */
  async function agentWrite(op, kind) {
    const { projectId, view } = await prepare(op)
    const taskId = String(op.taskId ?? '')
    findTask(view, taskId)
    const caller = await probeCaller(op.cwd)
    /** @type {object} */
    const base = { kind, taskId, actor: 'agent', sessionId: op.sessionId }
    if (caller.worktree !== null) base.worktree = caller.worktree
    if (caller.branch !== null) base.branch = caller.branch
    if (typeof op.text === 'string') base.text = op.text
    if (kind === 'block' && op.needsHumanInput !== undefined) base.needsHumanInput = op.needsHumanInput
    const next = await commit(projectId, [base])
    return { view: next, task: findTask(next, taskId).task }
  }

  /**
   * Record human feedback and deliver it to the claimant (SPEC §7).
   * @param {string} projectId @param {string} taskId @param {string} text
   * @returns {Promise<BoardView>}
   */
  async function feedbackOp(projectId, taskId, text) {
    return serialize(projectId, async () => {
      assertNotIntegrating(projectId, taskId)
      const record = requireRecord(projectId)
      const telemetry = await readRoadmap(record)
      const index = taskIndex(telemetry.parsed)
      const events = Array.isArray(record.events) ? record.events : []
      const at = now()
      const validate = (sessionChecker) => applyCommand(events, {
        kind: 'feedback', taskId, actor: 'human', text, at,
      }, {
        ...ledgerContext(record),
        taskExists: (id) => index.has(id),
        dependsOf: (id) => index.get(id)?.depends ?? [],
        sessionExists: sessionChecker,
      })
      // SPEC §7 order: record the feedback durably first, then deliver. The
      // agent is never messaged about feedback the ledger does not hold.
      const feedbackEvent = validate(sessionExists)
      const claimant = fold(events, record.checkpoints).get(taskId)?.claim?.sessionId ?? null
      let view = await persist(projectId, [feedbackEvent], telemetry)

      /** @type {{ ok: boolean, code?: string }} */
      let delivery = { ok: false, code: claimant === null ? 'no-claimant' : 'not-deliverable' }
      if (claimant !== null && typeof deliverFeedback === 'function') {
        try {
          const meta = index.get(taskId)
          const result = await deliverFeedback(claimant, feedbackMessage({ id: taskId, title: meta?.title ?? taskId }, text))
          delivery = result?.ok === true ? { ok: true } : { ok: false, code: String(result?.code ?? 'unknown') }
        } catch (error) {
          delivery = { ok: false, code: String(error?.code ?? error?.message ?? 'delivery-error') }
        }
      }
      if (delivery.ok) return view

      // SPEC §7 step 3: undeliverable → the task (now in_progress after the
      // feedback) is released to todo by `system`; the text stays on the timeline.
      logger?.warn?.(`roadmap-board: feedback on ${taskId} undeliverable (${String(delivery.code)}); task released to todo`)
      const latest = requireRecord(projectId)
      const recorded = latest.events ?? []
      const release = applyCommand(recorded, {
        kind: 'release', taskId, actor: 'system',
        text: undeliverableMarker(text, String(delivery.code ?? 'unknown')), at: now(),
      }, {
        ...ledgerContext(latest),
        taskExists: (id) => index.has(id),
        dependsOf: (id) => index.get(id)?.depends ?? [],
      })
      view = await persist(projectId, [release], telemetry)
      return view
    })
  }

  /** Republish the shown view of a project, so open boards re-read their lists. @param {string} projectId */
  function republishShown(projectId) {
    // Only a view of this project: a placeholder would blank the board.
    const shown = live.get(projectId)?.view
    if (shown?.project?.projectId === projectId) publish(projectId, shown)
  }

  /** @type {RoadmapService} */
  const api = {
    // ── project resolution / views ────────────────────────────────────────
    projectForCwd,

    refresh,

    view(projectId) {
      const record = requireRecord(projectId)
      const state = liveOf(projectId)
      // Not computed in this process yet (fresh start, or a project id read
      // from storage by the REST layer): publish an empty board rather than a
      // stale one; the caller refreshes for content.
      if (state.view.project.projectId !== record.projectId) publish(projectId, deriveView(blankRoadmap(), record))
      return state.view
    },

    /**
     * A fresh view of the base-branch roadmap, read now and not published.
     * For readers outside the ledger (milestone feedback) that need the
     * current milestones and task states without causing a board update.
     * It also carries the roadmap's `feedbackMarkers` (parser), which a
     * published board view never includes.
     * @returns {Promise<BoardView & { feedbackMarkers: import('./parser.mjs').FeedbackMarker[] }>}
     */
    async readView(projectId) {
      const record = requireRecord(projectId)
      const telemetry = await readRoadmap(record)
      return { ...viewOf((await restoreChatLinks(record)).record, telemetry), feedbackMarkers: telemetry.missing ? [] : [...(telemetry.parsed.feedbackMarkers ?? [])] }
    },

    /**
     * The project's main working tree, where `.agent/` lives (M7.1), or null
     * for a bare repository. Throws unknown-project.
     * @param {string} projectId @returns {string|null}
     */
    projectRoot(projectId) {
      return gitModule.mainWorktreeRoot(requireRecord(projectId).commonDir)
    },

    listProjects() {
      /** @type {{ projectId: string, repoName: string }[]} */
      const out = []
      for (const [projectId, record] of table.entries()) out.push({ projectId, repoName: record?.repoName ?? projectId })
      return out
    },

    subscribe(projectId, fn) {
      if (typeof fn !== 'function') throw new TypeError('dsh-pilot-board: subscribe needs a function')
      if (table.get(projectId) === undefined) throw fail('unknown-project', `unknown project: ${String(projectId)}`)
      const state = liveOf(projectId)
      state.subscribers.add(fn)
      armWatch(projectId, state) // never in db mode: its writes publish directly
      return () => {
        state.subscribers.delete(fn)
        if (state.subscribers.size === 0) disarmWatch(state)
      }
    },

    /**
     * @param {string} projectId
     * @param {{ baseBranch?: string, roadmapPath?: string, verifyCommand?: string,
     *           syncMode?: 'local'|'origin', remoteName?: string, baseConfigVersion?: number }} [settings]
     */
    async setProjectSettings(projectId, settings = {}) {
      requireRecord(projectId)
      return serialize(projectId, async () => {
        assertNotIntegrating(projectId)
        const record = requireRecord(projectId)
        assertConfigVersion(record, settings.baseConfigVersion)
        /** @type {ProjectRecord} */
        const next = { ...record, configVersion: (record.configVersion ?? 1) + 1, updatedAt: now() }
        if (settings.baseBranch !== undefined) {
          const branch = settings.baseBranch
          if (typeof branch !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('/') || branch.startsWith('-') || branch.endsWith('/')) {
            throw new TypeError(`dsh-pilot-board: invalid baseBranch: ${JSON.stringify(branch)}`)
          }
          next.baseBranch = branch
        }
        if (settings.roadmapPath !== undefined) {
          const roadmapPath = typeof settings.roadmapPath === 'string' ? settings.roadmapPath.trim() : ''
          if (!roadmapPath || roadmapPath.startsWith('-') || roadmapPath.startsWith('/')) {
            throw new TypeError(`dsh-pilot-board: invalid roadmapPath: ${JSON.stringify(settings.roadmapPath)}`)
          }
          next.roadmapPath = roadmapPath
        }
        if (settings.verifyCommand !== undefined) {
          const command = settings.verifyCommand
          if (typeof command !== 'string' || command.length > 1000 || /[\0\r\n]/.test(command)) {
            throw new RoadmapError('bad-request', 'verifyCommand must be one line of at most 1000 characters.', 400)
          }
          if (command.trim() === '') delete next.verifyCommand
          else next.verifyCommand = command.trim()
        }
        await applySyncSettings({ record, next, settings, git, gitOptions })
        await table.put(projectId, next)
        const state = liveOf(projectId)
        state.headChecked = false
        return publish(projectId, viewOf((await restoreChatLinks(next)).record, await readRoadmap(next)))
      })
    },

    // ── agent ops ─────────────────────────────────────────────────────────
    async claim(op) {
      const { projectId, view } = await prepare(op)
      const taskId = String(op.taskId ?? '')
      // Cheap precondition on the view we just read, so an impossible claim
      // fails without waiting for the write slot; `applyCommand` re-checks
      // everything inside it against the latest ledger.
      assertClaimable(view, taskId, op.sessionId)

      const caller = await probeCaller(op.cwd)
      /** @type {object} */
      const command = { kind: 'claim', taskId, actor: 'agent', sessionId: op.sessionId }
      if (caller.worktree !== null) command.worktree = caller.worktree
      if (caller.branch !== null) command.branch = caller.branch
      let feedback
      const next = await commit(projectId, [command], async (record, { telemetry }) => {
        if (claimGuards.length) assertClaimable(viewOf(record, telemetry), taskId, op.sessionId)
        const checkpoint = record.checkpoints?.find(entry => entry.taskId === taskId)
        const state = fold(record.events, record.checkpoints).get(taskId)
        // Read under the write lock and before claiming: an archive error must
        // not leave the session holding a claim it was told failed.
        if (Array.isArray(checkpoint?.feedback)) {
          feedback = [...checkpoint.feedback, ...collectFeedback(state, checkpoint.lastEvent)]
        } else if (checkpoint) {
          const prefix = await archive.readTask(projectId, taskId, checkpoint.seq)
          feedback = collectFeedback({ events: [...prefix, ...state.events] })
        } else {
          feedback = collectFeedback(state)
        }
      })
      return { view: next, task: findTask(next, taskId).task, feedback }
    },

    /**
     * The upfront `claim` checks for the board's Start control, without
     * claiming: forces a head check, then throws what `claim` would throw.
     * @param {{ projectId: string, taskId: string, sessionId?: string }} op
     * @returns {Promise<{ task: TaskView, record: { commonDir: string, repoName: string, baseBranch: string } }>}
     */
    async checkClaimable({ projectId, taskId, sessionId }) {
      const record = requireRecord(projectId)
      const view = await refresh(projectId, { force: true })
      const task = assertClaimable(view, String(taskId ?? ''), sessionId)
      return { task, record: { commonDir: record.commonDir, repoName: record.repoName, baseBranch: record.baseBranch } }
    },

    note: (op) => agentWrite(op, 'note'),
    submit: (op) => agentWrite(op, 'submit'),
    block: (op) => agentWrite(op, 'block'),
    unblock: (op) => agentWrite(op, 'unblock'),

    async status(op) {
      const { projectId, view } = await prepare(op)
      // Publish so an open board picks up a moved base branch in one notification.
      const current = publish(projectId, view)
      const ownTaskId = ownTaskOf(current, op.sessionId)
      const missing = current.errors.some((error) => error.code === 'roadmap-missing')
      return {
        view: current,
        ownTaskId,
        claimable: missing || ownTaskId !== null ? [] : claimableOf(current, op.sessionId),
        milestoneId: typeof op.milestoneId === 'string' && op.milestoneId.trim() !== '' ? op.milestoneId.trim() : null,
      }
    },

    // ── human ops (board) ─────────────────────────────────────────────────
    async approve({ projectId, taskId, merged, directOnly = false }) {
      const record = requireRecord(projectId)
      const id = String(taskId ?? '')
      // Approval clears the claim, so read the claimant before committing.
      const claimant = fold(record.events ?? [], record.checkpoints).get(id)?.claim?.sessionId ?? null
      const view = await commit(projectId, [{ kind: 'approve', taskId: id, actor: 'human', mergedCommit: merged?.commit }], async current => {
        if (merged !== undefined) return
        assertNotIntegrating(projectId, id)
        const target = targetOf(fold(current.events, current.checkpoints).get(id), current.checkpoints?.find(entry => entry.taskId === id))
        if (!target || target.branch === current.baseBranch) return
        if (directOnly) throw fail('integration-confirmation-required', 'Open the merge confirmation again before approving this branch.')
        // A fake git without branchHead cannot verify the ref; only real git refuses.
        const absent = target.synced === true && typeof git.branchHead === 'function' && (await git.branchHead(current.commonDir, target.branch, gitOptions)) === null
        if (absent) throw fail('not-integrable', `Branch ${target.branch} was synced from another machine and does not exist locally. Fetch it first (\`git fetch origin ${target.branch}:${target.branch}\`) before approving.`)
      })
      // Best effort: the approval is durable either way; a failed delivery is only logged.
      if (claimant !== null && typeof deliverFeedback === 'function') {
        const title = findTask(view, id)?.task?.title ?? id
        try {
          const result = await deliverFeedback(claimant, approvalMessage({ id, title }, merged))
          if (result?.ok !== true) logger?.warn?.(`roadmap-board: approval of ${id} not delivered (${String(result?.code ?? 'unknown')})`)
        } catch (error) {
          logger?.warn?.(`roadmap-board: approval of ${id} not delivered (${String(error?.message ?? error)})`)
        }
      }
      return view
    },

    /** In-memory progress of the running integration (spec §3); republishes the view. */
    setIntegrating(projectId, value) {
      requireRecord(projectId)
      const state = liveOf(projectId)
      state.integrating = value === null || value === undefined ? null : { taskId: String(value.taskId), step: String(value.step) }
      return publish(projectId, state.view)
    },

    /** Derive integration facts from one ledger and roadmap snapshot. */
    async integrationTarget({ projectId, taskId }) {
      const record = requireRecord(projectId)
      const { task } = findTask(viewOf(record, await readRoadmap(record)), String(taskId ?? ''))
      const state = fold(record.events, record.checkpoints).get(task.id)
      return { task, verificationPending: state?.verificationPending ?? false, project: { commonDir: record.commonDir, baseBranch: record.baseBranch, verifyCommand: record.verifyCommand ?? '' } }
    },

    /** Revalidate consent and reserve in the same slot as all board writes. */
    reserveIntegration({ projectId, taskId, mode, confirmation, unavailable, guard }) {
      return serialize(projectId, async () => {
        // A feature guard runs inside the write slot, after any settings write
        // queued before this reservation (M17.2: origin mode never merges locally).
        guard?.()
        const target = await this.integrationTarget({ projectId, taskId })
        const { task, project } = target
        const wanted = mode === 'approve' ? 'review' : 'done'
        if (task.status !== wanted) throw fail('invalid-transition', `Task ${task.id} is ${task.status}, not ${wanted}.`)
        if (task.target === null || task.target.branch === project.baseBranch) {
          if (mode === 'approve' && confirmation === undefined) return null
          if (mode === 'approve') throw fail('integration-confirmation-required', 'The task no longer matches the confirmed integration. Reopen the confirmation.')
          throw fail('not-integrable', `Task ${task.id} has no branch of its own to merge.`)
        }
        if (unavailable()) throw fail('integration-unavailable', 'The board is shutting down; merging is not available until it restarts.')
        if (liveOf(projectId).integrating) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
        if (typeof confirmation !== 'string' || confirmation !== task.integrationToken) {
          throw fail('integration-confirmation-required', 'The confirmation is missing or outdated. Reopen the confirmation and review it again.')
        }
        this.setIntegrating(projectId, { taskId: task.id, step: 'preflight' })
        return target
      })
    },

    /**
     * Record one integration attempt on the task's timeline. The parameter is
     * renamed so it does not shadow the service's `commit` function.
     */
    recordIntegration({ projectId, taskId, outcome, text, commit: mergeCommit, detail, verificationPending }) {
      return commit(projectId, [{
        kind: 'integrate', taskId: String(taskId ?? ''), actor: 'human', outcome, text, verificationPending,
        ...(mergeCommit === undefined ? {} : { commit: mergeCommit }),
        ...(detail === undefined ? {} : { detail }),
      }])
    },

    async feedback({ projectId, taskId, text }) {
      assertNotIntegrating(String(projectId ?? ''), String(taskId ?? ''))
      return feedbackOp(String(projectId ?? ''), String(taskId ?? ''), String(text ?? ''))
    },

    release({ projectId, taskId, text }) {
      requireRecord(projectId)
      assertNotIntegrating(projectId, String(taskId ?? ''))
      /** @type {object} */
      const command = { kind: 'release', taskId: String(taskId ?? ''), actor: 'human' }
      if (typeof text === 'string' && text.trim() !== '') command.text = text
      return commit(projectId, [command])
    },

    reopen({ projectId, taskId }) {
      requireRecord(projectId)
      assertNotIntegrating(projectId, String(taskId ?? ''))
      return commit(projectId, [{ kind: 'reopen', taskId: String(taskId ?? ''), actor: 'human' }])
    },

    // ── system ────────────────────────────────────────────────────────────
    async releaseSession(sessionId, cause) {
      if (!isPlainString(sessionId)) return 0
      const reason = typeof cause === 'string' && cause.trim() !== '' ? cause.slice(0, 200) : 'unknown'
      let count = 0
      for (const [projectId] of [...table.entries()]) {
        count += await serialize(projectId, async () => {
          const record = requireRecord(projectId)
          const telemetry = await readRoadmap(record)
          const index = taskIndex(telemetry.parsed)
          const events = Array.isArray(record.events) ? record.events : []
          const states = fold(events, record.checkpoints)
          // SPEC §5: a task in `review` is never auto-released; the work is
          // submitted and waits for the human (who may Release it by hand).
          // Removed tasks are included so their claims do not pin a session.
          const merging = live.get(projectId)?.integrating?.taskId
          const targets = [...states.entries()]
            .filter(([, state]) => state.claim?.sessionId === sessionId && (state.status === 'in_progress' || state.status === 'blocked'))
            .map(([taskId]) => taskId)
            .filter((taskId) => {
              // A task being merged keeps its state until the merge is over (M8.1).
              if (taskId !== merging) return true
              logger?.warn?.(`roadmap-board: not auto-releasing ${taskId} (${reason}): it is being merged`)
              return false
            })
          if (targets.length === 0) return 0
          /** @type {LedgerEvent[]} */
          const appended = []
          for (const taskId of targets) {
            const event = { seq: Math.max(lastSeq([...events, ...appended]), record.sequenceFloor ?? 0) + 1, taskId, kind: 'release', actor: 'system', text: `auto-release: ${reason}`, at: now() }
            const after = fold([...events, ...appended, event], record.checkpoints).get(taskId)
            if (after?.status !== 'todo' || after.claim !== null) continue
            appended.push(event)
          }
          if (appended.length === 0) return 0
          await persist(projectId, appended, telemetry)
          return appended.length
        })
      }
      return count
    },

    async close() {
      for (const state of live.values()) {
        state.subscribers.clear()
        disarmWatch(state)
      }
      live.clear()
      // Outstanding slots retire themselves; closing one service must not
      // unlock another service's writes on the shared table.
      await Promise.allSettled(closers.map(async close => close()))
    },
  }

  /**
   * Status of a dependency, searched in milestones then removed tasks.
   * @param {BoardView} view @param {string} taskId @returns {Status|undefined}
   */
  function findDependency(view, taskId) {
    for (const milestone of view.milestones) for (const task of milestone.tasks) if (task.id === taskId) return task.status
    for (const task of view.removedTasks) if (task.id === taskId) return task.status
    return undefined
  }

  /**
   * The narrow surface feature services build on (ARCHITECTURE.md "Kernel").
   * Features never touch the ledger directly: they read views and records,
   * and write inside `serialize` so one project's writes stay ordered.
   * @type {Kernel}
   */
  const kernel = Object.freeze({
    table, config, now, logger,
    requireRecord, serialize, commit, readRoadmap, viewOf, publish, republishShown,
    projectForCwd, ownTaskOf, findTask, refresh,
    readRoadmapDoc, writeRoadmapDoc, assertNotIntegrating, assertConfigVersion, setWatchEnabled, bumpAgentsRevision, feedbackReservations,
    addClaimGuard, completeTasks, setIntegrating: (projectId, value) => api.setIntegrating(projectId, value),
  })
  // Shared with the feature services the composition root builds after this one (one write slot per project).
  Object.assign(api, { serialize, readRoadmapDoc, writeRoadmapDoc, republishShown, bumpAgentsRevision, completeTasks })
  /** @type {Array<() => Promise<void>>} */
  const closers = []
  for (const extend of extensions) {
    const { close, ...methods } = extend(kernel)
    for (const [name, method] of Object.entries(methods)) {
      if (name in api) throw new Error(`roadmap-board: service method ${name} is defined twice`)
      api[name] = method
    }
    if (typeof close === 'function') closers.push(close)
  }

  return api

  /** Complete an already merged batch; call outside the project write slot. */
  function completeTasks({ projectId, taskIds, sessionId, branch, worktree = null, summary, merged }) {
    return commit(projectId, commandsFor)
    function commandsFor(view) {
      const tasks = new Map(taskIds.map(id => [id, findTask(view, id).task]))
      const ordered = new Set()
      const visiting = new Set()
      function visit(id) {
        if (ordered.has(id)) return
        if (visiting.has(id)) throw fail('invalid-transition', `Dependency cycle in milestone tasks at ${id}.`)
        visiting.add(id)
        for (const dep of tasks.get(id).depends) if (tasks.has(dep)) visit(dep)
        visiting.delete(id)
        ordered.add(id)
      }
      for (const id of tasks.keys()) visit(id)
      const commands = []
      for (const taskId of ordered) {
        const task = tasks.get(taskId)
        if (task.status === 'done') continue
        const agent = { taskId, actor: 'agent', sessionId: task.claim?.sessionId ?? sessionId }
        const target = task.status === 'todo' ? { branch, ...(worktree ? { worktree } : {}) } : {}
        if (task.status === 'todo') commands.push({ kind: 'claim', ...agent, ...target })
        if (task.status === 'blocked') commands.push({ kind: 'unblock', ...agent })
        if (['todo', 'in_progress', 'blocked'].includes(task.status)) commands.push({ kind: 'submit', ...agent, ...target, text: summary })
        commands.push({ kind: 'integrate', taskId, actor: 'human', outcome: 'merged', text: merged.summary,
          commit: merged.commit, verificationPending: false, ...(merged.detail ? { detail: merged.detail } : {}) })
        commands.push({ kind: 'approve', taskId, actor: 'human', mergedCommit: merged.commit })
      }
      return commands
    }
  }
}

/**
 * @typedef {object} Kernel
 * @property {Table} table
 * @property {ReturnType<import('./config.mjs').resolveConfig>} config
 * @property {() => number} now
 * @property {{ info?: Function, warn?: Function } | undefined} logger
 * @property {(projectId: string) => ProjectRecord} requireRecord throws unknown-project
 * @property {<T>(projectId: string, fn: () => Promise<T>) => Promise<T>} serialize run on the project's write slot
 * @property {(record: ProjectRecord) => Promise<Telemetry>} readRoadmap
 * @property {(record: ProjectRecord, telemetry: Telemetry) => BoardView} viewOf
 * @property {(projectId: string, view: BoardView) => BoardView} publish
 * @property {(projectId: string) => void} republishShown
 * @property {(cwd: string) => Promise<string>} projectForCwd
 * @property {(view: BoardView, sessionId: string) => string|null} ownTaskOf
 * @property {(view: BoardView, taskId: string) => { task: TaskView, milestone: MilestoneView|null }} findTask
 * @property {(projectId: string, options?: { force?: boolean }) => Promise<BoardView>} refresh
 * @property {(projectId: string) => Promise<RoadmapDoc|null>} readRoadmapDoc opens the lazy roadmap domain on first use
 * @property {(projectId: string, doc: RoadmapDoc) => Promise<void>} writeRoadmapDoc schema-checks, then stores; call inside `serialize`
 * @property {(projectId: string, taskId?: string) => void} assertNotIntegrating without a task id: any running merge of the project
 * @property {(record: ProjectRecord, baseConfigVersion: unknown) => void} assertConfigVersion
 * @property {(projectId: string, enabled: boolean) => void} setWatchEnabled
 * @property {(projectId: string) => number} bumpAgentsRevision
 * @property {(projectId: string) => Promise<Set<string>>} feedbackReservations
 * @property {(guard: (info: { projectId: string, view: BoardView, task: TaskView, milestone: MilestoneView|null, sessionId?: string }) => void) => void} addClaimGuard
 * @property {(input: { projectId: string, taskIds: string[], sessionId: string, branch: string, worktree?: string|null, summary: string, merged: { base: string, commit: string, summary: string, detail?: string } }) => Promise<BoardView>} completeTasks
 * @property {(projectId: string, value: { taskId: string, step: string }|null) => BoardView} setIntegrating
 */

/**
 * @typedef {object} ClaimOpResult
 * @property {BoardView} view
 * @property {TaskView} task
 * @property {string[]} feedback all feedback texts recorded on the task, oldest first
 *
 * @typedef {object} WriteOpResult
 * @property {BoardView} view
 * @property {TaskView} task
 *
 * @typedef {object} StatusOpResult
 * @property {BoardView} view
 * @property {string|null} ownTaskId the session's active claim, or null
 * @property {string[]} claimable task ids the session may claim now; empty when it already holds a claim
 * @property {string|null} milestoneId echo of the requested milestone filter
 *
 * @typedef {object} RoadmapService
 * @property {(cwd: string) => Promise<string>} projectForCwd
 * @property {(projectId: string, options?: { force?: boolean }) => Promise<BoardView>} refresh
 * @property {(projectId: string) => BoardView} view
 * @property {(projectId: string) => Promise<BoardView>} readView
 * @property {(projectId: string) => string|null} projectRoot
 * @property {() => { projectId: string, repoName: string }[]} listProjects
 * @property {(projectId: string, fn: (view: BoardView) => void) => (() => void)} subscribe
 * @property {(projectId: string, settings: { baseBranch?: string, roadmapPath?: string, verifyCommand?: string,
 *   syncMode?: 'local'|'origin', remoteName?: string }) => Promise<BoardView>} setProjectSettings
 * @property {(op: Caller & { taskId: string }) => Promise<ClaimOpResult>} claim
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} note
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} submit
 * @property {(op: Caller & { taskId: string, text: string, needsHumanInput?: boolean }) => Promise<WriteOpResult>} block
 * @property {(op: Caller & { taskId: string, text?: string }) => Promise<WriteOpResult>} unblock
 * @property {(op: Caller & { milestoneId?: string }) => Promise<StatusOpResult>} status
 * @property {(op: { projectId: string, taskId: string, merged?: { base: string, commit: string, notes?: string[] } }) => Promise<BoardView>} approve
 * @property {(projectId: string, value: { taskId: string, step: string }|null) => BoardView} setIntegrating
 * @property {(op: { projectId: string, taskId: string }) => Promise<{ task: TaskView, project: { commonDir: string, baseBranch: string, verifyCommand: string } }>} integrationTarget
 * @property {(op: { projectId: string, taskId: string, outcome: string, text: string, commit?: string, detail?: string }) => Promise<BoardView>} recordIntegration
 * @property {(op: { projectId: string, taskId: string, text: string }) => Promise<BoardView>} feedback
 * @property {(op: { projectId: string, taskId: string, text?: string }) => Promise<BoardView>} release
 * @property {(op: { projectId: string, taskId: string }) => Promise<BoardView>} reopen
 * @property {(sessionId: string, cause: string) => Promise<number>} releaseSession
 * @property {() => Promise<void>} close
 */
