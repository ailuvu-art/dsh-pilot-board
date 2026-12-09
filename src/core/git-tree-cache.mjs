/**
 * Bounded, commit-keyed cache and `git cat-file --batch` parsing for
 * `readBaseTree` (src/core/git-tree.mjs). Split out to keep that module small.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { baseHead } from './git.mjs'

/** A few commits of tree snapshots: status reads repeat at the same commit. */
const CACHE_LIMIT = 32

const treeCache = new Map()
const headCache = new Map()

/** Bounded map with FIFO eviction. */
function remember(cache, key, value) {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
}

/** The directory whose refs describe `baseBranch`, or null for a linked-worktree root. */
async function refStorageDir(cwdOrCommonDir) {
  const dotGit = path.join(cwdOrCommonDir, '.git')
  const info = await fs.stat(dotGit).catch(() => null)
  if (info?.isDirectory()) return dotGit
  if (info !== null) return null // a `.git` file links a worktree: do not guess at its common dir
  const head = await fs.stat(path.join(cwdOrCommonDir, 'HEAD')).catch(() => null)
  return head?.isFile() === true ? cwdOrCommonDir : null
}

/**
 * Ref storage changes whenever a branch moves (a loose ref is replaced, or
 * `packed-refs`/the reftable list is rewritten). The content digest is part of
 * the fingerprint too, so an in-place rewrite that keeps the same timestamps
 * still misses. Comparing it lets a repeated read skip even the head lookup.
 */
async function refFingerprint(dir, baseBranch) {
  const candidates = [
    path.join(dir, 'refs', 'heads', ...baseBranch.split('/')),
    path.join(dir, 'packed-refs'),
    path.join(dir, 'reftable', 'tables.list'),
  ]
  const parts = []
  for (const file of candidates) {
    const [info, content] = await Promise.all([
      fs.stat(file).catch(() => null),
      fs.readFile(file).catch(() => null),
    ])
    const stat = info === null ? 'missing' : `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`
    const digest = content === null ? 'none' : createHash('sha256').update(content).digest('hex')
    parts.push(`${stat}:${digest}`)
  }
  return parts.join('|')
}

/** `baseHead` plus a ref fingerprint, so an unchanged branch costs no process. */
export async function cachedHead(cwdOrCommonDir, baseBranch, opts) {
  const dir = await refStorageDir(cwdOrCommonDir)
  if (dir === null) return baseHead(cwdOrCommonDir, baseBranch, opts)
  const key = `${cwdOrCommonDir}\0${baseBranch}`
  const fingerprint = await refFingerprint(dir, baseBranch)
  const known = headCache.get(key)
  if (known !== undefined && known.fingerprint === fingerprint) return known.commit
  const commit = await baseHead(cwdOrCommonDir, baseBranch, opts)
  remember(headCache, key, { commit, fingerprint })
  return commit
}

/** A cached `{ treeSha, files }` (or `null`) for one key, or `undefined` on a miss. */
export function cachedTree(key) {
  return treeCache.get(key)
}

/** Remember one tree result; the commit is part of the key, so content cannot go stale. */
export function rememberTree(key, value) {
  remember(treeCache, key, value)
}

/**
 * Parse a `git cat-file --batch` stream (`<sha> blob <size>\n<content>\n`, or
 * `<sha> missing\n`) into `sha -> content`. Missing records are omitted.
 */
export function parseBatchBlobs(buffer, shas) {
  const blobs = new Map()
  let offset = 0
  for (const sha of shas) {
    const newline = buffer.indexOf(0x0a, offset)
    if (newline < 0) throw new Error('dsh-pilot-board: git cat-file --batch ended unexpectedly')
    const header = buffer.toString('utf8', offset, newline)
    offset = newline + 1
    const [, type, rawSize] = header.split(' ')
    if (type === 'missing') continue
    if (type !== 'blob') throw new Error(`dsh-pilot-board: git cat-file --batch answered ${header} for ${sha}`)
    const size = Number(rawSize)
    if (!Number.isInteger(size) || size < 0 || offset + size > buffer.length) {
      throw new Error(`dsh-pilot-board: git cat-file --batch truncated ${sha}`)
    }
    blobs.set(sha, buffer.toString('utf8', offset, offset + size))
    offset += size
    if (buffer[offset] === 0x0a) offset += 1
  }
  return blobs
}
