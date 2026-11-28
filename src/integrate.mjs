/**
 * Merge an approved task's branch into the base branch and clean up
 * (docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md §2):
 * preflight → rebase → check → merge --no-ff → cleanup → record.
 * One integration runs per project; it continues after the HTTP answer and
 * reports its step through `service.setIntegrating`.
 */
import { execFile } from 'node:child_process'

import { fail } from './errors.mjs'
import * as gitModule from './git.mjs'
import { DETAIL_MAX } from './ledger.mjs'

/** The end of a long text, at most `max` characters. */
export function tail(text, max = DETAIL_MAX) {
  const value = String(text ?? '')
  return value.length <= max ? value : `…${value.slice(-(max - 1))}`
}

/**
 * Run the project's check in a shell in `cwd`. Never throws.
 * @param {string} command @param {string} cwd @param {{ timeoutMs: number }} options
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export function runCheck(command, cwd, { timeoutMs }) {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', command], { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`
      if (error === null) return resolve({ ok: true, output: tail(output) })
      const reason = error.killed || error.signal ? `timed out after ${timeoutMs} ms` : `exit code ${String(error.code)}`
      resolve({ ok: false, output: tail(`${reason}\n${output}`) })
    })
  })
}

/** @param {{ message?: string, conflicts: string[] }} result */
const conflictDetail = result => [result.message, ...result.conflicts.map(file => `conflict: ${file}`)].filter(Boolean).join('\n')

/** @param {{ exists: boolean, branch: string|null, dirty: string[], operation: string|null }} status @param {string} branch */
function notReady(status, branch) {
  if (status.operation !== null) return `a ${status.operation} is in progress`
  if (status.branch !== branch) return `it is on ${status.branch ?? 'a detached HEAD'}, not ${branch}`
  if (status.dirty.length > 0) return `it has uncommitted changes: ${status.dirty.slice(0, 10).join(', ')}`
  return null
}

/**
 * @param {object} options
 * @param {any} options.service RoadmapService
 * @param {{ gitTimeoutMs: number, verifyTimeoutMs: number }} options.config
 * @param {typeof gitModule} [options.git]
 * @param {typeof runCheck} [options.check]
 * @param {{ warn?: Function }} [options.logger]
 */
export function createIntegrator({ service, config, git = gitModule, check = runCheck, logger } = {}) {
  const gitOptions = { timeoutMs: config.gitTimeoutMs }
  /** @type {Map<string, Promise<void>>} */
  const running = new Map()

  /**
   * Check the board side, then start the run in the background.
   * @param {string} projectId @param {string} taskId @param {'approve'|'merge'} mode
   * @returns {Promise<boolean>} false when the task has no own branch (approve only)
   */
  async function begin(projectId, taskId, mode) {
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    const { task, project } = await service.integrationTarget({ projectId, taskId })
    const wanted = mode === 'approve' ? 'review' : 'done'
    if (task.status !== wanted) throw fail('invalid-transition', `Task ${task.id} is ${task.status}, not ${wanted}.`)
    if (task.target === null || task.target.branch === project.baseBranch) {
      if (mode === 'approve') return false
      throw fail('not-integrable', `Task ${task.id} has no branch of its own to merge.`)
    }
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    service.setIntegrating(projectId, { taskId: task.id, step: 'preflight' })
    const job = run(projectId, task, project, mode)
      .catch(error => logger?.warn?.(`roadmap-board: merging ${task.id} failed: ${String(error?.stack ?? error)}`))
      .finally(() => {
        running.delete(projectId)
        service.setIntegrating(projectId, null)
      })
    running.set(projectId, job)
    return true
  }

  /** @param {string} projectId @param {any} task @param {{ commonDir: string, baseBranch: string, verifyCommand: string }} project @param {'approve'|'merge'} mode */
  async function run(projectId, task, project, mode) {
    const { branch, worktree } = task.target
    const base = project.baseBranch
    const step = name => service.setIntegrating(projectId, { taskId: task.id, step: name })
    const record = (outcome, text, extra = {}) => service.recordIntegration({ projectId, taskId: task.id, outcome, text, ...extra })

    const root = git.mainWorktreeRoot(project.commonDir)
    if (root === null) return record('blocked', 'The repository has no main working tree (bare repository). Nothing was changed.')
    const main = await git.worktreeStatus(root, gitOptions)
    const mainProblem = notReady(main, base)
    if (mainProblem !== null) return record('blocked', `The main working tree ${root} is not ready: ${mainProblem}. Nothing was changed.`)
    if (await git.branchHead(root, branch, gitOptions) === null) return record('blocked', `Branch ${branch} does not exist. Nothing was changed.`)
    const tree = typeof worktree === 'string' && worktree !== '' ? await git.worktreeStatus(worktree, gitOptions) : { exists: false }
    if (tree.exists) {
      const problem = notReady(/** @type {any} */ (tree), branch)
      if (problem !== null) return record('blocked', `The task worktree ${worktree} is not ready: ${problem}. Nothing was changed.`)
    }

    const already = await git.isAncestor(root, branch, base, gitOptions)
    let rebased = false
    if (!already && tree.exists) {
      step('rebase')
      const result = await git.rebaseOnto(worktree, base, gitOptions)
      if (!result.ok) return record('conflict', `Rebasing ${branch} onto ${base} stopped; it was aborted and nothing changed.`, { detail: conflictDetail(result) })
      rebased = result.changed
    }
    if (rebased && project.verifyCommand !== '') {
      step('check')
      const checked = await check(project.verifyCommand, worktree, { timeoutMs: config.verifyTimeoutMs })
      if (!checked.ok) return record('check-failed', `The check failed after rebasing ${branch} onto ${base}; nothing was merged. The branch keeps the rebase.`, { detail: checked.output })
    }

    let commit
    if (already) {
      commit = await git.branchHead(root, base, gitOptions)
    } else {
      step('merge')
      const merged = await git.mergeNoFf(root, branch, `Merge ${task.id} ${task.title}`, gitOptions)
      if (!merged.ok) return record('conflict', `Merging ${branch} into ${base} stopped; it was aborted.`, { detail: conflictDetail(merged) })
      commit = merged.commit
    }

    step('cleanup')
    const notes = []
    if (tree.exists) {
      const removed = await git.removeWorktree(root, worktree, gitOptions)
      notes.push(removed.ok ? `Removed worktree ${worktree}.` : `Kept worktree ${worktree}: ${removed.message}`)
    }
    const deleted = await git.deleteBranch(root, branch, gitOptions)
    notes.push(deleted.ok ? `Deleted branch ${branch}.` : `Kept branch ${branch}: ${deleted.message}`)

    await record('merged', already ? `${branch} was already in ${base}.` : `Merged ${branch} into ${base} as ${String(commit).slice(0, 7)}.`, { commit, detail: notes.join('\n') })
    if (mode === 'approve') {
      try {
        await service.approve({ projectId, taskId: task.id, merged: { base, commit, notes } })
      } catch (error) {
        logger?.warn?.(`roadmap-board: ${task.id} was merged but could not be approved: ${String(error?.message ?? error)}`)
      }
    }
  }

  return {
    /** @param {{ projectId: string, taskId: string }} op @returns {Promise<boolean>} */
    approve: ({ projectId, taskId }) => begin(String(projectId), String(taskId), 'approve'),
    /** @param {{ projectId: string, taskId: string }} op */
    async merge({ projectId, taskId }) {
      await begin(String(projectId), String(taskId), 'merge')
    },
    /** Resolves when the project's running integration (if any) has finished. */
    settled: projectId => running.get(String(projectId)) ?? Promise.resolve(),
  }
}
