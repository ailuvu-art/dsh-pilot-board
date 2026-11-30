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
 *             status: Status, claim: Claim|null, chatSessionIds: string[], lastSummary: string|null,
 *             blockerReason: string|null, needsHumanInput: boolean, timeline: LedgerEvent[],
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
 * @typedef {import('../features/questions/model.mjs').Question} Question
 * @typedef {import('../features/questions/model.mjs').QuestionDelivery} QuestionDelivery
 * @typedef {{ projectId: string }} BoardCaller
 * @typedef {{ put: (key: string, value: LedgerEvent) => Promise<void>,
 *             readTask: (projectId: string, taskId: string, through: number) => Promise<LedgerEvent[]> }} ArchiveTable
 * @typedef {{ get: (key: string) => ProjectRecord|undefined, entries: () => IterableIterator<[string, ProjectRecord]>,
 *             put: (key: string, value: ProjectRecord) => Promise<void> }} Table
 * @typedef {typeof import('./git.mjs')} GitModule
 * @typedef {{ parsed: ReturnType<import('./parser.mjs').parseRoadmap>, commit: string|null, missing: boolean, unmerged: string[] }} Telemetry
 * @typedef {{ sessionId: string, cwd: string }} Caller
 * @typedef {{ id: string, projectId: string, taskId: string, type: 'spec'|'plan', author: string, content: string }} Revision
 * Since M3.3 a stored row also has `number` (v1, v2 … per task and type) and `at`; M3.1 rows lack both.
 * @typedef {Revision & { number?: number, at?: number }} StoredRevision
 * @typedef {{ get: (key: string) => StoredRevision|undefined, entries: () => Iterable<[string, StoredRevision]>,
 *             put: (key: string, value: StoredRevision) => Promise<void> }} RevisionTable
 * @typedef {'approve'|'request-changes'} DecisionKind
 * @typedef {{ version: number, decision: DecisionKind, reason: string|null, actor: string, at: number }} DecisionEntry
 * @typedef {{ revisionId: string, projectId: string, taskId: string, entries: DecisionEntry[] }} DecisionRow
 * @typedef {{ revisionId: string, projectId: string, taskId: string, version: number,
 *             current: DecisionEntry|null, history: DecisionEntry[] }} DecisionView
 * @typedef {{ get: (key: string) => DecisionRow|undefined, put: (key: string, value: DecisionRow) => Promise<void> }} DecisionTable
 * @typedef {'html'|'mermaid'} ArtifactKind
 * @typedef {{ id: string, projectId: string, taskId: string, revisionId: string, kind: ArtifactKind, title: string,
 *             content: string, author: string, at: number }} Artifact
 * @typedef {Omit<Artifact, 'content'> & { length: number }} ArtifactSummary
 * @typedef {{ id: string, projectId: string, taskId: string, revisionId: string, artifactId: string|null,
 *             text: string, actor: string, at: number }} RevisionFeedback
 * @typedef {{ get: (key: string) => any, entries: () => Iterable<[string, any]>, put: (key: string, value: any) => Promise<void> }} RowTable
 * @typedef {Omit<StoredRevision, 'content'> & { version: number, length: number, decision: DecisionView|null,
 *             artifacts: ArtifactSummary[], feedback: RevisionFeedback[] }} RevisionSummary
 */

import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { fail, RoadmapError } from './errors.mjs'
import * as gitModule from './git.mjs'
import { applyCommand, capEvents, checkpointClaim, findRawClaim, fold } from './ledger.mjs'
import { parseRoadmap, taskIndex } from './parser.mjs'
import { acknowledgeReply, checkReply, newQuestion, updateReply } from '../features/questions/model.mjs'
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

/** Bind consent to the displayed action, checkout and project configuration. */
function integrationToken(record, task, state) {
  if (!task.target || task.target.branch === record.baseBranch || !['review', 'done'].includes(task.status)) return null
  const facts = [record.projectId, record.commonDir, record.baseBranch, record.verifyCommand ?? '', record.roadmapPath, task.id,
    task.status, task.title, task.target.branch, task.target.worktree, state?.claim?.at ?? null,
    state?.events?.findLast(event => ['claim', 'reopen', 'submit', 'approve'].includes(event.kind))?.seq ?? null]
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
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

/** Default first: the active owner, then distinct owners by most recent claim. */
function chatLinksOf(state) {
  const links = state?.chatSessionIds ?? []
  const active = ACTIVE.has(state?.status) ? state?.claim?.sessionId : null
  return isPlainString(active) ? [active, ...links.filter(id => id !== active)] : [...links]
}

/**
 * True only while the task is blocked by a block its owner explicitly marked as
 * waiting for a human decision. Never inferred from the reason text.
 * @param {TaskState|undefined} state @returns {boolean}
 */
function needsHumanInputOf(state) {
  return state?.status === 'blocked' && state.needsHumanInput === true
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
      chatSessionIds: chatLinksOf(state),
      lastSummary: state?.lastSummary ?? null,
      blockerReason: state?.status === 'blocked' ? state.blockerReason ?? null : null,
      needsHumanInput: needsHumanInputOf(state),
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
      chatSessionIds: chatLinksOf(state),
      lastSummary: state?.lastSummary ?? null,
      blockerReason: state?.status === 'blocked' ? state.blockerReason ?? null : null,
      needsHumanInput: needsHumanInputOf(state),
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
 * @param {DecisionTable} [options.decisions] M3.2 decision rows, keyed by revision ID
 * @param {RowTable} [options.artifacts] M4.1 artifact rows, keyed by artifact ID
 * @param {RowTable} [options.revisionFeedback] M4.1 revision feedback rows, keyed by feedback ID
 * @param {QuestionDelivery} [options.questionDelivery]
 * @param {{ info?: Function, warn?: Function }} [options.logger]
 * @returns {RoadmapService}
 */
export function createRoadmapService({
  table,
  archives,
  revisions,
  decisions,
  artifacts,
  revisionFeedback,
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
    const shown = { ...view, viewRevision: (state.view?.viewRevision ?? 0) + 1, integrating: state.integrating ?? null }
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
    const states = fold(record.events, record.checkpoints)
    for (const task of [...view.milestones.flatMap(milestone => milestone.tasks), ...view.removedTasks]) {
      const token = integrationToken(record, task, states.get(task.id))
      if (token !== null) task.integrationToken = token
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
      const at = now()
      /** @type {LedgerEvent[]} */
      const appended = []
      for (const command of commands) {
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

  /** @param {ProjectRecord} record @param {Question} question */
  async function saveQuestion(record, question) {
    await table.put(record.projectId, withQuestion(record, question))
    return question
  }

  const answering = new Set()
  let closed = false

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

  /** Republish the shown view of a project, so open boards re-read their lists. @param {string} projectId */
  function republishShown(projectId) {
    // Only a view of this project: a placeholder would blank the board.
    const shown = live.get(projectId)?.view
    if (shown?.project?.projectId === projectId) publish(projectId, shown)
  }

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
        const merging = liveOf(projectId).integrating
        if (merging) assertNotIntegrating(projectId, merging.taskId)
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
    async approve({ projectId, taskId, merged, directOnly = false }) {
      const record = requireRecord(projectId)
      const id = String(taskId ?? '')
      // Approval clears the claim, so read the claimant before committing.
      const claimant = fold(record.events ?? [], record.checkpoints).get(id)?.claim?.sessionId ?? null
      const view = await commit(projectId, [{ kind: 'approve', taskId: id, actor: 'human', mergedCommit: merged?.commit }], latest => {
        if (merged !== undefined) return
        assertNotIntegrating(projectId, id)
        if (directOnly) {
          const state = fold(latest.events, latest.checkpoints).get(id)
          const target = targetOf(state, latest.checkpoints?.find(entry => entry.taskId === id))
          if (target && target.branch !== latest.baseBranch) throw fail('integration-confirmation-required', 'Open the merge confirmation again before approving this branch.')
        }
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
    reserveIntegration({ projectId, taskId, mode, confirmation, unavailable }) {
      return serialize(projectId, async () => {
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
 * @property {(projectId: string) => string|null} projectRoot
 * @property {() => { projectId: string, repoName: string }[]} listProjects
 * @property {(projectId: string, fn: (view: BoardView) => void) => (() => void)} subscribe
 * @property {(projectId: string, settings: { baseBranch?: string, roadmapPath?: string, verifyCommand?: string }) => Promise<BoardView>} setProjectSettings
 * @property {(op: Caller & { taskId: string }) => Promise<ClaimOpResult>} claim
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} note
 * @property {(op: Caller & { taskId: string, text: string }) => Promise<WriteOpResult>} submit
 * @property {(op: Caller & { taskId: string, text: string, needsHumanInput?: boolean }) => Promise<WriteOpResult>} block
 * @property {(op: Caller & { taskId: string, text?: string }) => Promise<WriteOpResult>} unblock
 * @property {(op: Caller & { milestoneId?: string }) => Promise<StatusOpResult>} status
 * @property {(op: Caller, input: { type: unknown, content: unknown }) => Promise<Revision>} submitRevision
 * @property {(query: { projectId: string, revisionId: string }) => Revision} getRevision
 * @property {(query: { projectId: string, taskId?: string }) => { revisions: RevisionSummary[] }} listRevisions
 * @property {(query: { projectId: string, revisionId: string }) => DecisionView} getDecision
 * @property {(input: { projectId: string, revisionId: string, decision: unknown, reason?: unknown, expectedVersion: unknown }, actor?: string) => Promise<DecisionView>} decideRevision
 * @property {(op: Caller, input: { revisionId: unknown, kind: unknown, title: unknown, content: unknown }) => Promise<Artifact>} attachArtifact
 * @property {(query: { projectId: string, artifactId: string }) => Artifact} getArtifact
 * @property {(query: { projectId: string, revisionId: string }) => { feedback: RevisionFeedback[] }} listRevisionFeedback
 * @property {(input: { projectId: string, revisionId: string, artifactId?: unknown, text: unknown }, actor?: string) => Promise<RevisionFeedback>} addRevisionFeedback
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
