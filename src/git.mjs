/**
 * Git access for project identity, the base-branch roadmap, and the caller's branch.
 *
 * Every command is a literal argv array run through `execFile('git', …)` — no
 * shell — with `GIT_OPTIONAL_LOCKS=0` so reads never take the index lock.
 * File content is read with `git cat-file blob`, which reports a missing path
 * (and a directory) as an error, unlike `git show <commit>:<dir>`.
 * Expected absence (not a repository, missing branch or file) is `null`;
 * only a timeout or an unexpected failure (for example git not installed)
 * throws.
 *
 * The base branch must be a plain branch name (denylist of revision characters
 * plus `git check-ref-format --branch`) and is resolved through
 * `refs/heads/<name>^{commit}`; the path must stay inside the repository. So
 * neither a configured branch nor a roadmap path can turn into a git option,
 * a revision expression, or a path outside the tree.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { fail } from './errors.mjs'

const execFileAsync = promisify(execFile)

/** Default per-command timeout; matches config `gitTimeoutMs` (SPEC §11). */
const DEFAULT_TIMEOUT_MS = 5000
/** stdout bound for reading one roadmap file. */
const MAX_STDOUT = 8 * 1024 * 1024

/** git writes no locale-dependent text we parse, but keep errors ASCII and cheap. */
const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })

/** Exit codes git uses for "no such ref", "not a repository", "path not in tree", "bad ref name". */
const EXPECTED_EXIT_CODES = new Set([1, 128])

/** Characters that start a revision expression; a branch name never contains one. */
const REVISION_CHARS = /[\^~:?*[\\@{]/

/**
 * @typedef {object} GitOptions
 * @property {number} [timeoutMs] - per-command timeout, from config `gitTimeoutMs`.
 * @property {string[]} [gitArgs] - argv placed before the subcommand; tests only (e.g. `['-c','include.path=/tmp/fifo']`).
 */

/**
 * @typedef {object} Project
 * @property {string} projectId - first 16 hex of sha256(realpath(commonDir)); shared by every worktree.
 * @property {string} commonDir - realpath of the shared git directory.
 * @property {string} repoName - basename of the main worktree.
 * @property {string} toplevel - realpath of the calling worktree's root.
 */

/**
 * Resolve the project the directory belongs to.
 * @param {string} cwd - any directory inside a checkout (or the checkout root).
 * @param {GitOptions} [opts]
 * @returns {Promise<Project | null>} `null` when `cwd` is not inside a git repository.
 */
export async function resolveProject(cwd, opts = {}) {
  assertDirectory(cwd, 'cwd')
  const rev = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], opts)
  if (!rev.ok) return null
  const [common = '', top = ''] = rev.stdout.split('\n').map((line) => line.trim())
  if (!common || !top) return null
  const [commonDir, toplevel] = await Promise.all([fs.realpath(common), fs.realpath(top)])
  return {
    projectId: createHash('sha256').update(commonDir).digest('hex').slice(0, 16),
    commonDir,
    repoName: repoNameOf(commonDir),
    toplevel,
  }
}

/**
 * Read a file as committed on the base branch, from any worktree.
 * Uncommitted edits and feature branches are ignored (SPEC §3).
 * @param {string} commonDirOrCwd - a worktree root, subdirectory, or common dir.
 * @param {string} baseBranch - branch name, for example `main`.
 * @param {string} path - repository-relative path, for example `ROADMAP.md`.
 * @param {GitOptions} [opts]
 * @returns {Promise<{ commit: string, text: string } | null>} `null` when the branch has no commit or the file is missing/not a file.
 * @throws {TypeError} when `baseBranch` is not a plain branch name or `path` escapes the repository.
 */
export async function readBaseFile(commonDirOrCwd, baseBranch, filePath, opts = {}) {
  assertDirectory(commonDirOrCwd, 'cwd')
  assertRoadmapPath(filePath)
  await assertBaseBranch(baseBranch, commonDirOrCwd, opts)
  const commit = await refCommit(commonDirOrCwd, baseBranch, opts)
  if (commit === null) return null
  // `cat-file blob` fails for a missing path and for a tree; `git show <c>:<dir>`
  // would print a listing instead of reporting that no file exists.
  const shown = await git(commonDirOrCwd, ['cat-file', 'blob', `${commit}:${filePath}`], { ...opts, maxBuffer: MAX_STDOUT })
  if (!shown.ok) return null
  return { commit, text: shown.stdout }
}

/**
 * Commit the base branch points at.
 * @param {string} cwdOrCommonDir
 * @param {string} baseBranch
 * @param {GitOptions} [opts]
 * @returns {Promise<string | null>} full sha, or `null` when the branch does not exist.
 * @throws {TypeError} when `baseBranch` is not a plain branch name.
 */
export async function baseHead(cwdOrCommonDir, baseBranch, opts = {}) {
  assertDirectory(cwdOrCommonDir, 'cwd')
  await assertBaseBranch(baseBranch, cwdOrCommonDir, opts)
  return refCommit(cwdOrCommonDir, baseBranch, opts)
}

/**
 * Branch checked out in the working directory, for the claim record (SPEC §6).
 * @param {string} cwd
 * @param {GitOptions} [opts]
 * @returns {Promise<string>} branch name, `HEAD@<sha7>` when detached.
 * @throws when `cwd` is not inside a repository or has no commit yet.
 */
export async function currentBranch(cwd, opts = {}) {
  assertDirectory(cwd, 'cwd')
  const sym = await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], opts)
  if (sym.ok && sym.stdout.trim() !== '') return sym.stdout.trim()
  const short = await git(cwd, ['rev-parse', '--short=7', 'HEAD'], opts)
  if (!short.ok) {
    throw new Error(`dsh-roadmap-board: cannot determine branch: ${firstLine(short.stderr) || 'not a git repository with a commit'}`)
  }
  return `HEAD@${short.stdout.trim()}`
}

/**
 * The main working tree of a repository: the parent of its `.git` directory.
 * @param {string} commonDir realpath of the shared git directory
 * @returns {string|null} null for a bare repository
 */
export function mainWorktreeRoot(commonDir) {
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null
}

/**
 * Branch and path for a task's worktree (spec §1): `task/<id>-<slug>` at
 * `<parent of main worktree>/<repoName>-worktrees/<id>`. Pure.
 * @param {{ commonDir: string, repoName: string, taskId: string, title: string }} input
 * @returns {{ root: string, branch: string, path: string }}
 */
export function worktreeTarget({ commonDir, repoName, taskId, title }) {
  const root = mainWorktreeRoot(commonDir) ?? commonDir
  const id = String(taskId).toLowerCase().replace(/\./g, '-')
  const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
  return {
    root,
    branch: slug === '' ? `task/${id}` : `task/${id}-${slug}`,
    path: path.join(path.dirname(root), `${repoName}-worktrees`, id),
  }
}

/**
 * Create a worktree on a new branch from the base branch. Never overwrites:
 * an existing branch or path is `worktree-exists` and nothing is created.
 * @param {{ root: string, branch: string, path: string, baseBranch: string }} target
 * @param {GitOptions} [opts]
 * @returns {Promise<{ branch: string, path: string }>}
 */
export async function addWorktree({ root, branch, path: dir, baseBranch }, opts = {}) {
  assertDirectory(root, 'root')
  assertDirectory(dir, 'path')
  await assertBaseBranch(baseBranch, root, opts)
  if (typeof branch !== 'string' || branch === '' || branch.startsWith('-')) {
    throw new TypeError(`dsh-roadmap-board: invalid branch: ${JSON.stringify(branch)}`)
  }
  const check = await git(root, ['check-ref-format', '--branch', branch], opts)
  if (!check.ok || check.stdout.trim() !== branch) throw new TypeError(`dsh-roadmap-board: invalid branch: ${JSON.stringify(branch)}`)
  const exists = await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], opts)
  if (exists.ok) throw fail('worktree-exists', `Branch ${branch} already exists; nothing was created.`)
  // lstat: a broken symlink still occupies the path.
  const present = await fs.lstat(dir).then(() => true, () => false)
  if (present) throw fail('worktree-exists', `Path ${dir} already exists; nothing was created.`)
  // A registered worktree whose directory was deleted (not pruned) would make
  // `worktree add -b` create the branch and then fail. Never prune here.
  const list = await git(root, ['worktree', 'list', '--porcelain'], opts)
  if (!list.ok) throw new Error(`dsh-roadmap-board: git worktree list failed: ${firstLine(list.stderr)}`)
  const target = await canonicalPath(dir)
  for (const line of list.stdout.split('\n')) {
    if (!line.startsWith('worktree ')) continue
    if ((await canonicalPath(line.slice('worktree '.length))) === target) {
      throw fail('worktree-exists', `Path ${dir} is already a registered worktree; nothing was created.`)
    }
  }
  // git creates the leading directories of the worktree path itself.
  const added = await git(root, ['worktree', 'add', '-b', branch, '--', dir, `refs/heads/${baseBranch}`], { ...opts, extraExitCodes: [255] })
  if (!added.ok) {
    if (/already exists|already registered|cannot lock ref/.test(added.stderr)) {
      throw fail('worktree-exists', `git worktree add refused: ${firstLine(added.stderr)}`)
    }
    throw new Error(`dsh-roadmap-board: git worktree add failed: ${firstLine(added.stderr)}`)
  }
  return { branch, path: dir }
}

/**
 * Absolute path with symlinks resolved as far as it exists: the longest
 * existing prefix goes through `realpath`, the missing rest is appended.
 * @param {string} p
 * @returns {Promise<string>}
 */
async function canonicalPath(p) {
  const resolved = path.resolve(p)
  const missing = []
  let current = resolved
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing)
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return resolved
      missing.unshift(path.basename(current))
      current = parent
    }
  }
}

/**
 * Full commit sha of a local branch, or `null` when it does not exist.
 * @param {string} cwd
 * @param {string} baseBranch - a plain branch name, validated by the callers above.
 * @param {GitOptions} opts
 */
async function refCommit(cwd, baseBranch, opts) {
  const res = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${baseBranch}^{commit}`], opts)
  if (!res.ok) return null
  const sha = res.stdout.trim()
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

/**
 * Run one git command. Never resolves for a killed or timed-out process.
 * @param {string} cwd
 * @param {string[]} args - arguments after `git`; each is one argv entry.
 * @param {GitOptions & { maxBuffer?: number, extraExitCodes?: number[] }} opts - `extraExitCodes`: more exit codes reported as `ok: false` for this call only.
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>}
 * @throws {Error} on timeout, or when git could not run or died from a signal.
 */
async function git(cwd, args, opts) {
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  try {
    const { stdout, stderr } = await execFileAsync('git', [...(opts.gitArgs ?? []), ...args], {
      cwd,
      timeout,
      maxBuffer: opts.maxBuffer ?? 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...GIT_ENV },
    })
    return { ok: true, stdout, stderr }
  } catch (err) {
    if (err?.killed === true || err?.signal != null || err?.code === 'ETIMEDOUT') {
      throw new Error(`dsh-roadmap-board: git ${args[0]} timed out after ${timeout}ms`)
    }
    if (typeof err?.code === 'number' && (EXPECTED_EXIT_CODES.has(err.code) || opts.extraExitCodes?.includes(err.code))) {
      return { ok: false, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
    }
    throw new Error(`dsh-roadmap-board: git ${args[0]} failed: ${err?.message ?? String(err)}`)
  }
}

/** @param {string} commonDir */
function repoNameOf(commonDir) {
  const base = path.basename(commonDir)
  return base === '.git' ? path.basename(path.dirname(commonDir)) : base
}

/** @param {unknown} value @param {string} name */
function assertDirectory(value, name) {
  // Absolute only: a relative cwd would resolve against the plugin process, not the caller.
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`dsh-roadmap-board: ${name} must be a non-empty absolute directory path`)
  }
  if (!path.isAbsolute(value)) throw new TypeError(`dsh-roadmap-board: ${name} must be absolute: ${value}`)
  if (value.startsWith('-')) throw new TypeError(`dsh-roadmap-board: ${name} must not start with "-": ${value}`)
}

/**
 * Reject anything that is not a plain branch name, so a revision expression
 * (`main^0`, `main~1`, `main@{1}`, `HEAD`) cannot become the base.
 * @param {unknown} value
 * @param {string} cwd - a directory git can run in (repo or not; check-ref-format is repo-independent).
 * @param {GitOptions} opts
 */
async function assertBaseBranch(value, cwd, opts) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError('dsh-roadmap-board: baseBranch must be a non-empty string')
  }
  // Explicit denylist first: these make a revision expression even where
  // check-ref-format is lenient, and HEAD is a ref but never a branch.
  if (REVISION_CHARS.test(value) || /\s/.test(value) || value === 'HEAD' || value.startsWith('-')) {
    throw new TypeError(`dsh-roadmap-board: invalid baseBranch: ${JSON.stringify(value)}`)
  }
  // Then let git decide the rest of the branch-name rules (no `..`, `//`,
  // trailing `.`/`.lock`, control characters, and so on).
  const format = await git(cwd, ['check-ref-format', '--branch', value], opts)
  const name = format.ok ? format.stdout.trim() : ''
  if (name === '' || name !== value) {
    throw new TypeError(`dsh-roadmap-board: invalid baseBranch: ${JSON.stringify(value)}`)
  }
}

/** @param {unknown} value */
function assertRoadmapPath(value) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError('dsh-roadmap-board: path must be a non-empty string')
  }
  if (value.startsWith('-') || value.includes('\0') || value.includes('\n')) {
    throw new TypeError(`dsh-roadmap-board: invalid path: ${JSON.stringify(value)}`)
  }
  const normalized = path.posix.normalize(value)
  if (path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../')) {
    throw new TypeError(`dsh-roadmap-board: path must stay inside the repository: ${JSON.stringify(value)}`)
  }
}

/** @param {string} text */
function firstLine(text) {
  return text.split('\n')[0]?.trim() ?? ''
}
