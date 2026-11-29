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

/* ── merging approved work (spec 2026-11-28-integrate-on-approval) ──────── */

/** Rebase and merge can take longer than a read. */
const INTEGRATION_TIMEOUT_MS = 120_000
/** @param {GitOptions} opts */
const slow = opts => ({ ...opts, timeoutMs: Math.max(opts.timeoutMs ?? 0, INTEGRATION_TIMEOUT_MS) })

/** A task branch name, refused when it could become an option or a revision expression. @returns {string} */
function assertBranchName(branch) {
  if (typeof branch !== 'string' || branch === '' || branch === 'HEAD' || branch.startsWith('-') || REVISION_CHARS.test(branch) || /\s/.test(branch)) {
    throw new TypeError(`dsh-roadmap-board: invalid branch: ${JSON.stringify(branch)}`)
  }
  return branch
}

/** Paths with unresolved conflicts. */
async function unmergedPaths(dir, opts) {
  const res = await git(dir, ['diff', '--name-only', '--diff-filter=U'], opts)
  return res.ok ? res.stdout.split('\n').map(line => line.trim()).filter(Boolean) : []
}

/**
 * Integration preconditions of one working tree.
 * @param {string} dir @param {GitOptions} [opts]
 * @returns {Promise<{ exists: boolean, branch: string|null, dirty: string[], operation: 'merge'|'rebase'|'cherry-pick'|null }>}
 */
export async function worktreeStatus(dir, opts = {}) {
  assertDirectory(dir, 'dir')
  const missing = { exists: false, branch: null, dirty: [], operation: null }
  if (!(await fs.stat(dir).then(info => info.isDirectory(), () => false))) return missing
  const top = await git(dir, ['rev-parse', '--show-toplevel'], opts)
  if (!top.ok) return missing
  // A directory inside another tree must not report that tree's status.
  const [real, topReal] = await Promise.all([fs.realpath(dir), fs.realpath(top.stdout.trim()).catch(() => null)])
  if (real !== topReal) return missing
  const sym = await git(dir, ['symbolic-ref', '--quiet', 'HEAD'], opts)
  const ref = sym.ok ? sym.stdout.trim() : null
  const status = await git(dir, ['status', '--porcelain=v1', '--untracked-files=no'], opts)
  const dirty = status.ok ? status.stdout.split('\n').map(line => line.slice(3).trim()).filter(Boolean) : ['(git status failed)']
  /** @type {'merge'|'rebase'|'cherry-pick'|null} */
  let operation = null
  for (const [name, kind] of [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick']]) {
    const marker = await git(dir, ['rev-parse', '--git-path', name], opts)
    if (!marker.ok) continue
    if (await fs.lstat(path.resolve(dir, marker.stdout.trim())).then(() => true, () => false)) {
      operation = /** @type {any} */ (kind)
      break
    }
  }
  return { exists: true, branch: ref?.startsWith('refs/heads/') ? ref.slice(11) : null, dirty, operation }
}

/** A missing path is harmless; an occupied path must be the exact registered checkout. */
export async function integrationWorktree(root, dir, commonDir, branch, opts = {}) {
  if (!(await fs.lstat(dir).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error }))) return null
  const actual = await resolveProject(dir, opts)
  const real = await fs.realpath(dir)
  if (actual?.commonDir !== commonDir || actual?.toplevel !== real || real === root) return false
  const list = await git(root, ['worktree', 'list', '--porcelain', '-z'], opts)
  if (!list.ok) throw new Error(`git worktree list failed: ${firstLine(list.stderr)}`)
  for (const entry of list.stdout.split('\0\0')) {
    const fields = entry.split('\0')
    if (!fields[0]?.startsWith('worktree ') || !fields.includes(`branch refs/heads/${branch}`)) continue
    if (await canonicalPath(fields[0].slice(9)) === real) return real
  }
  return false
}

export async function checkoutMatches(dir, commonDir, branch, tip, opts = {}) {
  const actual = await resolveProject(dir, opts)
  if (actual?.commonDir !== commonDir || actual?.toplevel !== dir) return false
  const ref = await git(dir, ['symbolic-ref', '--quiet', 'HEAD'], opts)
  if (!ref.ok || ref.stdout.trim() !== `refs/heads/${branch}`) return false
  const head = await git(dir, ['rev-parse', '--verify', 'HEAD'], opts)
  return head.ok && head.stdout.trim() === tip
}

/** Full sha of a local branch, or null. */
export async function branchHead(dir, branch, opts = {}) {
  assertDirectory(dir, 'dir')
  return refCommit(dir, assertBranchName(branch), opts)
}

/** Whether `branch` is already contained in `baseBranch`. */
export async function isAncestor(dir, branch, baseBranch, opts = {}) {
  assertDirectory(dir, 'dir')
  await assertBaseBranch(baseBranch, dir, opts)
  const res = await git(dir, ['merge-base', '--is-ancestor', `refs/heads/${assertBranchName(branch)}`, `refs/heads/${baseBranch}`], opts)
  return res.ok
}

/** Whether the full sha `commit` is `baseBranch`'s head or one of its ancestors. */
export async function commitInBranch(dir, commit, baseBranch, opts = {}) {
  assertDirectory(dir, 'dir')
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) throw new TypeError('commit must be a full hex sha')
  await assertBaseBranch(baseBranch, dir, opts)
  const res = await git(dir, ['merge-base', '--is-ancestor', commit, `refs/heads/${baseBranch}`], opts)
  return res.ok
}

/** Local branches not contained in `baseBranch`. */
export async function unmergedBranches(dir, baseBranch, opts = {}) {
  assertDirectory(dir, 'dir')
  await assertBaseBranch(baseBranch, dir, opts)
  // Full refname: %(refname:short) turns into heads/<x> when a tag shares the name.
  const res = await git(dir, ['for-each-ref', `--no-merged=refs/heads/${baseBranch}`, '--format=%(refname)', 'refs/heads/'], opts)
  // A failed lookup must not read as "everything is merged".
  if (!res.ok) throw new Error(`dsh-roadmap-board: git for-each-ref failed: ${firstLine(res.stderr)}`)
  return res.stdout.split('\n').map(line => line.trim()).filter(Boolean).map(ref => ref.replace(/^refs\/heads\//, ''))
}

/**
 * Refuse to start when another merge, rebase or cherry-pick is in progress,
 * so a user's half-resolved work is never aborted by this plugin.
 * @returns {string|null} the refusal message, or null to go ahead.
 */
function busyMessage(dir, status) {
  return status.operation === null ? null : `A ${status.operation} is already in progress in ${dir}; finish or abort it first.`
}

/** Abort a stopped operation of this kind, if its marker exists. */
async function abortOwn(dir, kind, opts) {
  if ((await worktreeStatus(dir, opts)).operation !== kind) return
  const result = await git(dir, [kind, '--abort'], opts)
  if (!result.ok || (await worktreeStatus(dir, opts)).operation === kind) {
    throw new Error(`git ${kind} --abort failed in ${dir}: ${firstLine(result.stderr) || 'operation still in progress'}; inspect the checkout before retrying.`)
  }
}

/**
 * Run a merge or rebase that the caller checked was not already in progress,
 * so any marker of this kind afterwards belongs to this call and is aborted —
 * also when git throws (timeout, unexpected exit code); that error is rethrown.
 * @param {'merge'|'rebase'} kind
 */
async function runOwnOperation(dir, args, kind, opts) {
  let outcome
  try {
    const res = await git(dir, args, opts)
    outcome = { res, conflicts: res.ok ? [] : await unmergedPaths(dir, opts) }
  } catch (err) {
    await abortOwn(dir, kind, opts).catch(abort => { throw new Error(`${err.message}; ${abort.message}`) })
    throw err
  }
  if (!outcome.res.ok) {
    await abortOwn(dir, kind, opts).catch(abort => {
      throw new Error([firstLine(outcome.res.stderr), ...outcome.conflicts, abort.message].filter(Boolean).join('\n'))
    })
  }
  return outcome
}

/**
 * Rebase the worktree's branch onto the base branch. A stop is aborted, so the
 * worktree is as before. Refused, without touching anything, while another
 * operation is in progress there.
 */
export async function rebaseOnto(worktree, baseBranch, opts = {}) {
  assertDirectory(worktree, 'worktree')
  await assertBaseBranch(baseBranch, worktree, opts)
  const o = slow(opts)
  const busy = busyMessage(worktree, await worktreeStatus(worktree, o))
  if (busy !== null) return { ok: false, changed: false, conflicts: [], message: busy }
  if (opts.taskTip && !(await checkoutMatches(worktree, opts.commonDir, opts.taskBranch, opts.taskTip, o))) {
    throw new Error('The task checkout or commit changed before rebase.')
  }
  const before = opts.taskTip ?? (await git(worktree, ['rev-parse', 'HEAD'], o)).stdout.trim()
  const { res, conflicts } = await runOwnOperation(worktree, ['rebase', opts.baseTip ?? `refs/heads/${baseBranch}`], 'rebase', o)
  if (!res.ok) {
    return { ok: false, changed: false, conflicts, message: firstLine(res.stderr) || firstLine(res.stdout) }
  }
  const after = (await git(worktree, ['rev-parse', 'HEAD'], o)).stdout.trim()
  return { ok: true, changed: before !== after, tip: after, conflicts: [] }
}

/**
 * `merge --no-ff` in the main working tree. A stop is aborted. Refused, without
 * running git merge, while another operation is in progress or tracked files
 * have uncommitted changes.
 */
export async function mergeNoFf(root, branch, message, opts = {}) {
  assertDirectory(root, 'root')
  const name = assertBranchName(branch)
  const o = slow(opts)
  const status = await worktreeStatus(root, o)
  const busy = busyMessage(root, status)
  if (busy !== null) return { ok: false, commit: null, conflicts: [], message: busy }
  if (status.dirty.length > 0) {
    return { ok: false, commit: null, conflicts: [], message: `${root} has uncommitted changes: ${status.dirty.join(', ')}` }
  }
  if (opts.baseTip && !(await checkoutMatches(root, opts.commonDir, opts.baseBranch, opts.baseTip, o))) {
    throw new Error('The base checkout or commit changed before merge.')
  }
  const { res, conflicts } = await runOwnOperation(root, ['merge', '--no-ff', '--no-edit', '-m', String(message), opts.taskTip ?? `refs/heads/${name}`], 'merge', o)
  if (!res.ok) {
    return { ok: false, commit: null, conflicts, message: firstLine(res.stderr) || firstLine(res.stdout) }
  }
  const head = await git(root, ['rev-parse', 'HEAD'], o)
  return { ok: true, commit: head.stdout.trim(), conflicts: [] }
}

/** `git worktree remove` without --force: git refuses a dirty or locked tree. */
export async function removeWorktree(root, dir, opts = {}) {
  assertDirectory(root, 'root')
  assertDirectory(dir, 'dir')
  const res = await git(root, ['worktree', 'remove', dir], opts)
  return { ok: res.ok, message: res.ok ? '' : firstLine(res.stderr) || 'git worktree remove refused' }
}

/** Do not bypass Git's checked-out branch safeguard on the CAS path. */
async function deleteExactBranch(root, branch, opts) {
  const list = await git(root, ['worktree', 'list', '--porcelain', '-z'], opts)
  if (!list.ok || list.stdout.split('\0').includes(`branch refs/heads/${branch}`)) {
    return { ok: false, stderr: 'branch is checked out or registration could not be read' }
  }
  if (!(await checkoutMatches(root, opts.commonDir, opts.baseBranch, opts.baseTip, opts)) ||
      !(await commitInBranch(root, opts.taskTip, opts.baseBranch, opts))) {
    return { ok: false, stderr: 'base checkout changed or does not contain the task tip' }
  }
  const baseBranch = assertBranchName(opts.baseBranch)
  return git(root, ['update-ref', '--stdin'], { ...opts, input: `verify refs/heads/${baseBranch} ${opts.baseTip}\ndelete refs/heads/${branch} ${opts.taskTip}\n` })
}

/** `git branch -d`: git refuses an unmerged or checked-out branch. */
export async function deleteBranch(root, branch, opts = {}) {
  assertDirectory(root, 'root')
  const name = assertBranchName(branch)
  // The caller has proved base ancestry; CAS prevents deleting an updated tip.
  const res = opts.taskTip
    ? await deleteExactBranch(root, name, opts)
    : await git(root, ['branch', '-d', name], opts)
  return { ok: res.ok, message: res.ok ? '' : firstLine(res.stderr) || 'git branch -d refused' }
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
 * @param {GitOptions & { maxBuffer?: number, extraExitCodes?: number[], input?: string }} opts - `extraExitCodes`: more exit codes reported as `ok: false` for this call only.
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>}
 * @throws {Error} on timeout, or when git could not run or died from a signal.
 */
async function git(cwd, args, opts) {
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  try {
    const result = execFileAsync('git', [...(opts.gitArgs ?? []), ...args], {
      cwd,
      timeout,
      maxBuffer: opts.maxBuffer ?? 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...GIT_ENV },
    })
    if (opts.input !== undefined) {
      result.child.stdin.on('error', () => {}) // Git reports a failed command through its exit code.
      result.child.stdin.end(opts.input)
    }
    const { stdout, stderr } = await result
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
