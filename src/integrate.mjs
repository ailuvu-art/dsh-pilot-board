/**
 * Merge an approved task's branch into the base branch and clean up
 * (docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md §2):
 * preflight → rebase → check → merge --no-ff → cleanup → record.
 * One integration runs per project; it continues after the HTTP answer and
 * reports its step through `service.setIntegrating`.
 */
import { spawn } from 'node:child_process'

import { fail } from './errors.mjs'
import * as gitModule from './git.mjs'
import { DETAIL_MAX } from './ledger.mjs'

/** Most output a check may print before it is stopped. */
const CHECK_OUTPUT_MAX = 16 * 1024 * 1024

/** A failure reason followed by as much of the output's end as fits. @param {string} reason @param {string} output */
const failure = (reason, output) => ({ ok: false, output: `${reason}\n${tail(output, DETAIL_MAX - reason.length - 1)}` })

/** The end of a long text, at most `max` characters. */
export function tail(text, max = DETAIL_MAX) {
  const value = String(text ?? '')
  return value.length <= max ? value : `…${value.slice(-(max - 1))}`
}

/**
 * Run the project's check in a shell in `cwd`. Never throws.
 * @param {string} command @param {string} cwd @param {{ timeoutMs: number, signal?: AbortSignal }} options
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export function runCheck(command, cwd, { timeoutMs, signal }) {
  return new Promise((resolve) => {
    /** @type {string|null} why the run was stopped early */
    let stopped = null
    let settled = false
    let size = 0
    let stdout = ''
    let stderr = ''
    const finish = (/** @type {{ ok: boolean, output: string }} */ result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    let child
    try {
      // Own process group, so a timeout also stops anything the check started.
      child = spawn('/bin/sh', ['-c', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      return resolve(failure(`could not start: ${String(error?.message ?? error)}`, ''))
    }
    const stop = (/** @type {string} */ reason) => {
      if (stopped !== null) return
      stopped = reason
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if (error?.code !== 'ESRCH') child.kill('SIGKILL')
      }
    }
    const timer = setTimeout(() => stop(`timed out after ${timeoutMs} ms`), timeoutMs)
    const onAbort = () => stop('stopped')
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    // Decoded streams keep a multi-byte character split across chunks whole;
    // the cap therefore counts characters (UTF-16 code units).
    const collect = (/** @type {'out'|'err'} */ stream) => (/** @type {string} */ chunk) => {
      if (stopped !== null) return
      size += chunk.length
      if (size > CHECK_OUTPUT_MAX) return stop('output exceeded 16 MB')
      if (stream === 'out') stdout += chunk
      else stderr += chunk
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', collect('out'))
    child.stderr.on('data', collect('err'))
    child.on('error', error => finish(failure(`could not start: ${String(error?.message ?? error)}`, `${stdout}${stderr}`)))
    child.on('close', (code, signal) => {
      const output = `${stdout}${stderr}`
      if (stopped !== null) return finish(failure(stopped, output))
      if (code === 0) return finish({ ok: true, output: tail(output) })
      finish(failure(code === null ? `killed by ${signal}` : `exit code ${code}`, output))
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
  /** Set by stop(): runs that have not merged yet stop before their next step. */
  let stopped = false
  /** @type {Set<AbortController>} aborts the running checks on stop() */
  const checks = new Set()

  /**
   * Check the board side, then start the run in the background.
   * @param {string} projectId @param {string} taskId @param {'approve'|'merge'} mode
   * @returns {Promise<boolean>} false when the task has no own branch (approve only)
   */
  async function begin(projectId, taskId, mode) {
    if (stopped) throw fail('integration-unavailable', 'The board is shutting down; merging is not available until it restarts.')
    const { task, project } = await service.integrationTarget({ projectId, taskId })
    const wanted = mode === 'approve' ? 'review' : 'done'
    if (task.status !== wanted) throw fail('invalid-transition', `Task ${task.id} is ${task.status}, not ${wanted}.`)
    if (task.target === null || task.target.branch === project.baseBranch) {
      if (mode === 'approve') return false
      throw fail('not-integrable', `Task ${task.id} has no branch of its own to merge.`)
    }
    if (stopped) throw fail('integration-unavailable', 'The board is shutting down; merging is not available until it restarts.')
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    service.setIntegrating(projectId, { taskId: task.id, step: 'preflight' })
    const job = run(projectId, task, project, mode)
      .catch(error => logger?.warn?.(`roadmap-board: merging ${task.id} failed: ${String(error?.stack ?? error)}`))
      .finally(() => {
        running.delete(projectId)
        try {
          service.setIntegrating(projectId, null)
        } catch (error) {
          logger?.warn?.(`roadmap-board: clearing the merge progress of ${task.id} failed: ${String(error?.message ?? error)}`)
        }
      })
      .catch(() => {})
    running.set(projectId, job)
    return true
  }

  /** @param {string} projectId @param {any} task @param {{ commonDir: string, baseBranch: string, verifyCommand: string }} project @param {'approve'|'merge'} mode */
  async function run(projectId, task, project, mode) {
    const { branch, worktree } = task.target
    const base = project.baseBranch
    const step = name => service.setIntegrating(projectId, { taskId: task.id, step: name })
    const record = (outcome, text, extra = {}) => service.recordIntegration({ projectId, taskId: task.id, outcome, text, ...extra })
    const wanted = mode === 'approve' ? 'review' : 'done'
    /** Whether stop() was called; nothing has merged yet, so the run ends without acting. @param {string} before */
    const halted = (before) => {
      if (!stopped) return false
      logger?.warn?.(`roadmap-board: merging ${task.id} stopped before ${before}: the plugin is unloading. Nothing was merged.`)
      return true
    }

    if (halted('preflight')) return

    const root = git.mainWorktreeRoot(project.commonDir)
    if (root === null) return record('blocked', 'The repository has no main working tree (bare repository). Nothing was changed.')
    const main = await git.worktreeStatus(root, gitOptions)
    const mainProblem = notReady(main, base)
    if (mainProblem !== null) return record('blocked', `The main working tree ${root} is not ready: ${mainProblem}. Nothing was changed.`)
    if (await git.branchHead(root, branch, gitOptions) === null) {
      // A retry after a merge whose approval failed: only the approval is left (spec §2).
      if (await mergedEarlier(root, task, base)) {
        return approveMerged(projectId, task, mode, { base, commit: task.integration.commit, notes: ['Already merged earlier; nothing else to clean up.'] })
      }
      return record('blocked', `Branch ${branch} does not exist. Nothing was changed. If it was merged by hand, approve without merging.`)
    }
    const tree = typeof worktree === 'string' && worktree !== '' ? await git.worktreeStatus(worktree, gitOptions) : { exists: false }
    if (tree.exists) {
      const problem = notReady(/** @type {any} */ (tree), branch)
      if (problem !== null) return record('blocked', `The task worktree ${worktree} is not ready: ${problem}. Nothing was changed.`)
    }

    const already = await git.isAncestor(root, branch, base, gitOptions)
    let rebased = false
    if (!already && tree.exists) {
      if (halted('rebase')) return
      step('rebase')
      const result = await git.rebaseOnto(worktree, base, gitOptions)
      if (!result.ok) return record('conflict', `Rebasing ${branch} onto ${base} stopped; it was aborted and nothing changed.`, { detail: conflictDetail(result) })
      rebased = result.changed
    }
    if (rebased && project.verifyCommand !== '') {
      if (halted('check')) return
      step('check')
      const controller = new AbortController()
      checks.add(controller)
      let checked
      try {
        checked = await check(project.verifyCommand, worktree, { timeoutMs: config.verifyTimeoutMs, signal: controller.signal })
      } finally {
        checks.delete(controller)
      }
      if (halted('the merge')) return
      if (!checked.ok) return record('check-failed', `The check failed after rebasing ${branch} onto ${base}; nothing was merged. The branch keeps the rebase.`, { detail: checked.output })
    }

    // The board may have moved on meanwhile; a merge is only recorded in the wanted state.
    if (halted('the merge')) return
    const { task: current } = await service.integrationTarget({ projectId, taskId: task.id })
    if (current.status !== wanted) {
      logger?.warn?.(`roadmap-board: not merging ${task.id}: task ${task.id} is ${current.status}, not ${wanted}. Nothing was merged.`)
      return
    }
    if (halted('the merge')) return

    // From here on the run is not interrupted: merge, cleanup, record and approve belong together.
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
    await approveMerged(projectId, task, mode, { base, commit, notes })
  }

  /**
   * Whether the task's last integration merged a commit that the base branch still contains.
   * @param {string} root @param {any} task @param {string} base
   */
  async function mergedEarlier(root, task, base) {
    const last = task.integration
    if (last?.outcome !== 'merged' || typeof last.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(last.commit)) return false
    return git.commitInBranch(root, last.commit, base, gitOptions)
  }

  /**
   * In approve mode, approve the merged task. A failure leaves it in review, and a retry only approves.
   * @param {string} projectId @param {any} task @param {'approve'|'merge'} mode
   * @param {{ base: string, commit: string, notes: string[] }} merged
   */
  async function approveMerged(projectId, task, mode, merged) {
    if (mode !== 'approve') return
    try {
      await service.approve({ projectId, taskId: task.id, merged })
    } catch (error) {
      logger?.warn?.(`roadmap-board: ${task.id} was merged but could not be approved: ${String(error?.message ?? error)}`)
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
    /** Resolves when every running integration has finished. */
    settledAll: () => Promise.all([...running.values()]).then(() => {}),
    /**
     * Stop for an unload: runs that have not merged yet end before their next
     * step and their checks are killed; a run past its merge finishes.
     */
    stop() {
      stopped = true
      for (const controller of checks) controller.abort()
    },
  }
}
