/**
 * Resolve a short or full hex SHA to one full commit of a repository, without
 * a shell. Split out of `service.mjs` so that file stays within its budget.
 *
 * @module features/pilot/git-commit
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { RoadmapError } from '../../core/errors.mjs'
import { fail } from './errors.mjs'

const execFileAsync = promisify(execFile)

export async function resolveGitCommit(gitDir, commit, timeoutMs = 5000) {
  if (typeof commit !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(commit.trim())) {
    throw fail('pilot-gate-unmet', 'commit must be a 7–64 character hex SHA.')
  }
  const normalized = commit.trim().toLowerCase()
  try {
    const { stdout } = await execFileAsync('git', ['--git-dir', gitDir, 'rev-parse', `--disambiguate=${normalized}`], {
      timeout: timeoutMs,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    })
    const names = stdout.split('\n').map(line => line.trim()).filter(line => /^[0-9a-f]{40,64}$/.test(line))
    if (names.length === 0 || names.length > 16) throw fail('pilot-gate-unmet', `Commit ${commit} is not in this repository.`)
    const checks = await Promise.all(names.map(async (sha) => {
      try {
        const res = await execFileAsync('git', ['--git-dir', gitDir, 'cat-file', '-t', sha], {
          timeout: timeoutMs,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        })
        return res.stdout.trim() === 'commit' ? sha : null
      } catch {
        return null
      }
    }))
    const commits = checks.filter(Boolean)
    if (commits.length !== 1) throw fail('pilot-gate-unmet', `Commit ${commit} does not unambiguously name one commit.`)
    return commits[0]
  } catch (error) {
    if (error instanceof RoadmapError) throw error
    if (error?.code === 1 || error?.code === 128) throw fail('pilot-gate-unmet', `Commit ${commit} is not in this repository.`)
    throw error
  }
}

/** The commit a branch points at, or null when the branch is gone. */
export async function branchHead(gitDir, branch, timeoutMs = 5000) {
  if (typeof branch !== 'string' || branch === '') return null
  try {
    const { stdout } = await execFileAsync('git', ['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], {
      timeout: timeoutMs,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    })
    const head = stdout.trim()
    return /^[0-9a-f]{40,64}$/.test(head) ? head : null
  } catch {
    return null
  }
}
