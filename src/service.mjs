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
 * @typedef {'todo'|'in_progress'|'blocked'|'review'|'done'} Status
 * @typedef {{ id: string, title: string, description: string, doneWhen: string|null, depends: string[],
 *             status: Status, claim: Claim|null, lastSummary: string|null, blockerReason: string|null, timeline: LedgerEvent[],
 *             target: { branch: string, worktree: string|null }|null,
 *             integration: { outcome: string|null, text: string, at: number, commit?: string, detail?: string }|null,
 *             mergeable: boolean }} TaskView
 * @typedef {{ id: string, title: string, description: string, progress: { done: number, total: number },
 *             tasks: TaskView[] }} MilestoneView
 * @typedef {{ code: string, message: string, line?: number }} ViewError
 * @typedef {{ projectId: string, repoName: string, baseBranch: string, roadmapPath: string,
 *             baseCommit: string|null, verifyCommand: string }} ProjectView
 * @typedef {{ v: 1, project: ProjectView, title: string|null, errors: ViewError[], milestones: MilestoneView[],
 *             removedTasks: TaskView[], updatedAt: number, integrating: { taskId: string, step: string }|null }} BoardView
 * @typedef {{ projectId: string, commonDir: string, repoName: string, baseBranch: string, roadmapPath: string,
 *             events: LedgerEvent[], updatedAt: number, sequenceFloor?: number,
 *             checkpoints?: import('./ledger.mjs').Checkpoint[], questions?: Question[], verifyCommand?: string }} ProjectRecord
 * @typedef {import('./questions.mjs').Question} Question
 * @typedef {import('./questions.mjs').QuestionDelivery} QuestionDelivery
 * @typedef {{ projectId: string }} BoardCaller
 * @typedef {{ put: (key: string, value: LedgerEvent) => Promise<void>,
 *             readTask: (projectId: string, taskId: string, through: number) => Promise<LedgerEvent[]> }} ArchiveTable
 * @typedef {{ get: (key: string) => ProjectRecord|undefined, entries: () => IterableIterator<[string, ProjectRecord]>,
 *             put: (key: string, value: ProjectRecord) => Promise<void> }} Table
 * @typedef {typeof import('./git.mjs')} GitModule
 * @typedef {{ parsed: ReturnType<import('./parser.mjs').parseRoadmap>, commit: string|null, missing: boolean, unmerged: string[] }} Telemetry
 * @typedef {{ sessionId: string, cwd: string }} Caller
 * @typedef {{ id: string, projectId: string, taskId: string, type: 'spec'|'plan', author: string, content: string }} Revision
 * @typedef {{ get: (key: string) => Revision|undefined, put: (key: string, value: Revision) => Promise<void> }} RevisionTable
 */

import { randomUUID } from 'node:crypto'
import { fail, RoadmapError } from './errors.mjs'
import * as gitModule from './git.mjs'
import { applyCommand, capEvents, checkpointClaim, findRawClaim, fold } from './ledger.mjs'
import { parseRoadmap, taskIndex } from './parser.mjs'
import { acknowledgeReply, checkReply, newQuestion, updateReply } from './questions.mjs'
import { newProjectRecord, withQuestion } from './store.mjs'

/** SPEC §9: payload version, bumped only on a breaking shape change. */
const VIEW_VERSION = 1

/** CONTRACTS: a task timeline is bounded to its last N events. */
const TIMELINE_LIMIT = 50

// Overlapping service instances using the same table must share write slots.
// This is in-process coordination, not a cross-process storage lock.
/** @type {WeakMap<Table, Map<string, Promise<unknown>>>} */
const tableChains = new WeakMap()

// UUID keys are shared across projects, whose writes run on different chains.
const pendingRevisionIds = new Set()

/**
 * States that hold an active claim (SPEC §5), the ledger's own notion (see
 * `activeClaimOf`): the task is not claimable by anybody, and its session may
 * not claim another task — a submitted task in `review` still belongs to the
 * agent until the human approves it or sends feedback.
 */
const ACTIVE = new Set(['in_progress', 'blocked', 'review'])

/**
 * Text of the `system` release recorded right after a `feedback` that could
 * not be delivered (SPEC §7 step 3). It names the failure so the board shows
 * why the task returned to `todo`, and quotes the feedback so the text is
 * still in the timeline even if the ledger cap later trims the feedback event.
 * @param {string} text the undeliverable feedback
 * @param {string} code delivery failure code
 */
function undeliverableMarker(text, code) {
  return `feedback undeliverable: ${code} (feedback text kept: ${JSON.stringify(text)})`
}

/**
 * The feedback text carried by an undeliverable marker.
 * @param {string} marker @returns {string|null}
 */
function markedFeedback(marker) {
  const match = /^feedback undeliverable: [^(]*\(feedback text kept: ([\s\S]*)\)$/.exec(String(marker ?? ''))
  if (match === null) return null
  try {
    const text = JSON.parse(match[1])
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

/**
 * Text of the SPEC §7 follow-up message delivered to a claimant session.
 * @param {{ id: string, title: string }} task @param {string} text human feedback
 * @returns {string}
 */
export function feedbackMessage(task, text) {
  return `[Roadmap review] Feedback on ${task.id} "${task.title}":\n${text}\nAddress it, then call roadmap_submit again.`
}

/**
 * Text of the follow-up message delivered to the claimant when a human approves its task.
 * @param {{ id: string, title: string }} task
 * @param {{ base: string, commit: string, notes?: string[] }} [merged] the merge, when the board merged the branch
 * @returns {string}
 */
export function approvalMessage(task, merged) {
  const head = `[Roadmap review] Approved ${task.id} "${task.title}": the task is done and your claim is released. Do not change this task further.`
  if (merged === undefined || merged === null) return head
  return [head, `Merged into ${merged.base} as ${String(merged.commit).slice(0, 7)}.`, ...(merged.notes ?? [])].join('\n')
}

/**
 * Every feedback text recorded on one task, oldest first, including texts that
 * a failed delivery carried onto its system release (SPEC §7 step 3: the next
 * claimant receives them). Unknown text shapes are skipped, never thrown on.
 * @param {TaskState|undefined} state
 * @returns {string[]}
 */
export function collectFeedback(state, precedingEvent) {
  /** @type {string[]} */
  const out = []
  const events = Array.isArray(state?.events) ? state.events : []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event?.kind === 'feedback' && typeof event.text === 'string' && event.text.trim()) out.push(event.text)
    if (event?.kind !== 'release' || event.actor !== 'system') continue
    const carried = markedFeedback(event.text)
    if (carried === null || !carried.trim()) continue
    // The marker follows its own feedback event, which already listed the
    // text (the undo-safe copy): list it only when that event is gone.
    const previous = i === 0 ? precedingEvent : events[i - 1]
    const alreadyListed = previous?.kind === 'feedback' && previous.text === carried
    if (!alreadyListed) out.push(carried)
  }
  return out
}

/** Store only the metadata that applyCommand uses to construct a reopen. */
function claimMetadata(claim) {
  if (!claim) return undefined
  const { sessionId, worktree, branch } = claim
  return { sessionId, worktree, branch }
}

/** @returns {ReturnType<import('./parser.mjs').parseRoadmap>} */
function blankRoadmap() {
  return { title: null, milestones: [], errors: [] }
}

/** @param {LedgerEvent[]} events @returns {number} next observable seq */
function lastSeq(events) {
  let max = 0
  for (const event of events) if (Number.isFinite(event?.seq) && event.seq > max) max = event.seq
  return max
}

/** @param {string} code @param {string} message @param {number} [line] @returns {ViewError} */
function viewError(code, message, line) {
  return line === undefined ? { code, message } : { code, message, line }
}

/** @param {string} id */
function isPlainString(id) {
  return typeof id === 'string' && id.trim() !== ''
}

/** A recorded branch, unless it is a detached HEAD marker. @param {unknown} branch */
const ownBranch = branch => (typeof branch === 'string' && branch !== '' && !branch.startsWith('HEAD@') ? branch : null)

/**
 * The branch and worktree a task's work lives on: its claim, or for a task
 * without one (done, released) its last claim, archived or not.
 * @param {TaskState|undefined} state @param {import('./ledger.mjs').Checkpoint|undefined} checkpoint
 */
function targetOf(state, checkpoint) {
  const claimant = state?.lastClaimant ?? null
  const claim = state?.claim ?? (claimant === null ? null : (findRawClaim(state.events, claimant) ?? checkpointClaim(checkpoint, claimant) ?? null))
  const branch = ownBranch(claim?.branch)
  if (branch === null) return null
  return { branch, worktree: typeof claim.worktree === 'string' && claim.worktree !== '' ? claim.worktree : null }
}

/** The last integrate event of a task, as the card shows it. @param {TaskState|undefined} state */
function integrationOf(state) {
  const event = state?.events?.findLast(ev => ev.kind === 'integrate')
  if (event === undefined) return null
  return {
    outcome: event.outcome ?? null,
    text: event.text ?? '',
    at: event.at,
    ...(typeof event.commit === 'string' ? { commit: event.commit } : {}),
    ...(typeof event.detail === 'string' ? { detail: event.detail } : {}),
  }
}

/**
 * Derive a `BoardView` from a parsed roadmap and a project record. The only
 * input for status is `fold(record.events, record.checkpoints)` (SPEC §9).
 * @param {ReturnType<import('./parser.mjs').parseRoadmap>} parsed
 * @param {ProjectRecord} record
 * @returns {BoardView}
 */
function deriveView(parsed, record) {
  const states = fold(record.events, record.checkpoints)
  const index = taskIndex(parsed)

  /** @param {{ id: string, title: string, description: string, doneWhen?: string|null, depends?: string[] }} task */
  const taskView = (task) => {
    const state = states.get(task.id)
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      doneWhen: task.doneWhen ?? null,
      depends: [...(task.depends ?? [])],
      status: state?.status ?? 'todo',
      claim: state?.claim ? { ...state.claim } : null,
      lastSummary: state?.lastSummary ?? null,
      blockerReason: state?.status === 'blocked' ? state.blockerReason ?? null : null,
      timeline: (state?.events ?? []).slice(-TIMELINE_LIMIT),
      target: targetOf(state, record.checkpoints?.find(entry => entry.taskId === task.id)),
      integration: integrationOf(state),
      mergeable: false,
    }
  }

  /** @type {MilestoneView[]} */
  const milestones = parsed.milestones.map((milestone) => {
    const tasks = milestone.tasks.map(taskView)
    return {
      id: milestone.id,
      title: milestone.title,
      description: milestone.description,
      progress: { done: tasks.filter((task) => task.status === 'done').length, total: tasks.length },
      tasks,
    }
  })

  /** @type {ViewError[]} */
  // A `duplicate-id` keeps its `id` so readers (feedback reconciliation) never match message text.
  const errors = parsed.errors.map((error) => (error.id === undefined
    ? viewError(error.code, error.message, error.line)
    : { ...viewError(error.code, error.message, error.line), id: error.id }))
  /** @type {TaskView[]} */
  const removedTasks = []
  for (const taskId of [...states.keys()].filter((id) => !index.has(id)).sort()) {
    const state = states.get(taskId)
    errors.push(viewError(
      'orphan-state',
      `Task ${taskId} is no longer in ${record.roadmapPath}; its ${state?.status ?? 'todo'} status and timeline are kept under removed tasks.`,
    ))
    removedTasks.push({
      id: taskId,
      title: taskId,
      description: '',
      doneWhen: null,
      depends: [],
      status: state?.status ?? 'todo',
      claim: state?.claim ? { ...state.claim } : null,
      lastSummary: state?.lastSummary ?? null,
      blockerReason: state?.status === 'blocked' ? state.blockerReason ?? null : null,
      timeline: (state?.events ?? []).slice(-TIMELINE_LIMIT),
      target: targetOf(state, record.checkpoints?.find(entry => entry.taskId === taskId)),
      integration: integrationOf(state),
      mergeable: false,
    })
  }

  return {
    v: VIEW_VERSION,
    project: {
      projectId: record.projectId,
      repoName: record.repoName,
      baseBranch: record.baseBranch,
      roadmapPath: record.roadmapPath,
      baseCommit: null,
      verifyCommand: record.verifyCommand ?? '',
    },
    title: parsed.title,
    errors,
    milestones,
    removedTasks,
    updatedAt: record.updatedAt,
    integrating: null,
  }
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
 * @param {RevisionTable} [options.revisions]
 * @param {QuestionDelivery} [options.questionDelivery]
 * @param {{ info?: Function, warn?: Function }} [options.logger]
 * @returns {RoadmapService}
 */
export function createRoadmapService({
  table,
  archives,
  revisions,
  config,
  git = gitModule,
  now = Date.now,
  sessionExists,
  deliverFeedback,
  questionDelivery,
  logger,
} = {}) {
  if (table === undefined || table === null) throw new TypeError('dsh-roadmap-board: createRoadmapService needs a table')
  if (config === undefined || config === null) throw new TypeError('dsh-roadmap-board: createRoadmapService needs a config')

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
   */
  /** @type {Map<string, LiveState>} */
  const live = new Map()
  const chains = tableChains.get(table) ?? new Map()
  tableChains.set(table, chains)

  /** @param {string} projectId @returns {LiveState} */
  function liveOf(projectId) {
    let state = live.get(projectId)
    if (state === undefined) {
      state = { view: emptyView(config.baseBranch, config.roadmapPath), subscribers: new Set(), headChecked: false, lastHeadCheck: -Infinity, integrating: null }
      live.set(projectId, state)
    }
    return state
  }

  /** Refuse a human change to a task while the integrator merges it (M8.1). @param {string} projectId @param {string} taskId */
  function assertNotIntegrating(projectId, taskId) {
    if (live.get(projectId)?.integrating?.taskId === taskId) {
      throw fail('integration-running', `Task ${taskId} is being merged; wait for it to finish.`)
    }
  }

  /** @param {string} baseBranch @param {string} roadmapPath @returns {BoardView} */
  function emptyView(baseBranch, roadmapPath) {
    return {
      v: VIEW_VERSION,
      project: { projectId: '', repoName: '', baseBranch, roadmapPath, baseCommit: null, verifyCommand: '' },
      title: null,
      errors: [],
      milestones: [],
      removedTasks: [],
      updatedAt: 0,
      integrating: null,
    }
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
    const shown = { ...view, integrating: state.integrating ?? null }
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

  /**
   * Read the base-branch roadmap. A missing branch/file is a state of the
   * board (`roadmap-missing`), never an exception (CONTRACTS).
   * @param {ProjectRecord} record @returns {Promise<Telemetry>}
   */
  async function readRoadmap(record) {
    let unmerged = []
    if (typeof git.unmergedBranches === 'function') {
      try {
        unmerged = await git.unmergedBranches(record.commonDir, record.baseBranch, gitOptions)
      } catch (error) {
        logger?.warn?.(`roadmap-board: cannot list unmerged branches: ${String(error?.message ?? error)}`)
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
    const view = deriveView(telemetry.parsed, record)
    view.project.baseCommit = telemetry.commit
    const unmerged = new Set(telemetry.unmerged ?? [])
    for (const task of [...view.milestones.flatMap(milestone => milestone.tasks), ...view.removedTasks]) {
      task.mergeable = task.status === 'done' && task.target !== null && task.target.branch !== record.baseBranch && unmerged.has(task.target.branch)
    }
    if (telemetry.missing) {
      view.errors.unshift(viewError('roadmap-missing', `No ${record.roadmapPath} on branch ${record.baseBranch}.`))
      view.milestones = []
    }
    return view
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
   * @param {string} projectId @param {LedgerEvent[]} appended @param {Telemetry} telemetry
   * @returns {Promise<BoardView>}
   */
  async function persist(projectId, appended, telemetry) {
    const current = requireRecord(projectId)
    const events = [...current.events, ...appended]
    const checkpoints = new Map((current.checkpoints ?? []).map(entry => [entry.taskId, entry]))
    if (archive) {
      for (const [taskId, state] of fold(events, current.checkpoints)) {
        // Active tasks keep their full history; only a completed task is compacted.
        if (state.status !== 'done' || state.events.length <= TIMELINE_LIMIT) continue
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
    return publish(projectId, viewOf(next, telemetry))
  }

  /**
   * Validate `commands` in order against the current ledger, then record them.
   * It runs inside a write slot of its own; nothing else may write meanwhile.
   * @param {string} projectId
   * @param {{ kind: string, taskId: string, actor: string, sessionId?: string, worktree?: string,
   *           branch?: string, text?: string }[]} commands
   * @returns {Promise<BoardView>}
   */
  function commit(projectId, commands, beforePersist) {
    return serialize(projectId, async () => {
      const record = requireRecord(projectId)
      const telemetry = await readRoadmap(record)
      const index = taskIndex(telemetry.parsed)
      const events = Array.isArray(record.events) ? record.events : []
      // A task removed from ROADMAP.md but still held in the ledger may only be
      // released (by a human or the system) so its claim never pins a session.
      const known = new Set([...events.map((event) => event.taskId), ...(record.checkpoints ?? []).map((entry) => entry.taskId)])
      const ctx = {
        ...ledgerContext(record),
        taskExists: (taskId) => index.has(taskId),
        dependsOf: (taskId) => index.get(taskId)?.depends ?? [],
        sessionExists: typeof sessionExists === 'function' ? sessionExists : undefined,
      }
      const ctxFor = (command) => command.kind === 'release' && !index.has(command.taskId) && known.has(command.taskId)
        ? { ...ctx, taskExists: () => true }
        : ctx
      const at = now()
      /** @type {LedgerEvent[]} */
      const appended = []
      for (const command of commands) {
        const candidateEvents = [...events, ...appended]
        let context = ctxFor(command)
        const event = applyCommand(candidateEvents, { ...command, at }, context)
        if (event.kind === 'reopen' && event.sessionId && archive?.readTask) {
          const checkpoint = record.checkpoints?.find(entry => entry.taskId === event.taskId)
          const state = fold(candidateEvents, record.checkpoints).get(event.taskId)
          // A hand-written ledger can legally fold a reopen to a different session.
          // Its raw claim may be archived but not be the checkpoint's cached one.
          if (checkpoint && !findRawClaim(state.events, event.sessionId) && !checkpointClaim(checkpoint, event.sessionId)) {
            const prefix = await archive.readTask(projectId, event.taskId, checkpoint.seq)
            context = { ...context, reopenClaim: findRawClaim(prefix, event.sessionId) }
            appended.push(applyCommand(candidateEvents, { ...command, at }, context))
            continue
          }
        }
        appended.push(event)
      }
      await beforePersist?.(record)
      return persist(projectId, appended, telemetry)
    })
  }

  /**
   * Probe the caller's worktree for the claim record (SPEC §6). A git failure
   * degrades to null fields instead of failing the call.
   * @param {string} cwd @returns {Promise<{ worktree: string|null, branch: string|null }>}
   */
  async function probeCaller(cwd) {
    /** @type {string|null} */
    let worktree = null
    /** @type {string|null} */
    let branch = null
    try {
      const project = await git.resolveProject(cwd, gitOptions)
      if (typeof project?.toplevel === 'string' && project.toplevel !== '') worktree = project.toplevel
      branch = await git.currentBranch(cwd, gitOptions)
    } catch (error) {
      logger?.warn?.(`roadmap-board: cannot probe caller ${cwd}: ${String(error?.message ?? error)}`)
    }
    return { worktree: typeof branch === 'string' ? worktree : null, branch: typeof branch === 'string' ? branch : null }
  }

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
        const record = newProjectRecord({
          projectId: project.projectId,
          commonDir: project.commonDir,
          repoName: project.repoName,
          baseBranch: config.baseBranch,
          roadmapPath: config.roadmapPath,
        }, now())
        await table.put(record.projectId, record)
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

    return publish(projectId, viewOf(record, await readRoadmap(record)))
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

  /**
   * Task ids the session may claim now: `todo` tasks with every dependency
   * `done` (SPEC §5). Empty when the session already holds an active claim.
   * @param {BoardView} view @param {string} sessionId @returns {string[]}
   */
  function claimableOf(view, sessionId) {
    /** @type {Map<string, Status>} */
    const status = new Map()
    for (const milestone of view.milestones) for (const task of milestone.tasks) status.set(task.id, task.status)
    const busy = ownTaskOf(view, sessionId) !== null
    /** @type {string[]} */
    const out = []
    if (busy) return out
    for (const milestone of view.milestones) {
      for (const task of milestone.tasks) {
        if (task.status !== 'todo') continue
        if (task.depends.every((dep) => status.get(dep) === 'done')) out.push(task.id)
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
   * One agent write (note/submit/block/unblock).
   * @param {Caller & { taskId?: string, text?: string }} op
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

  /** @param {ProjectRecord} record @param {Question} question */
  async function saveQuestion(record, question) {
    await table.put(record.projectId, withQuestion(record, question))
    return question
  }

  const answering = new Set()
  let closed = false

  /** @param {BoardCaller} op @param {string} questionId
   * @param {{ reconcile: true } | { retry: true } | { retry: false, text: unknown }} request */
  async function answerQuestion(op, questionId, request) {
    if (closed) throw new RoadmapError('unavailable', 'The roadmap host is closing.', 503)
    const pending = serialize(op.projectId, async () => {
      const record = requireRecord(op.projectId)
      const question = record.questions?.find(item => item.id === questionId)
      if (!question) throw new RoadmapError('unknown-question', 'Question not found in this project.', 404)
      const persist = next => saveQuestion(record, next)
      return structuredClone(await ('reconcile' in request
        ? checkReply(question, persist, questionDelivery)
        : updateReply(question, request, persist, questionDelivery)))
    })
    answering.add(pending)
    try {
      return await pending
    } finally {
      answering.delete(pending)
    }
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
      return { ...viewOf(record, telemetry), feedbackMarkers: telemetry.missing ? [] : [...(telemetry.parsed.feedbackMarkers ?? [])] }
    },

    listProjects() {
      /** @type {{ projectId: string, repoName: string }[]} */
      const out = []
      for (const [projectId, record] of table.entries()) out.push({ projectId, repoName: record?.repoName ?? projectId })
      return out
    },

    subscribe(projectId, fn) {
      if (typeof fn !== 'function') throw new TypeError('dsh-roadmap-board: subscribe needs a function')
      if (table.get(projectId) === undefined) throw fail('unknown-project', `unknown project: ${String(projectId)}`)
      const state = liveOf(projectId)
      state.subscribers.add(fn)
      // SPEC §3: while a board is open, check the base-branch head every
      // pollIntervalMs (refresh itself is throttled and publishes on change).
      if (state.watch === undefined || state.watch === null) {
        state.watch = setInterval(() => {
          api.refresh(projectId).catch((error) => logger?.warn?.(`roadmap-board: head check failed for ${projectId}: ${String(error?.message ?? error)}`))
        }, config.pollIntervalMs)
        state.watch.unref?.()
      }
      return () => {
        state.subscribers.delete(fn)
        if (state.subscribers.size === 0 && state.watch) {
          clearInterval(state.watch)
          state.watch = null
        }
      }
    },

    /**
     * @param {string} projectId
     * @param {{ baseBranch?: string, roadmapPath?: string, verifyCommand?: string }} [settings]
     */
    async setProjectSettings(projectId, settings = {}) {
      requireRecord(projectId)
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        /** @type {ProjectRecord} */
        const next = { ...record, updatedAt: now() }
        if (settings.baseBranch !== undefined) {
          const branch = settings.baseBranch
          if (typeof branch !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('/') || branch.startsWith('-') || branch.endsWith('/')) {
            throw new TypeError(`dsh-roadmap-board: invalid baseBranch: ${JSON.stringify(branch)}`)
          }
          next.baseBranch = branch
        }
        if (settings.roadmapPath !== undefined) {
          const roadmapPath = typeof settings.roadmapPath === 'string' ? settings.roadmapPath.trim() : ''
          if (!roadmapPath || roadmapPath.startsWith('-') || roadmapPath.startsWith('/')) {
            throw new TypeError(`dsh-roadmap-board: invalid roadmapPath: ${JSON.stringify(settings.roadmapPath)}`)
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
        await table.put(projectId, next)
        const state = liveOf(projectId)
        state.headChecked = false
        return publish(projectId, viewOf(next, await readRoadmap(next)))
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
      const next = await commit(projectId, [command], async record => {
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
      // The re-read *is* the board content for a read-only call: publish it so
      // an open board picks up a moved base branch, which is one notification.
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

    /** @param {Caller} op @param {{ type: unknown, content: unknown }} input @returns {Promise<Revision>} */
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
        if (revisions === undefined) throw new RoadmapError('unavailable', 'Revision storage is unavailable.', 503)
        const id = randomUUID()
        if (pendingRevisionIds.has(id) || revisions.get(id) !== undefined) {
          throw new RoadmapError('revision-id-collision', 'Could not allocate a unique revision ID.', 500)
        }
        /** @type {Revision} */
        const row = { id, projectId, taskId, type, author: sessionId, content }
        pendingRevisionIds.add(id)
        try {
          await revisions.put(id, row)
          return structuredClone(row)
        } finally {
          pendingRevisionIds.delete(id)
        }
      })
    },

    /** @param {{ projectId: string, revisionId: string }} query @returns {Revision} */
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

    async askQuestion(op, { text }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      const projectId = await projectForCwd(op.cwd)
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const view = viewOf(record, await readRoadmap(record))
        const taskId = ownTaskOf(view, sessionId)
        if (taskId === null) throw fail('not-claim-holder', 'An active task claim is required to ask a question.')
        return structuredClone(await saveQuestion(record, newQuestion(taskId, sessionId, text, now())))
      })
    },

    async acknowledgeQuestion(op, { taskId, questionId, text }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      const projectId = await projectForCwd(op.cwd)
      // A follow-up may start the agent before its delivered status is saved.
      // Queue behind delivery and read the latest question only inside the lock.
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const question = record.questions?.find(item => item.id === questionId)
        if (!question) throw new RoadmapError('unknown-question', 'Question not found in this project.', 404)
        if (question.sessionId !== sessionId) throw fail('not-claim-holder', 'Only the originating session can acknowledge this reply.')
        if (question.taskId !== taskId) throw new RoadmapError('question-task-mismatch', 'The question does not belong to this task.', 409)
        const view = viewOf(record, await readRoadmap(record))
        if (ownTaskOf(view, sessionId) !== taskId) throw fail('not-claim-holder', 'The originating session must still hold the task claim.')
        const next = acknowledgeReply(question, text, now)
        if (next !== question) await saveQuestion(record, next)
        return structuredClone(next)
      })
    },

    listQuestions({ projectId }) {
      return structuredClone(requireRecord(projectId).questions ?? [])
    },

    replyQuestion(op, { questionId, text }) {
      return answerQuestion(op, questionId, { retry: false, text })
    },

    retryQuestion(op, { questionId }) {
      return answerQuestion(op, questionId, { retry: true })
    },

    reconcileQuestion(op, { questionId }) {
      return answerQuestion(op, questionId, { reconcile: true })
    },

    // ── human ops (board) ─────────────────────────────────────────────────
    async approve({ projectId, taskId, merged }) {
      const record = requireRecord(projectId)
      const id = String(taskId ?? '')
      // Approval clears the claim, so read the claimant before committing.
      const claimant = fold(record.events ?? [], record.checkpoints).get(id)?.claim?.sessionId ?? null
      const view = await commit(projectId, [{ kind: 'approve', taskId: id, actor: 'human' }])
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

    /** The task and project facts an integration needs, read now. */
    async integrationTarget({ projectId, taskId }) {
      const record = requireRecord(projectId)
      const view = await refresh(projectId, { force: true })
      const { task } = findTask(view, String(taskId ?? ''))
      return { task, project: { commonDir: record.commonDir, baseBranch: record.baseBranch, verifyCommand: record.verifyCommand ?? '' } }
    },

    /**
     * Record one integration attempt on the task's timeline. The parameter is
     * renamed so it does not shadow the service's `commit` function.
     */
    recordIntegration({ projectId, taskId, outcome, text, commit: mergeCommit, detail }) {
      return commit(projectId, [{
        kind: 'integrate', taskId: String(taskId ?? ''), actor: 'human', outcome, text,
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
      closed = true
      for (const state of live.values()) {
        state.subscribers.clear()
        if (state.watch) clearInterval(state.watch)
        state.watch = null
      }
      live.clear()
      // Outstanding slots retire themselves; closing one service must not
      // unlock another service's writes on the shared table.
      await Promise.allSettled(answering)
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

  return api
}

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
 * @property {() => { projectId: string, repoName: string }[]} listProjects
 * @property {(projectId: string, fn: (view: BoardView) => void) => (() => void)} subscribe
 * @property {(projectId: string, settings: { baseBranch?: string, roadmapPath?: string, verifyCommand?: string }) => Promise<BoardView>} setProjectSettings
 * @property {(op: Caller & { taskId: string }) => Promise<ClaimOpResult>} claim
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} note
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} submit
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} block
 * @property {(op: Caller & { taskId: string, text?: string }) => Promise<WriteOpResult>} unblock
 * @property {(op: Caller & { milestoneId?: string }) => Promise<StatusOpResult>} status
 * @property {(op: Caller, input: { type: unknown, content: unknown }) => Promise<Revision>} submitRevision
 * @property {(query: { projectId: string, revisionId: string }) => Revision} getRevision
 * @property {(op: Caller, input: { text: string }) => Promise<Question>} askQuestion
 * @property {(op: Caller, input: { taskId: string, questionId: string, text: string }) => Promise<Question>} acknowledgeQuestion
 * @property {(op: BoardCaller) => Question[]} listQuestions
 * @property {(op: BoardCaller, input: { questionId: string, text: string }) => Promise<Question>} replyQuestion
 * @property {(op: BoardCaller, input: { questionId: string }) => Promise<Question>} retryQuestion
 * @property {(op: BoardCaller, input: { questionId: string }) => Promise<Question>} reconcileQuestion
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
