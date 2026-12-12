/**
 * BoardView derivation (SPEC §9; docs/features/roadmap-store.md §1.3, §2.5).
 * Pure: a parsed roadmap (from `ROADMAP.md` or a stored `RoadmapDoc`) plus a
 * project record and its folded ledger make the view; nothing here reads git
 * or storage. Split out of `src/core/service.mjs`, which keeps thin wrappers.
 *
 * @typedef {import('./service.mjs').ProjectRecord} ProjectRecord
 * @typedef {import('./service.mjs').BoardView} BoardView
 * @typedef {import('./service.mjs').TaskView} TaskView
 * @typedef {import('./service.mjs').MilestoneView} MilestoneView
 * @typedef {import('./service.mjs').ViewError} ViewError
 * @typedef {import('./ledger.mjs').TaskState} TaskState
 * @typedef {import('./ledger.mjs').LedgerEvent} LedgerEvent
 */

import { createHash } from 'node:crypto'
import { dropView } from './dropped.mjs'
import { checkpointClaim, findRawClaim, fold } from './ledger.mjs'
import { taskIndex } from './parser.mjs'
import { remoteNameOf, syncModeOf } from './sync-settings.mjs'

/** SPEC §9: payload version, bumped only on a breaking shape change. */
export const VIEW_VERSION = 1

/** CONTRACTS: a task timeline is bounded to its last N events. */
export const TIMELINE_LIMIT = 50

/** Synthetic session prefix used when hydrating cross-machine task events. */
export const SYNCED_SESSION_PREFIX = 'synced:'

/**
 * States that hold an active claim (SPEC §5), the ledger's own notion (see
 * `activeClaimOf`): the task is not claimable by anybody, and its session may
 * not claim another task.
 */
export const ACTIVE = new Set(['in_progress', 'blocked', 'review'])

/** @returns {ReturnType<import('./parser.mjs').parseRoadmap>} */
export function blankRoadmap() {
  return { title: null, milestones: [], errors: [] }
}

/** @param {LedgerEvent[]} events @returns {number} next observable seq */
export function lastSeq(events) {
  let max = 0
  for (const event of events) if (Number.isFinite(event?.seq) && event.seq > max) max = event.seq
  return max
}

/** @param {string} code @param {string} message @param {number} [line] @returns {ViewError} */
export function viewError(code, message, line) {
  return line === undefined ? { code, message } : { code, message, line }
}

/** @param {string} id */
export function isPlainString(id) {
  return typeof id === 'string' && id.trim() !== ''
}

/** A recorded branch, unless it is a detached HEAD marker. @param {unknown} branch */
const ownBranch = branch => (typeof branch === 'string' && branch !== '' && !branch.startsWith('HEAD@') ? branch : null)

/**
 * The branch and worktree a task's work lives on: its claim, or for a task
 * without one (done, released) its last claim, archived or not.
 * @param {TaskState|undefined} state @param {import('./ledger.mjs').Checkpoint|undefined} checkpoint
 */
export function targetOf(state, checkpoint) {
  const claimant = state?.lastClaimant ?? null
  const claim = state?.claim ?? (claimant === null ? null : (findRawClaim(state.events, claimant) ?? checkpointClaim(checkpoint, claimant) ?? null))
  const branch = ownBranch(claim?.branch)
  if (branch === null) return null
  return {
    branch,
    worktree: typeof claim.worktree === 'string' && claim.worktree !== '' ? claim.worktree : null,
    // The claim came from a repository bundle, not from a session on this machine.
    ...(state?.synced === true ? { synced: true } : {}),
  }
}

/** The visible claim: a synthetic cross-machine claim is not a session this board can open. */
function claimOf(state) {
  const claim = state?.claim
  if (!claim || typeof claim.sessionId !== 'string' || claim.sessionId.startsWith(SYNCED_SESSION_PREFIX)) return null
  return { ...claim }
}

/** Bind consent to the displayed action, checkout and project configuration. */
export function integrationToken(record, task, state) {
  if (!task.target || task.target.branch === record.baseBranch || !['review', 'done'].includes(task.status)) return null
  // The sync mode and remote are part of what the human confirms (origin mode
  // names the remote and its host): a settings change needs a fresh confirmation.
  const facts = [record.projectId, record.commonDir, record.baseBranch, record.verifyCommand ?? '', record.roadmapPath,
    syncModeOf(record), remoteNameOf(record), task.id,
    task.status, task.title, task.target.branch, task.target.worktree, state?.claim?.at ?? null,
    state?.events?.findLast(event => ['claim', 'reopen', 'submit', 'approve'].includes(event.kind))?.seq ?? null]
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
}

/** The last integrate event of a task, as the card shows it. @param {TaskState|undefined} state */
export function integrationOf(state) {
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
export function chatLinksOf(state) {
  const real = id => isPlainString(id) && !id.startsWith(SYNCED_SESSION_PREFIX)
  const links = (state?.chatSessionIds ?? []).filter(real)
  const active = ACTIVE.has(state?.status) ? state?.claim?.sessionId : null
  return real(active) ? [active, ...links.filter(id => id !== active)] : links
}

/**
 * True only while the task is blocked by a block its owner explicitly marked as
 * waiting for a human decision. Never inferred from the reason text.
 * @param {TaskState|undefined} state @returns {boolean}
 */
export function needsHumanInputOf(state) {
  return state?.status === 'blocked' && state.needsHumanInput === true
}

/** The source a project reads its roadmap from. @param {ProjectRecord} record @returns {'git'|'db'} */
export const sourceOf = record => (record?.roadmapSource === 'db' ? 'db' : 'git')

/** An empty board view before the project record is read. */
export function emptyView(baseBranch, roadmapPath) {
  return {
    v: VIEW_VERSION,
    project: { projectId: '', repoName: '', baseBranch, roadmapPath, baseCommit: null, verifyCommand: '', roadmapSource: 'git', roadmapVersion: null, configVersion: 1 },
    title: null,
    errors: [],
    milestones: [],
    removedTasks: [],
    updatedAt: 0,
    integrating: null,
  }
}

/**
 * Derive a `BoardView` from a parsed roadmap and a project record. The only
 * input for status is `fold(record.events, record.checkpoints)` (SPEC §9).
 * @param {ReturnType<import('./parser.mjs').parseRoadmap>} parsed
 * @param {ProjectRecord} record
 * @param {{ states?: Map<string, TaskState>, roadmapVersion?: number|null, docUpdatedAt?: number|null }} [options]
 * @returns {BoardView}
 */
export function deriveView(parsed, record, { states = fold(record.events, record.checkpoints), roadmapVersion = null, docUpdatedAt = null } = {}) {
  const index = taskIndex(parsed)

  /** @param {string} id @param {{ title: string, description: string, doneWhen?: string|null, depends?: string[] }} task @returns {TaskView} */
  const taskView = (id, task) => {
    const state = states.get(id)
    return {
      id,
      title: task.title,
      description: task.description,
      doneWhen: task.doneWhen ?? null,
      depends: [...(task.depends ?? [])],
      status: state?.status ?? 'todo',
      claim: claimOf(state),
      chatSessionIds: chatLinksOf(state),
      lastSummary: state?.lastSummary ?? null,
      blockerReason: state?.status === 'blocked' ? state.blockerReason ?? null : null,
      needsHumanInput: needsHumanInputOf(state),
      timeline: (state?.events ?? []).slice(-TIMELINE_LIMIT),
      target: targetOf(state, record.checkpoints?.find(entry => entry.taskId === id)),
      integration: integrationOf(state),
      mergeable: false,
    }
  }

  /** @type {MilestoneView[]} */
  const milestones = parsed.milestones.map((milestone) => {
    const { dropped, tasks } = dropView(milestone.dropped, milestone.tasks.map(task => taskView(task.id, task)))
    return {
      id: milestone.id,
      title: milestone.title,
      description: milestone.description,
      progress: { done: tasks.filter((task) => task.status === 'done').length, total: tasks.length },
      dropped,
      tasks,
    }
  })

  /** @type {ViewError[]} */
  // A `duplicate-id` keeps its `id` so readers (feedback reconciliation) never match message text.
  const errors = parsed.errors.map((error) => (error.id === undefined
    ? viewError(error.code, error.message, error.line)
    : { ...viewError(error.code, error.message, error.line), id: error.id }))
  const source = sourceOf(record)
  const where = source === 'db' ? 'the stored roadmap' : record.roadmapPath
  /** @type {TaskView[]} */
  const removedTasks = []
  for (const taskId of [...states.keys()].filter((id) => !index.has(id)).sort()) {
    const state = states.get(taskId)
    errors.push(viewError(
      'orphan-state',
      `Task ${taskId} is no longer in ${where}; its ${state?.status ?? 'todo'} status and timeline are kept under removed tasks.`,
    ))
    removedTasks.push(taskView(taskId, { title: taskId, description: '', doneWhen: null, depends: [] }))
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
      pilotConfig: { superpowers: record.pilotConfig?.superpowers === true, superpowersInstall: record.pilotConfig?.superpowersInstall ?? null, maxGoalRounds: record.pilotConfig?.maxGoalRounds ?? 200 },
      roadmapSource: source,
      roadmapVersion: source === 'db' ? (roadmapVersion ?? 0) : null,
      configVersion: record.configVersion ?? 1,
      bundleSyncedAt: record.bundleSync?.at ?? null,
    },
    title: parsed.title,
    errors,
    milestones,
    removedTasks,
    updatedAt: Math.max(record.updatedAt ?? 0, docUpdatedAt ?? 0),
    integrating: null,
  }
}

/**
 * Add what depends on git and telemetry: the base commit, integration tokens,
 * `mergeable`, and the `roadmap-missing` error.
 * @param {BoardView} view
 * @param {{ states?: Map<string, TaskState>, record: ProjectRecord, unmerged?: string[], commit?: string|null,
 *           missing?: boolean, missingMessage?: string|null }} options
 * @returns {BoardView}
 */
export function decorateView(view, { states, record, unmerged = [], commit = null, missing = false, missingMessage = null }) {
  const folded = states ?? fold(record.events, record.checkpoints)
  view.project.baseCommit = sourceOf(record) === 'db' ? null : commit
  const branches = new Set(unmerged ?? [])
  for (const task of [...view.milestones.flatMap(milestone => milestone.tasks), ...view.removedTasks]) {
    const token = integrationToken(record, task, folded.get(task.id))
    if (token !== null) task.integrationToken = token
    task.mergeable = task.status === 'done' && task.target !== null && task.target.branch !== record.baseBranch && branches.has(task.target.branch)
  }
  if (missing) {
    view.errors.unshift(viewError('roadmap-missing', missingMessage ?? `No ${record.roadmapPath} on branch ${record.baseBranch}.`))
    view.milestones = []
  }
  return view
}

/**
 * Whether the fold holds a `done` task with a branch of its own: only then can
 * `mergeable` be true, so only then is `git.unmergedBranches` worth asking.
 * @param {Map<string, TaskState>} states @param {ProjectRecord} record
 */
export function needsUnmerged(states, record) {
  for (const [taskId, state] of states) {
    if (state?.status !== 'done') continue
    const target = targetOf(state, record.checkpoints?.find(entry => entry.taskId === taskId))
    if (target !== null && target.branch !== record.baseBranch) return true
  }
  return false
}
