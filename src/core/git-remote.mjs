/**
 * Remote inspection and push plumbing (M17.1).
 *
 * Kept apart from `git.mjs` so the long-lived Git module does not grow past its
 * architecture size cap. Every command is a literal argv array run through
 * `execFile('git', …)` — never a shell — with `GIT_TERMINAL_PROMPT=0` so an
 * unauthenticated remote fails instead of waiting for input. A rejected or
 * unreachable push is reported as `{ ok: false, reason }`, never as a throw:
 * the caller records the reason and keeps the local commit.
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
const DEFAULT_READ_TIMEOUT_MS = 5000
const DEFAULT_PUSH_TIMEOUT_MS = 120_000

/** @param {unknown} value @param {string} name */
function assertDirectory(value, name) {
  if (typeof value !== 'string' || value === '' || !path.isAbsolute(value) || value.startsWith('-')) {
    throw new TypeError(`dsh-pilot-board: ${name} must be an absolute directory path`)
  }
}

/**
 * A trimmed plain remote name, or `null` when it could become an option or a
 * ref expression. One validator for the route, the settings write, and Git.
 * @param {unknown} value @returns {string|null}
 */
export function normalizeRemoteName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name === '' || name.length > 200 || name === '.' || name === '..' || !/^[A-Za-z0-9._-]+$/.test(name)) return null
  return name
}

/** Reject anything that is not a plain remote name, so it cannot become an option. */
function assertRemoteName(value) {
  if (normalizeRemoteName(value) === null) {
    throw new TypeError(`dsh-pilot-board: invalid remote name: ${JSON.stringify(value)}`)
  }
}

/** Reject anything that is not a plain branch name (never an option or revision expression). */
function assertBranchName(value) {
  if (typeof value !== 'string' || value === '' || value === 'HEAD' || value.startsWith('-') || /[\^~:?*[\\@{]/.test(value) || /\s/.test(value)) {
    throw new TypeError(`dsh-pilot-board: invalid branch: ${JSON.stringify(value)}`)
  }
}

/** @param {string} text */
function firstLine(text) {
  return String(text ?? '').split('\n')[0]?.trim() ?? ''
}

/** The human-facing line of a failed push: skip the `To <url>` and `hint:` noise. */
function pushReason(stderr, stdout) {
  const lines = String(stderr ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  const line = lines.find(entry => !entry.startsWith('To ') && !entry.startsWith('hint:'))
  return (line || firstLine(stdout) || firstLine(stderr) || 'git push failed').slice(0, 500)
}

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
async function git(cwd, args, { timeoutMs, gitArgs } = {}) {
  try {
    const result = await execFileAsync('git', [...(gitArgs ?? []), ...args], {
      cwd,
      timeout: timeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...GIT_ENV },
    })
    return { ok: true, stdout: String(result.stdout), stderr: String(result.stderr) }
  } catch (error) {
    if (error?.killed === true || error?.signal != null || error?.code === 'ETIMEDOUT') {
      throw new Error(`dsh-pilot-board: git ${args[0]} timed out after ${timeoutMs ?? DEFAULT_READ_TIMEOUT_MS}ms`)
    }
    if (typeof error?.code === 'number') {
      return { ok: false, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }
    }
    throw new Error(`dsh-pilot-board: git ${args[0]} failed: ${error?.message ?? String(error)}`)
  }
}

/**
 * URL configured for a Git remote, or `null` when the remote does not exist.
 * @param {string} cwd - a worktree root, subdirectory, or common dir
 * @param {string} remote - a plain remote name
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<string|null>}
 * @throws {TypeError} when `remote` is not a plain remote name.
 */
export async function remoteUrl(cwd, remote, opts = {}) {
  assertDirectory(cwd, 'cwd')
  assertRemoteName(remote)
  const res = await git(cwd, ['remote', 'get-url', '--', remote], opts)
  const url = res.ok ? res.stdout.trim() : ''
  return url === '' ? null : url
}

/**
 * Push one local branch to the same branch on a remote. Never forces, so host
 * protections and non-fast-forward rejection stay in charge.
 * @param {string} cwd
 * @param {string} remote
 * @param {string} branch
 * @param {{ timeoutMs?: number, gitArgs?: string[] }} [opts]
 * @returns {Promise<{ ok: boolean, reason: string|null }>} a rejected/offline push is `ok:false`, not a throw.
 * @throws {TypeError} for an invalid remote or branch name.
 */
export async function pushBranch(cwd, remote, branch, opts = {}) {
  assertDirectory(cwd, 'cwd')
  assertRemoteName(remote)
  assertBranchName(branch)
  // `opts.source` (a full sha) publishes exactly that commit, so a commit that
  // arrives after the caller checked the branch is never pushed by mistake.
  let source = `refs/heads/${branch}`
  if (opts.source !== undefined) {
    if (typeof opts.source !== 'string' || !/^[0-9a-f]{40,64}$/.test(opts.source)) throw new TypeError('dsh-pilot-board: source must be a full commit sha')
    source = opts.source
  }
  const res = await git(cwd, ['push', '--', remote, `${source}:refs/heads/${branch}`], {
    ...opts,
    timeoutMs: opts.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS,
  })
  return res.ok ? { ok: true, reason: null } : { ok: false, reason: pushReason(res.stderr, res.stdout) }
}
