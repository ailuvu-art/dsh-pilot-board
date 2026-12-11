/**
 * The latest spec and plan documents a milestone pilot committed on its branch
 * (M18.1). The board does not render Markdown; it only names the two files so
 * the client can open them in DSH Preview. A file inherited from the base
 * branch, an uncommitted draft, or a deleted document is never offered: the
 * plan gate keeps its plain-text disclosure instead.
 *
 * Every query is a literal `git` argv array run with `execFile` and `-C` into
 * the pilot worktree. Read-only queries set `GIT_OPTIONAL_LOCKS=0`; any failure
 * answers `null` rather than failing the pilot view.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Where Superpowers keeps a milestone's design and plan documents. */
export const PILOT_DOCUMENT_DIRECTORIES = Object.freeze({
  spec: 'docs/superpowers/specs',
  plan: 'docs/superpowers/plans',
})

const GIT_ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
const MAX_STDOUT = 1024 * 1024

async function gitOutput(worktree, args, timeoutMs) {
  const { stdout } = await execFileAsync('git', ['-C', worktree, ...args], {
    timeout: timeoutMs,
    maxBuffer: MAX_STDOUT,
    env: { ...process.env, ...GIT_ENV },
  })
  return stdout
}

/** Files tracked at HEAD under one directory, relative to the worktree root. */
async function trackedMarkdown(worktree, directory, timeoutMs) {
  const stdout = await gitOutput(worktree, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', directory], timeoutMs)
  const prefix = `${directory}/`
  return new Set(stdout.split('\0').filter(path => path.startsWith(prefix) && path.toLowerCase().endsWith('.md')))
}

/**
 * The file whose latest add, modify, or rename is newest on the pilot branch.
 * `git log` lists commits newest first, so the first time a path appears is its
 * latest change; a tie inside one commit falls back to the greatest filename
 * (Superpowers names documents date-first).
 */
async function latestFile(worktree, baseBranch, directory, timeoutMs) {
  const tracked = await trackedMarkdown(worktree, directory, timeoutMs)
  if (tracked.size === 0) return null

  const base = (await gitOutput(worktree, ['merge-base', `refs/heads/${baseBranch}`, 'HEAD'], timeoutMs)).trim()
  if (!/^[0-9a-f]{40,64}$/.test(base)) return null

  const log = await gitOutput(worktree, [
    '-c', 'core.quotePath=false',
    'log', '--no-merges', '--diff-filter=AMR', '--name-only', '--format=commit %H',
    `${base}..HEAD`, '--', directory,
  ], timeoutMs)

  const rank = new Map()
  let commit = 0
  for (const line of log.split('\n')) {
    if (line === '') continue
    if (line.startsWith('commit ')) { commit += 1; continue }
    if (!tracked.has(line) || rank.has(line)) continue
    rank.set(line, commit)
  }
  if (rank.size === 0) return null
  // Newest commit first; inside one commit the greatest date-first filename wins.
  return [...rank.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))[0][0]
}

/**
 * Resolve both documents of a pilot worktree.
 * @param {{ worktree?: string, baseBranch?: string, timeoutMs?: number }} input
 * @returns {Promise<{ spec: string|null, plan: string|null }>} worktree-relative paths.
 */
export async function pilotDocuments({ worktree, baseBranch, timeoutMs = 5000 } = {}) {
  if (typeof worktree !== 'string' || worktree === '' || typeof baseBranch !== 'string' || baseBranch === '') {
    return { spec: null, plan: null }
  }
  const [spec, plan] = await Promise.all(Object.values(PILOT_DOCUMENT_DIRECTORIES).map(async directory => {
    try {
      return await latestFile(worktree, baseBranch, directory, timeoutMs)
    } catch {
      return null
    }
  }))
  return { spec, plan }
}
