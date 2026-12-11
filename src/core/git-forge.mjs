/**
 * Git plumbing for merging through a code host (M17.2; docs/features/forge-sync.md):
 * fetch the remote, read a remote-tracking tip, fast-forward the local base
 * branch to the merged remote tip, and delete a merged task branch.
 *
 * Kept apart from `git.mjs` so that module stays under its size cap. Every
 * command is a literal argv run through `execFile('git', …)` — never a shell —
 * with `GIT_TERMINAL_PROMPT=0`. Inputs are validated (a TypeError for a bad
 * name or path); an ordinary Git refusal is an `ok: false` answer, not a throw.
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

import { normalizeRemoteName } from './git-remote.mjs'

const execFileAsync = promisify(execFile)

const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
const DEFAULT_READ_TIMEOUT_MS = 5000
const DEFAULT_FETCH_TIMEOUT_MS = 120_000
const REASON_LIMIT = 500

/** @param {unknown} value @param {string} name */
function assertDirectory(value, name) {
  if (typeof value !== 'string' || value === '' || !path.isAbsolute(value) || value.startsWith('-')) {
    throw new TypeError(`dsh-pilot-board: ${name} must be an absolute directory path`)
  }
}

/** Only an already-plain remote name passes: `null`, padding, or option-like text throws. @param {unknown} value */
function assertRemoteName(value) {
  if (typeof value !== 'string' || normalizeRemoteName(value) !== value) {
    throw new TypeError(`dsh-pilot-board: invalid remote name: ${JSON.stringify(value)}`)
  }
}

/** A plain branch name: never an option, a revision expression, or `HEAD`. @param {unknown} value */
function assertBranchName(value) {
  if (typeof value !== 'string' || value === '' || value === 'HEAD' || value.startsWith('-') || value.includes('..')
    || /[\^~:?*[\\@{]/.test(value) || /\s/.test(value)) {
    throw new TypeError(`dsh-pilot-board: invalid branch: ${JSON.stringify(value)}`)
  }
}

/** A full object name (SHA-1 or SHA-256), so it can never be read as a revision expression. @param {unknown} value */
function assertSha(value, name) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) {
    throw new TypeError(`dsh-pilot-board: ${name} must be a full commit sha`)
  }
}

/** The human-facing line of a Git refusal, skipping `hint:` noise. */
function reasonOf(res, fallback) {
  const lines = `${res.stderr}\n${res.stdout}`.split('\n').map(line => line.trim()).filter(Boolean)
  const line = lines.find(entry => !entry.startsWith('hint:')) ?? fallback
  return line.slice(0, REASON_LIMIT)
}

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
async function git(cwd, args, { timeoutMs, gitArgs } = {}) {
  const timeout = timeoutMs ?? DEFAULT_READ_TIMEOUT_MS
  try {
    const result = await execFileAsync('git', [...(gitArgs ?? []), ...args], {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...GIT_ENV },
    })
    return { ok: true, stdout: String(result.stdout), stderr: String(result.stderr) }
  } catch (error) {
    if (error?.killed === true || error?.signal != null || error?.code === 'ETIMEDOUT') {
      throw new Error(`dsh-pilot-board: git ${args[0]} timed out after ${timeout}ms`)
    }
    if (typeof error?.code === 'number') {
      return { ok: false, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }
    }
    throw new Error(`dsh-pilot-board: git ${args[0]} failed: ${error?.message ?? String(error)}`)
  }
}

/**
 * Fetch one remote (no tags, pruning deleted branches).
 * @param {string} cwd @param {string} remote
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<{ ok: boolean, reason: string|null }>} an unreachable remote is `ok: false`.
 */
export async function fetchRemote(cwd, remote, opts = {}) {
  assertDirectory(cwd, 'cwd')
  assertRemoteName(remote)
  const res = await git(cwd, ['fetch', '--no-tags', '--prune', '--', remote], { ...opts, timeoutMs: opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS })
  return res.ok ? { ok: true, reason: null } : { ok: false, reason: reasonOf(res, 'git fetch failed') }
}

/** Ref namespace of one action's private remote reads (`refs/dsh-forge/<id>/base`). */
const PRIVATE_REF = /^[A-Za-z0-9._-]{1,80}$/

/**
 * Fetch the named base into a ref this action owns, independent of the
 * configured refspec and of the repository-wide `FETCH_HEAD`, which any other
 * process may overwrite between the fetch and the read.
 * @param {string} cwd @param {string} remote @param {string} baseBranch
 * @param {{ id: string, timeoutMs?: number, gitArgs?: string[] }} opts - `id` names the private ref
 * @returns {Promise<{ ok: boolean, reason: string|null, commit: string|null }>}
 */
export async function fetchBase(cwd, remote, baseBranch, opts = {}) {
  assertDirectory(cwd, 'cwd')
  assertRemoteName(remote)
  assertBranchName(baseBranch)
  if (typeof opts.id !== 'string' || !PRIVATE_REF.test(opts.id)) throw new TypeError('dsh-pilot-board: id must name the private ref')
  const ref = `refs/dsh-forge/${opts.id}/base`
  try {
    const fetched = await git(cwd, ['fetch', '--no-tags', '--refmap=', '--', remote, `+refs/heads/${baseBranch}:${ref}`], {
      ...opts, timeoutMs: opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    })
    if (!fetched.ok) return { ok: false, reason: reasonOf(fetched, 'git fetch failed'), commit: null }
    const head = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], opts)
    const commit = head.ok ? head.stdout.trim() : ''
    if (commit === '') return { ok: false, reason: `Could not read the fetched ${baseBranch} head.`, commit: null }
    return { ok: true, reason: null, commit }
  } finally {
    await git(cwd, ['update-ref', '-d', ref], opts).catch(() => {})
  }
}

/**
 * Whether `refs/heads/<branch>` carries the confirmed merge of `tip`: the tip
 * is an ancestor of the branch's head (merge commit or fast-forward), or its
 * tree equals the branch head's (squash merge). A rebase merge keeps the same
 * changes but no ancestry, which this check cannot prove, so it refuses.
 * @param {string} cwd @param {string} tip - the confirmed source commit
 * @param {string} branch - the fetched local branch that must contain the merge
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<boolean>}
 */
export async function incorporated(cwd, tip, branch, opts = {}) {
  assertDirectory(cwd, 'cwd')
  if (typeof tip !== 'string' || !/^[0-9a-f]{40,64}$/.test(tip)) throw new TypeError('tip must be a full sha')
  const ref = `refs/heads/${assertBranchName(branch)}`
  // `git merge-base --is-ancestor` against the local branch.
  const ancestor = await git(cwd, ['merge-base', '--is-ancestor', tip, ref], opts)
  if (ancestor.ok) return true
  const head = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], opts)
  const source = await git(cwd, ['rev-parse', '--verify', '--quiet', `${tip}^{tree}`], opts)
  return head.ok && source.ok && head.stdout.trim() === source.stdout.trim()
}

/** Patch text without hunk position numbers (a rebase merge keeps the changes, not the line offsets). */
function stripHunkHeaders(patch) {
  return patch.split('\n').filter(line => !/^@@ /.test(line) && !/^index /.test(line) && !/^--- /.test(line) && !/^\+\+\+ /.test(line)).join('\n')
}

/**
 * The fetched tip of `<remote>/<branch>`, or `null` when there is none.
 * @param {string} cwd @param {string} remote @param {string} branch
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<string|null>}
 */
export async function remoteBranchHead(cwd, remote, branch, opts = {}) {
  assertDirectory(cwd, 'cwd')
  assertRemoteName(remote)
  assertBranchName(branch)
  const res = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}^{commit}`], opts)
  const sha = res.ok ? res.stdout.trim() : ''
  return sha === '' ? null : sha
}

/**
 * Fast-forward the base branch checked out at `root` to `target` (a full sha,
 * usually the fetched remote tip after a host merge). Never merges or rebases.
 * @param {string} root - the worktree that has `baseBranch` checked out
 * @param {string} baseBranch @param {string} target
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<{ ok: boolean, reason: string|null, commit: string|null }>}
 */
export async function fastForwardBase(root, baseBranch, target, opts = {}) {
  assertDirectory(root, 'root')
  assertBranchName(baseBranch)
  assertSha(target, 'target')
  // Full ref name: `--short` can print `heads/main` when a tag shares the name.
  const current = await git(root, ['symbolic-ref', '--quiet', 'HEAD'], opts)
  const ref = current.ok ? current.stdout.trim() : ''
  if (ref !== `refs/heads/${baseBranch}`) {
    const where = ref === '' ? 'a detached HEAD' : `branch ${ref.replace(/^refs\/heads\//, '')}`
    return { ok: false, reason: `The main worktree is on ${where}, not ${baseBranch}.`, commit: null }
  }
  const merged = await git(root, ['merge', '--ff-only', '--no-edit', target], opts)
  if (!merged.ok) return { ok: false, reason: reasonOf(merged, 'git merge --ff-only failed'), commit: null }
  const head = await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'], opts)
  return { ok: true, reason: null, commit: head.ok ? head.stdout.trim() : null }
}

/**
 * Branches checked out in any worktree of the repository.
 * @param {string} cwd @param {{ timeoutMs?: number, gitArgs?: string[] }} opts
 */
async function checkedOutBranches(cwd, opts) {
  const res = await git(cwd, ['worktree', 'list', '--porcelain', '-z'], opts)
  if (!res.ok) return null
  return new Set(res.stdout.split('\0')
    .filter(field => field.startsWith('branch refs/heads/'))
    .map(field => field.slice('branch refs/heads/'.length)))
}

/**
 * Delete a local branch only while it still points at `tip` (compare-and-swap).
 * A squash or rebase host merge leaves the local branch unmerged, so the
 * confirmed host merge — not ancestry — is the proof the caller holds.
 * @param {string} root @param {string} branch @param {string} tip
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function deleteBranchAt(root, branch, tip, opts = {}) {
  assertDirectory(root, 'root')
  assertBranchName(branch)
  assertSha(tip, 'tip')
  const checkedOut = await checkedOutBranches(root, opts)
  if (checkedOut === null) return { ok: false, message: 'Could not list the worktrees; the branch was kept.' }
  if (checkedOut.has(branch)) return { ok: false, message: `Branch ${branch} is checked out in a worktree; it was kept.` }
  const res = await git(root, ['update-ref', '-d', `refs/heads/${branch}`, tip], opts)
  return res.ok
    ? { ok: true, message: `Deleted branch ${branch} (was ${tip.slice(0, 12)}).` }
    : { ok: false, message: reasonOf(res, `Branch ${branch} was kept.`) }
}
