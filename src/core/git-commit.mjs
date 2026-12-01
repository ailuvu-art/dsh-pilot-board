/**
 * Commit one file to the base branch, pinned to the commit the change was
 * drafted on (spec 2026-12-01-master-agent §4). The commit is built with
 * plumbing in a scratch index, the branch moves by compare-and-swap from
 * `expected`, then the clean main checkout is fast-forwarded with a two-tree
 * read-tree. Nothing changes when the base moved or the checkout is busy.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { branchHead, checkoutMatches, worktreeStatus } from './git.mjs'

/** Same values as git.mjs GIT_ENV: ASCII errors, no optional locks, never prompt. */
const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
function run(cwd, args, { timeoutMs = 20_000, input, env } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, timeout: timeoutMs, env: { ...process.env, ...GIT_ENV, ...env }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: error === null, stdout: String(stdout).trim(), stderr: String(stderr).trim() }))
    if (input !== undefined) {
      child.stdin.on('error', () => {}) // A git that exits early reports through its exit code.
      child.stdin.end(input)
    }
  })
}

const refusal = (code, reason) => ({ ok: false, code, reason })

/** Why the main checkout cannot take a commit now, or null. */
function busyReason(status, baseBranch) {
  if (!status.exists) return 'the main working tree is missing'
  if (status.operation !== null) return `a ${status.operation} is in progress in the main working tree`
  if (status.branch !== baseBranch) return `the main working tree is on ${status.branch ?? 'a detached HEAD'}, not ${baseBranch}`
  if (status.dirty.length > 0) return `the main working tree has uncommitted changes: ${status.dirty.slice(0, 5).join(', ')}`
  return null
}

export async function commitFileToBase(root, { commonDir, baseBranch, filePath, text, expected, message }, opts = {}) {
  const busy = busyReason(await worktreeStatus(root, opts), baseBranch)
  if (busy !== null) return refusal('busy', busy)
  const tip = await branchHead(root, baseBranch, opts)
  if (tip !== expected) return refusal('moved', `${baseBranch} moved from ${String(expected).slice(0, 7)} to ${String(tip).slice(0, 7)}`)
  if (!(await checkoutMatches(root, commonDir, baseBranch, expected, opts))) return refusal('busy', `the main working tree is not at ${baseBranch} ${String(expected).slice(0, 7)}`)
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-commit-'))
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }
    const blob = await run(root, ['hash-object', '-w', '--stdin'], { ...opts, input: text })
    if (!blob.ok) return refusal('busy', `git hash-object failed: ${blob.stderr}`)
    const read = await run(root, ['read-tree', expected], { ...opts, env })
    const add = read.ok ? await run(root, ['update-index', '--add', '--cacheinfo', `100644,${blob.stdout},${filePath}`], { ...opts, env }) : read
    const tree = add.ok ? await run(root, ['write-tree'], { ...opts, env }) : add
    const commit = tree.ok ? await run(root, ['commit-tree', tree.stdout, '-p', expected, '-m', message], opts) : tree
    if (!commit.ok) return refusal('busy', `building the commit failed: ${commit.stderr}`)
    const moved = await run(root, ['update-ref', '-m', message, `refs/heads/${baseBranch}`, commit.stdout, expected], opts)
    if (!moved.ok) return refusal('moved', `${baseBranch} moved while committing: ${moved.stderr}`)
    const warnings = []
    const sync = await run(root, ['read-tree', '-m', '-u', expected, commit.stdout], opts)
    if (!sync.ok) warnings.push(`Committed ${commit.stdout.slice(0, 7)}, but updating the main checkout failed: ${sync.stderr}. Run \`git reset --keep HEAD\` in ${root} after checking it.`)
    return { ok: true, commit: commit.stdout, warnings }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * The parents of one commit, or null when it cannot be read.
 * @param {string} cwd
 * @param {string} commit - a full hex sha (never a revision expression or option).
 * @returns {Promise<string[] | null>}
 */
export async function commitParents(cwd, commit, opts = {}) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) return null
  const listed = await run(cwd, ['rev-list', '--parents', '-n', '1', commit], opts)
  if (!listed.ok || listed.stdout === '') return null
  return listed.stdout.split(/\s+/).slice(1)
}
