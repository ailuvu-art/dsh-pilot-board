/**
 * Multi-file `.roadmap/` Git tree plumbing & working-tree I/O (spec 2026-12-08 §3.2).
 *
 * Every Git command executes via `execFile('git', args, ...)` — never a shell —
 * with `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, and `GIT_TERMINAL_PROMPT=0`.
 * Base-branch commits build a clean tree in a temporary `GIT_INDEX_FILE`,
 * compare-and-swap `refs/heads/<baseBranch>` from `expected` (or a zero OID on
 * an unborn branch), and fast-forward the clean main checkout via `read-tree`.
 */
import { execFile } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { atomicWriteFile } from './atomic-write.mjs'
import { RoadmapError, fail } from './errors.mjs'
import {
  BUNDLE_FILE_BYTES_MAX,
  BUNDLE_TOTAL_BYTES_MAX,
  cachedHead,
  cachedTree,
  invalidBundle,
  parseBatchBlobs,
  rememberTree,
} from './git-tree-cache.mjs'
import { baseHead, branchHead, checkoutMatches, resolveProject, worktreeStatus } from './git.mjs'
import { isBundleFilePath } from './roadmap-bundle.mjs'

export { BUNDLE_FILE_BYTES_MAX, BUNDLE_TOTAL_BYTES_MAX } from './git-tree-cache.mjs'

/** Same values as git.mjs & git-commit.mjs: ASCII errors, no optional locks, never prompt. */
const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
const EXPECTED_EXIT_CODES = new Set([1, 128])
const DEFAULT_READ_TIMEOUT_MS = 5000

const REL_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/
const REL_PATH_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
function runRaw(cwd, args, { timeoutMs = 20_000, input, env, gitArgs } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      [...(gitArgs ?? []), ...args],
      { cwd, timeout: timeoutMs, env: { ...process.env, ...GIT_ENV, ...env }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: error === null, stdout: String(stdout), stderr: String(stderr) }),
    )
    if (input !== undefined) {
      child.stdin.on('error', () => {}) // A git that exits early reports through its exit code.
      child.stdin.end(input)
    }
  })
}

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
async function run(cwd, args, opts) {
  const res = await runRaw(cwd, args, opts)
  return { ok: res.ok, stdout: res.stdout.trim(), stderr: res.stderr.trim() }
}

/**
 * Strict git runner for read operations (`readBaseTree`): matches `src/core/git.mjs`
 * by throwing on timeouts, signals, spawn errors, maxBuffer overflows, or unexpected exit codes.
 * @returns {Promise<{ ok: boolean, stdout: any, stderr: any }>}
 */
function gitReadRaw(cwd, args, {
  timeoutMs = DEFAULT_READ_TIMEOUT_MS, env, gitArgs, maxBuffer = 16 * 1024 * 1024, input, encoding,
} = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...(gitArgs ?? []), ...args],
      {
        cwd,
        timeout: timeoutMs,
        env: { ...process.env, ...GIT_ENV, ...env },
        maxBuffer,
        windowsHide: true,
        ...(encoding === undefined ? {} : { encoding }),
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ ok: true, stdout, stderr })
          return
        }
        if (error.killed === true || error.signal != null || error.code === 'ETIMEDOUT') {
          reject(new Error(`dsh-pilot-board: git ${args[0]} timed out after ${timeoutMs}ms`))
          return
        }
        if (typeof error.code === 'number' && EXPECTED_EXIT_CODES.has(error.code)) {
          resolve({ ok: false, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        reject(new Error(`dsh-pilot-board: git ${args[0]} failed: ${error.message ?? String(error)}`))
      },
    )
    if (input !== undefined) {
      child.stdin.on('error', () => {}) // A git that exits early reports through its exit code.
      child.stdin.end(input)
    }
  })
}

const firstLine = text => String(text ?? '').split('\n')[0]?.trim() ?? ''

function assertAbsoluteDir(value, name) {
  if (typeof value !== 'string' || value === '' || !path.isAbsolute(value) || value.startsWith('-')) {
    throw new TypeError(`dsh-pilot-board: ${name} must be a non-empty absolute directory path`)
  }
}

function assertSafeRelPath(value, label = 'relative path') {
  if (typeof value !== 'string' || value === '' || value.startsWith('-') || !REL_PATH_RE.test(value)) {
    throw new TypeError(`dsh-pilot-board: invalid ${label}: ${JSON.stringify(value)}`)
  }
  for (const seg of value.split('/')) {
    if (seg === '.' || seg === '..' || !REL_SEGMENT_RE.test(seg)) {
      throw new TypeError(`dsh-pilot-board: invalid ${label}: ${JSON.stringify(value)}`)
    }
  }
  return value
}

/** Safe repo-relative path validation matching `assertRoadmapPath` in `src/core/git.mjs`. */
function assertRepoRelPath(value, label = 'path') {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`dsh-pilot-board: ${label} must be a non-empty string`)
  }
  if (value.startsWith('-') || value.startsWith('/') || value.includes('\\') || value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new TypeError(`dsh-pilot-board: invalid ${label}: ${JSON.stringify(value)}`)
  }
  for (const seg of value.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new TypeError(`dsh-pilot-board: ${label} must stay inside the repository: ${JSON.stringify(value)}`)
    }
  }
  const normalized = path.posix.normalize(value)
  if (path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../')) {
    throw new TypeError(`dsh-pilot-board: ${label} must stay inside the repository: ${JSON.stringify(value)}`)
  }
  return value
}

function normalizeFilesEntries(files) {
  const raw = files instanceof Map ? [...files.entries()] : Object.entries(files ?? {})
  const entries = []
  const seen = new Set()
  for (const [relPath, text] of raw) {
    assertSafeRelPath(relPath, 'bundle file path')
    if (typeof text !== 'string') {
      throw new TypeError(`dsh-pilot-board: content for ${relPath} must be a string`)
    }
    if (seen.has(relPath)) {
      throw new TypeError(`dsh-pilot-board: duplicate bundle file path: ${relPath}`)
    }
    seen.add(relPath)
    entries.push([relPath, text])
  }
  return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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

/** Verify an unborn checkout belongs to `commonDir` and points HEAD at `refs/heads/<baseBranch>`. */
async function unbornCheckoutMatches(root, commonDir, baseBranch, opts) {
  const actual = await resolveProject(root, opts)
  const realRoot = await fs.realpath(root).catch(() => null)
  if (!realRoot || actual?.commonDir !== commonDir || actual?.toplevel !== realRoot) return false
  const sym = await run(root, ['symbolic-ref', '--quiet', 'HEAD'], opts)
  if (!sym.ok || sym.stdout !== `refs/heads/${baseBranch}`) return false
  const head = await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], opts)
  return !head.ok
}

/**
 * Read every file under `<prefix>` as committed on `<baseBranch>` (works on bare repos and worktrees).
 * @param {string} commonDirOrCwd
 * @param {string} baseBranch
 * @param {string} [prefix='.roadmap']
 * @param {object} [opts]
 * @returns {Promise<{ commit: string, treeSha: string, files: Map<string, string> } | null>}
 */
export async function readBaseTree(commonDirOrCwd, baseBranch, prefix = '.roadmap', opts = {}) {
  assertAbsoluteDir(commonDirOrCwd, 'cwd')
  assertSafeRelPath(prefix, 'prefix')
  const commit = await cachedHead(commonDirOrCwd, baseBranch, opts)
  if (commit === null) return null
  const cacheKey = `${commonDirOrCwd}\0${baseBranch}\0${commit}\0${prefix}`
  const cached = cachedTree(cacheKey)
  if (cached !== undefined) {
    const hit = cached
    return hit === null ? null : { commit, treeSha: hit.treeSha, files: new Map(hit.files) }
  }

  // Trailing slash forces Git to resolve `<prefix>` strictly as a tree object in one call
  // (rejecting missing paths, blobs, and symlink blobs with exit code 1/128 -> null).
  const subSha = await gitReadRaw(commonDirOrCwd, ['rev-parse', '--verify', '--quiet', `${commit}:${prefix}/`], opts)
  const treeSha = subSha.stdout.trim()
  if (!subSha.ok || !/^[0-9a-f]{40,64}$/.test(treeSha)) {
    rememberTree(cacheKey, null)
    return null
  }

  const listed = await gitReadRaw(commonDirOrCwd, ['ls-tree', '-r', '-l', '-z', treeSha], opts)
  if (!listed.ok) {
    throw new Error(`dsh-pilot-board: git ls-tree failed for ${treeSha}: ${firstLine(listed.stderr) || 'unexpected exit'}`)
  }

  const entries = []
  let totalBytes = 0
  for (const record of listed.stdout.split('\0')) {
    if (record === '') continue
    const tabIdx = record.indexOf('\t')
    if (tabIdx < 0) continue
    const header = record.slice(0, tabIdx).trim().split(/\s+/)
    const relPath = record.slice(tabIdx + 1)
    const mode = header[0]
    const type = header[1]
    const blobSha = header[2]
    const rawSize = header[3]
    if (mode === '120000') {
      throw new RoadmapError('bundle-invalid', `Invalid .roadmap/ bundle: ${relPath} is a committed symbolic link.`, 422)
    }
    if (type !== 'blob' || !blobSha) continue
    const size = Number(rawSize)
    if (!Number.isInteger(size) || size < 0) {
      throw new Error(`dsh-pilot-board: git ls-tree reported no size for ${relPath}`)
    }
    if (size > BUNDLE_FILE_BYTES_MAX) {
      throw invalidBundle(relPath, `${relPath} is ${size} bytes; a .roadmap/ file may carry at most ${BUNDLE_FILE_BYTES_MAX} bytes.`)
    }
    totalBytes += size
    if (totalBytes > BUNDLE_TOTAL_BYTES_MAX) {
      throw invalidBundle('.roadmap', `the .roadmap/ bundle exceeds ${BUNDLE_TOTAL_BYTES_MAX} bytes.`)
    }
    entries.push({ relPath, blobSha })
  }

  const files = new Map()
  const shas = [...new Set(entries.map(entry => entry.blobSha))]
  if (shas.length > 0) {
    const batch = await gitReadRaw(commonDirOrCwd, ['cat-file', '--batch'], {
      ...opts,
      input: shas.map(sha => `${sha}\n`).join(''),
      encoding: 'buffer',
    })
    if (!batch.ok) {
      throw new Error(`dsh-pilot-board: git cat-file --batch failed: ${firstLine(batch.stderr) || 'unexpected exit'}`)
    }
    const blobs = parseBatchBlobs(batch.stdout, shas)
    for (const { relPath, blobSha } of entries) {
      const content = blobs.get(blobSha)
      if (content === undefined) {
        throw new Error(`dsh-pilot-board: git cat-file --batch has no blob for ${blobSha} (${relPath})`)
      }
      files.set(relPath, content)
    }
  }

  rememberTree(cacheKey, { treeSha, files })
  return { commit, treeSha, files: new Map(files) }
}

/** Walk `<root>/<relPrefix>` ensuring no segment is a symlink or non-directory. */
async function verifyPrefixWalk(root, prefix) {
  let walked = root
  for (const part of prefix.split('/')) {
    walked = path.join(walked, part)
    const info = await fs.lstat(walked).catch((err) => {
      if (err?.code === 'ENOENT') return null
      throw err
    })
    if (info === null) return { targetDir: path.join(root, prefix), exists: false }
    if (info.isSymbolicLink()) {
      throw fail('roadmap-invalid', `${prefix} crosses a symbolic link; operation refused.`)
    }
    if (!info.isDirectory()) {
      throw fail('roadmap-invalid', `${prefix} is not a directory.`)
    }
  }
  return { targetDir: walked, exists: true }
}

/** Recursively list all regular files under `baseDir`, rejecting any symlinks inside the subtree. */
async function collectSubtreeFiles(baseDir, currentRel = '') {
  const currentDir = currentRel === '' ? baseDir : path.join(baseDir, currentRel)
  const entries = await fs.readdir(currentDir, { withFileTypes: true })
  /** @type {string[]} */
  const found = []
  /** @type {string[]} */
  const dirs = []
  for (const entry of entries) {
    const rel = currentRel === '' ? entry.name : `${currentRel}/${entry.name}`
    const full = path.join(baseDir, rel)
    const info = await fs.lstat(full)
    if (info.isSymbolicLink()) {
      throw fail('roadmap-invalid', `${rel} inside roadmap directory is a symbolic link; operation refused.`)
    }
    if (info.isDirectory()) {
      const sub = await collectSubtreeFiles(baseDir, rel)
      found.push(...sub.files)
      dirs.push(...sub.dirs, rel)
    } else if (info.isFile()) {
      found.push(rel)
    }
  }
  return { files: found, dirs }
}

/**
 * Read `<root>/<prefix>/**` from disk when `manifest.json` exists, else `null`.
 * Refuses symlinks anywhere along or inside `<root>/<prefix>`.
 * @param {string} root
 * @param {string} [prefix='.roadmap']
 * @returns {Promise<Map<string, string> | null>}
 */
export async function readWorktreeTree(root, prefix = '.roadmap') {
  assertAbsoluteDir(root, 'root')
  assertSafeRelPath(prefix, 'prefix')
  const { targetDir, exists } = await verifyPrefixWalk(root, prefix)
  if (!exists) return null

  const { files } = await collectSubtreeFiles(targetDir)
  if (!files.includes('manifest.json')) return null

  const map = new Map()
  let totalBytes = 0
  for (const rel of files.sort()) {
    const full = path.join(targetDir, rel)
    const info = await fs.stat(full)
    if (info.size > BUNDLE_FILE_BYTES_MAX) {
      throw invalidBundle(rel, `${rel} is ${info.size} bytes; a .roadmap/ file may carry at most ${BUNDLE_FILE_BYTES_MAX} bytes.`)
    }
    totalBytes += info.size
    if (totalBytes > BUNDLE_TOTAL_BYTES_MAX) {
      throw invalidBundle('.roadmap', `the .roadmap/ bundle exceeds ${BUNDLE_TOTAL_BYTES_MAX} bytes.`)
    }
    const content = await fs.readFile(full, 'utf8')
    map.set(rel, content)
  }
  return map
}

/**
 * Atomically write every `[relPath, text]` under `<root>/<prefix>/` and prune
 * stale files inside `<root>/<prefix>` absent from `filesMap`.
 * Refuses symlinks anywhere along or inside `<root>/<prefix>`.
 * @param {string} root
 * @param {Map<string, string> | Record<string, string>} filesMap
 * @param {string} [prefix='.roadmap']
 * @returns {Promise<{ filesWritten: number }>}
 */
export async function writeWorktreeTree(root, filesMap, prefix = '.roadmap') {
  assertAbsoluteDir(root, 'root')
  assertSafeRelPath(prefix, 'prefix')
  const entries = normalizeFilesEntries(filesMap)
  const { targetDir, exists } = await verifyPrefixWalk(root, prefix)

  const existing = exists ? await collectSubtreeFiles(targetDir) : { files: [], dirs: [] }
  await fs.mkdir(targetDir, { recursive: true })

  // Verify no intermediate parent directory for new files is a symlink or file
  const keepSet = new Set()
  for (const [relPath, text] of entries) {
    keepSet.add(relPath)
    const parts = relPath.split('/')
    let dir = targetDir
    for (let i = 0; i < parts.length - 1; i += 1) {
      dir = path.join(dir, parts[i])
      const info = await fs.lstat(dir).catch((err) => {
        if (err?.code === 'ENOENT') return null
        throw err
      })
      if (info !== null) {
        if (info.isSymbolicLink()) throw fail('roadmap-invalid', `${prefix}/${relPath} crosses a symbolic link; write refused.`)
        if (!info.isDirectory()) throw fail('roadmap-invalid', `${prefix}/${parts.slice(0, i + 1).join('/')} is not a directory.`)
      } else {
        await fs.mkdir(dir, { recursive: true })
      }
    }
    const dest = path.join(targetDir, relPath)
    const destInfo = await fs.lstat(dest).catch((err) => {
      if (err?.code === 'ENOENT') return null
      throw err
    })
    if (destInfo?.isSymbolicLink()) {
      throw fail('roadmap-invalid', `${prefix}/${relPath} is a symbolic link; write refused.`)
    }
    await atomicWriteFile(dest, text)
  }

  // Only the files this bundle owns are pruned: a hand-written `.roadmap/README.md`
  // is not part of the bundle and must survive the export.
  for (const rel of existing.files) {
    if (isBundleFilePath(rel) && !keepSet.has(rel)) {
      await fs.unlink(path.join(targetDir, rel)).catch((err) => {
        if (err?.code !== 'ENOENT') throw err
      })
    }
  }

  // Clean up empty subdirectories deepest-first
  for (const dirRel of existing.dirs.sort((a, b) => b.length - a.length)) {
    await fs.rmdir(path.join(targetDir, dirRel)).catch(() => {})
  }

  return { filesWritten: entries.length }
}

/**
 * Commit a multi-file `<prefix>/**` bundle (and optional root `removePaths`)
 * onto `<baseBranch>` via Git plumbing in a scratch index, pinned to `expected`.
 * Supports `expected === null` when `<baseBranch>` is an unborn branch.
 *
 * Returns `treeSha` representing the `<prefix>` subtree SHA (`<commit>:<prefix>^{tree}`).
 */
export async function commitTreeToBase(
  root,
  { commonDir, baseBranch, prefix = '.roadmap', files, removePaths = [], expected, message },
  opts = {},
) {
  assertAbsoluteDir(root, 'root')
  assertAbsoluteDir(commonDir, 'commonDir')
  assertSafeRelPath(prefix, 'prefix')
  if (typeof message !== 'string' || message.trim() === '') {
    throw new TypeError('dsh-pilot-board: commit message must be a non-empty string')
  }
  if (expected !== null && (typeof expected !== 'string' || !/^[0-9a-f]{40,64}$/.test(expected))) {
    throw new TypeError(`dsh-pilot-board: expected must be a full commit sha or null: ${JSON.stringify(expected)}`)
  }
  const entries = normalizeFilesEntries(files)
  const cleanRemovals = removePaths.map(p => assertRepoRelPath(p, 'removePath'))

  const tip = await branchHead(root, baseBranch, opts)
  const status = await worktreeStatus(root, opts)
  const busy = busyReason(status, baseBranch)
  if (busy !== null) return refusal('busy', busy)

  if (tip !== expected) {
    return refusal('moved', `${baseBranch} moved from ${expected === null ? 'unborn' : expected.slice(0, 7)} to ${tip === null ? 'unborn' : tip.slice(0, 7)}`)
  }

  if (expected === null) {
    if (!(await unbornCheckoutMatches(root, commonDir, baseBranch, opts))) {
      return refusal('busy', `the main working tree is not on unborn ${baseBranch}`)
    }
    const prefixInfo = await fs.lstat(path.join(root, prefix)).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
    if (prefixInfo !== null) {
      return refusal('busy', `the main working tree already contains untracked ${prefix}`)
    }
  } else {
    const realRoot = await fs.realpath(root).catch(() => root)
    if (!(await checkoutMatches(realRoot, commonDir, baseBranch, expected, opts))) {
      return refusal('busy', `the main working tree is not at ${baseBranch} ${expected.slice(0, 7)}`)
    }
    const untrackedInPrefix = await run(root, ['ls-files', '--others', '--', prefix], opts)
    if (!untrackedInPrefix.ok || untrackedInPrefix.stdout !== '') {
      return refusal('busy', `the main working tree has untracked files under ${prefix}`)
    }
  }

  const scratch = fsSync.mkdtempSync(path.join(os.tmpdir(), 'rb-tree-commit-'))
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }

    if (expected !== null) {
      const read = await run(root, ['read-tree', expected], { ...opts, env })
      if (!read.ok) return refusal('busy', `git read-tree failed: ${read.stderr}`)
      // Remove only bundle-owned paths that left the bundle. Anything else under
      // `<prefix>` (a hand-written README, an editor backup) is not ours to delete.
      const keep = new Set(entries.map(([relPath]) => `${prefix}/${relPath}`))
      const listed = await run(root, ['ls-tree', '-r', '-z', '--name-only', `${expected}:${prefix}`], opts)
      const stale = listed.ok
        ? listed.stdout.split('\0')
          .filter(path => path !== '')
          // Names from `<commit>:<prefix>` are relative to the subtree.
          .map(path => `${prefix}/${path}`)
          .filter(path => isBundleFilePath(path.slice(prefix.length + 1)))
          .filter(path => !keep.has(path))
        : []
      const rmTargets = [...stale, ...cleanRemovals]
      if (rmTargets.length > 0) {
        const removed = await run(root, ['rm', '--cached', '--ignore-unmatch', '--', ...rmTargets], { ...opts, env })
        if (!removed.ok) return refusal('busy', `git rm --cached failed: ${removed.stderr}`)
      }
    }

    for (const [relPath, text] of entries) {
      const blob = await run(root, ['hash-object', '-w', '--stdin'], { ...opts, input: text })
      if (!blob.ok) return refusal('busy', `git hash-object failed: ${blob.stderr}`)
      const added = await run(
        root,
        ['update-index', '--add', '--cacheinfo', `100644,${blob.stdout},${prefix}/${relPath}`],
        { ...opts, env },
      )
      if (!added.ok) return refusal('busy', `git update-index failed: ${added.stderr}`)
    }

    const rootTree = await run(root, ['write-tree'], { ...opts, env })
    if (!rootTree.ok) return refusal('busy', `git write-tree failed: ${rootTree.stderr}`)

    let subTreeSha = null
    if (entries.length > 0) {
      const subTree = await run(root, ['write-tree', `--prefix=${prefix}/`], { ...opts, env })
      if (!subTree.ok) return refusal('busy', `git write-tree --prefix failed: ${subTree.stderr}`)
      subTreeSha = subTree.stdout
    }

    if (expected !== null) {
      const existingTree = await run(root, ['rev-parse', '--verify', `${expected}^{tree}`], opts)
      if (existingTree.ok && existingTree.stdout === rootTree.stdout) {
        return { ok: true, commit: expected, treeSha: subTreeSha, noop: true, warnings: [] }
      }
    }

    const commitArgs = expected === null
      ? ['commit-tree', rootTree.stdout, '-m', message]
      : ['commit-tree', rootTree.stdout, '-p', expected, '-m', message]
    const committed = await run(root, commitArgs, opts)
    if (!committed.ok) return refusal('busy', `building the commit failed: ${committed.stderr}`)

    const zeroOid = '0'.repeat(committed.stdout.length)
    const moved = await run(
      root,
      ['update-ref', '-m', message, `refs/heads/${baseBranch}`, committed.stdout, expected ?? zeroOid],
      opts,
    )
    if (!moved.ok) return refusal('moved', `${baseBranch} moved while committing: ${moved.stderr}`)

    const warnings = []
    const syncArgs = expected === null
      ? ['read-tree', '--reset', '-u', committed.stdout]
      : ['read-tree', '-m', '-u', expected, committed.stdout]
    const sync = await run(root, syncArgs, opts)
    if (!sync.ok) {
      warnings.push(`Committed ${committed.stdout.slice(0, 7)}, but updating the main checkout failed: ${sync.stderr}. Run \`git reset --keep HEAD\` in ${root} after checking it.`)
    }

    return { ok: true, commit: committed.stdout, treeSha: subTreeSha, noop: false, warnings }
  } finally {
    fsSync.rmSync(scratch, { recursive: true, force: true })
  }
}
