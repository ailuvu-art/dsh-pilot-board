/**
 * Pure helpers of the forge-sync feature (M17.2): the stored change-request
 * row, how a provider snapshot and a board action fold into it, the PR/MR
 * text, the `gh`/`glab` argv, and URL extraction from CLI output.
 *
 * No I/O lives here; `service.mjs` runs storage and the forge ports.
 */
import { changeRequestKey } from '../../core/store.mjs'

/** What a change request belongs to: a roadmap task or a milestone pilot. */
export const SUBJECTS = Object.freeze(['task', 'pilot'])

const REASON_LIMIT = 500
const TITLE_LIMIT = 200
const BODY_LIMIT = 60_000

/** A branch name that can safely be passed to Git and the forge CLI. */
export const validBranch = value => typeof value === 'string' && value !== '' && value !== 'HEAD'
  && !value.startsWith('-') && !value.includes('..') && !/[\^~:?*[\\@{\s]/.test(value)

/** URL path of a change request page, per forge. */
export const URL_PATHS = Object.freeze({
  github: /\/pull\/\d+/,
  gitlab: /\/-\/merge_requests\/\d+/,
})

/**
 * Physical storage key of one row: the `[projectId, subject, subjectId]` tuple
 * in the same base64url encoding as the other tables, valid on every backend.
 * @param {string} projectId @param {string} subject @param {string} subjectId
 */
export function crKey(projectId, subject, subjectId) {
  return changeRequestKey(projectId, subject, subjectId)
}

/**
 * A row before any PR/MR exists (`state: 'none'`).
 * @param {{ projectId: string, subject: 'task'|'pilot', subjectId: string, label: string, branch: string, baseBranch: string, sessionId?: string|null, now: number }} input
 */
export function emptyRow({ projectId, subject, subjectId, label, branch, baseBranch, sessionId, now }) {
  return {
    projectId,
    subject,
    subjectId,
    label,
    url: null,
    forge: null,
    host: null,
    owner: null,
    name: null,
    number: null,
    branch,
    baseBranch,
    headSha: null,
    state: 'none',
    draft: false,
    checksRollup: 'none',
    reviewDecision: 'none',
    mergeReady: false,
    sessionId: sessionId ?? null,
    lastAction: null,
    stateError: null,
    refreshedAt: 0,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * Fold a provider `ChangeRequestSnapshot` into the row; clears `stateError`.
 * @param {any} row @param {any} snapshot @param {number} now
 */
export function applySnapshot(row, snapshot, now) {
  const repository = snapshot.ref.repository
  return {
    ...row,
    url: snapshot.url,
    number: snapshot.ref.number,
    forge: repository.forge,
    host: repository.host,
    owner: repository.owner,
    name: repository.name,
    state: snapshot.state,
    draft: snapshot.draft === true,
    headSha: snapshot.headSha ?? null,
    checksRollup: snapshot.checksRollup,
    reviewDecision: snapshot.reviewDecision,
    mergeReady: snapshot.mergeReady === true,
    refreshedAt: now,
    stateError: null,
  }
}

/** Merge steps after the host accepted: a failure there keeps the run's receipt for Retry. */
export const RESUMABLE_STEPS = new Set(['finalize', 'fetch', 'fast-forward', 'cleanup'])

/**
 * Record the outcome of an Open or Merge.
 * @param {any} row
 * @param {{ kind: 'open'|'merge', outcome: 'ok'|'failed', reason?: string|null, step?: string|null }} action
 * @param {number} now
 */
export function applyAction(row, { kind, outcome, reason = null, step = null, receipt = null }, now) {
  if (receipt === null || receipt === undefined) {
    // A receipt belongs to the one merge run that earned it: it survives only that
    // run's success and its failures after the host accepted (the steps a Retry
    // resumes). An Open, or any merge that stopped before the host accepted, is a
    // different attempt, so an older receipt can never be finalized by its Retry.
    const lastAction = { kind, outcome, reason: reason === null ? null : String(reason).slice(0, REASON_LIMIT), step, at: now }
    const keeps = kind === 'merge' && (outcome === 'ok' || RESUMABLE_STEPS.has(step))
    if (keeps) return { ...row, lastAction, updatedAt: now }
    // An Open starts a new attempt: the last merge's consent goes with its receipt.
    const { mergeReceipt: _receipt, mergeBaseSha: _base, ...rest } = row
    if (kind === 'open') {
      delete rest.mergeConsent
      delete rest.mergeTarget
      delete rest.mergeApprovalAt
    }
    return { ...rest, lastAction, updatedAt: now }
  }
  // The merge receipt: what the host confirmed, kept independent of the display
  // `state` (which the status poll also rewrites) so a retry finalizes exactly it.
  return {
    ...row,
    state: 'merged',
    headSha: receipt.headSha,
    baseBranch: receipt.baseBranch,
    mergeBaseSha: receipt.baseSha ?? null,
    mergeReceipt: receipt,
    lastAction: { kind, outcome, reason: reason === null ? null : String(reason).slice(0, REASON_LIMIT), step, at: now },
    updatedAt: now,
  }
}

/** The row the board sees: plus `retryable` after a failed action. @param {any} row */
export function publicRow(row) {
  return { ...row, retryable: row.lastAction?.outcome === 'failed' }
}

/** The provider `ChangeRequestRef`, or `null` before the PR/MR has a number. @param {any} row */
export function refOf(row) {
  if (row.number === null || row.number === undefined) return null
  return { repository: { forge: row.forge, host: row.host, owner: row.owner, name: row.name }, number: row.number }
}

/** `merge` when the repository accepts it, else its first method, else `merge`. @param {any} snapshot */
export function mergeMethodOf(snapshot) {
  const methods = Array.isArray(snapshot?.mergeMethods) ? snapshot.mergeMethods : []
  if (methods.includes('merge')) return 'merge'
  return methods[0] ?? 'merge'
}

/**
 * Title and body of a new PR/MR. The footer always survives truncation.
 * @param {{ subject: 'task'|'pilot', label: string, title: string, description?: string, doneWhen?: string, taskIds?: string[] }} input
 */
export function changeRequestText({ subject, label, title, description, doneWhen, taskIds }) {
  const sections = []
  if (description) sections.push(String(description).trim())
  if (subject === 'task' && doneWhen) sections.push(`Done when:\n${String(doneWhen).trim()}`)
  if (subject === 'pilot' && Array.isArray(taskIds) && taskIds.length > 0) {
    sections.push(`Tasks:\n${taskIds.map(id => `- ${id}`).join('\n')}`)
  }
  const footer = `Opened from the DSH roadmap board for ${subject} ${label}.`
  const room = BODY_LIMIT - footer.length - 2
  const content = sections.join('\n\n').slice(0, room)
  return {
    title: `${label}: ${title}`.slice(0, TITLE_LIMIT),
    body: content === '' ? footer : `${content}\n\n${footer}`,
  }
}

/**
 * The CLI command and literal argv that create the PR/MR. `gh` reads the body
 * from `bodyFile`; `glab` takes it inline as `--description`.
 * @param {{ forge: string, repository: { host: string, owner: string, name: string }, branch: string, baseBranch: string, title: string, body: string, bodyFile: string }} input
 * @returns {{ command: 'gh'|'glab', args: string[] }}
 */
export function createArgs({ forge, repository, branch, baseBranch, title, body, bodyFile }) {
  const repo = `${repository.host}/${repository.owner}/${repository.name}`
  if (forge === 'github') {
    return { command: 'gh', args: ['pr', 'create', '--repo', repo, '--head', branch, '--base', baseBranch, '--title', title, '--body-file', bodyFile] }
  }
  if (forge === 'gitlab') {
    return { command: 'glab', args: ['mr', 'create', '--repo', repo, '--source-branch', branch, '--target-branch', baseBranch, '--title', title, '--description', body, '--yes'] }
  }
  throw new TypeError(`dsh-pilot-board: unsupported forge: ${JSON.stringify(forge)}`)
}

/**
 * The first `http(s)` URL in CLI output whose path matches `pathPattern` (a
 * RegExp, or a forge name from {@link URL_PATHS}); `null` when there is none.
 * @param {unknown} text @param {RegExp|string} pathPattern
 */
export function firstUrl(text, pathPattern) {
  const given = typeof pathPattern === 'string' ? URL_PATHS[pathPattern] : pathPattern
  if (!(given instanceof RegExp)) return null
  // A private clone with the same flags (sticky stays sticky): `.test` moves the
  // `lastIndex` of a `g`/`y` RegExp, so only the clone's is reset, per candidate.
  const pattern = new RegExp(given.source, given.flags)
  for (const match of String(text ?? '').matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    let url
    try {
      url = new URL(match[0])
    } catch {
      continue
    }
    pattern.lastIndex = 0
    if (pattern.test(url.pathname)) return match[0]
  }
  return null
}
