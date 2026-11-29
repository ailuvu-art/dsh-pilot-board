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
   * @param {string} projectId @param {string} taskId @param {'approve'|'merge'} mode @param {string|undefined} confirmation
   * @returns {Promise<boolean>} false when the task has no own branch (approve only)
   */
  async function begin(projectId, taskId, mode, confirmation) {
    if (stopped) throw fail('integration-unavailable', 'The board is shutting down; merging is not available until it restarts.')
    const { task, project, verificationPending } = await service.integrationTarget({ projectId, taskId }, { cached: true })
    const wanted = mode === 'approve' ? 'review' : 'done'
    if (task.status !== wanted) throw fail('invalid-transition', `Task ${task.id} is ${task.status}, not ${wanted}.`)
    if (task.target === null || task.target.branch === project.baseBranch) {
      if (mode === 'approve' && confirmation === undefined) return false
      if (mode === 'approve') throw fail('integration-confirmation-required', 'The task no longer matches the confirmed integration. Reopen the confirmation.')
      throw fail('not-integrable', `Task ${task.id} has no branch of its own to merge.`)
    }
    if (stopped) throw fail('integration-unavailable', 'The board is shutting down; merging is not available until it restarts.')
    if (running.has(projectId)) throw fail('integration-running', 'Another task of this project is being merged; wait for it to finish.')
    if (typeof confirmation !== 'string' || confirmation !== task.integrationToken) {
      throw fail('integration-confirmation-required', 'The confirmation is missing or outdated. Reopen the confirmation and review it again.')
    }
    service.setIntegrating(projectId, { taskId: task.id, step: 'preflight' })
    const job = run(projectId, task, project, mode, verificationPending)
      .catch(async error => {
        logger?.warn?.(`roadmap-board: merging ${task.id} failed: ${String(error?.stack ?? error)}`)
        try {
          await service.recordIntegration({ projectId, taskId: task.id, outcome: 'blocked', text: 'Integration stopped unexpectedly; inspect Git before retrying.', detail: tail(error?.message ?? error) })
        } catch (recordError) {
          logger?.warn?.(`roadmap-board: could not record integration failure: ${String(recordError?.message ?? recordError)}`)
        }
      })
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
  async function run(projectId, task, project, mode, verificationPending) {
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
    const baseTip = await git.branchHead(root, base, gitOptions)
    const baseMatches = tip => tip !== null && git.checkoutMatches(root, project.commonDir, base, tip, gitOptions)
    if (!(await baseMatches(baseTip))) return record('blocked', 'The base checkout or commit changed. Nothing was merged.')
    let taskTip = await git.branchHead(root, branch, gitOptions)
    const wantedTree = () => worktree ? git.integrationWorktree(root, worktree, project.commonDir, branch, gitOptions) : null
    const tree = await wantedTree()
    if (tree === false) return record('blocked', `Path ${worktree} is not the registered task worktree. Nothing was changed.`)
    const taskMatches = async () => (await git.branchHead(root, branch, gitOptions)) === taskTip &&
      (await wantedTree()) === tree && (tree === null || await git.checkoutMatches(tree, project.commonDir, branch, taskTip, gitOptions))
    if (taskTip === null) {
      if (!verificationPending && await mergedEarlier(root, task, base) && await baseMatches(baseTip)) {
        return approveMerged(projectId, task, mode, { base, commit: task.integration.commit, notes: ['Already merged earlier; nothing else to clean up.'] })
      }
      return record('blocked', `Branch ${branch} does not exist. Nothing was changed. If it was merged by hand, approve without merging.`)
    }
    if (tree !== null) {
      const problem = notReady(await git.worktreeStatus(tree, gitOptions), branch)
      if (problem !== null) return record('blocked', `The task worktree ${worktree} is not ready: ${problem}. Nothing was changed.`)
    }

    const already = await git.commitInBranch(root, taskTip, base, gitOptions)
    if (!already && tree !== null) {
      if (halted('rebase')) return
      step('rebase')
      if (!(await baseMatches(baseTip)) || !(await taskMatches())) return record('blocked', 'The base or task checkout changed before rebase.')
      // Persist the debt before Git may rewrite the branch (including unload or an uncertain Git failure).
      const mayRewrite = !(await git.commitInBranch(root, baseTip, branch, gitOptions))
      if (mayRewrite && project.verifyCommand !== '' && !verificationPending) {
        await record('blocked', 'Verification is pending if the rebase changes the task branch.', { verificationPending: true })
      }
      if (halted('rebase')) return
      if (!(await baseMatches(baseTip)) || !(await taskMatches())) return record('blocked', 'The base or task checkout changed before rebase.')
      const result = await git.rebaseOnto(tree, base, { ...gitOptions, commonDir: project.commonDir, baseTip, taskTip, taskBranch: branch })
      if (!result.ok) return record('conflict', `Rebasing ${branch} onto ${base} stopped; it was aborted and nothing changed.`, { detail: conflictDetail(result), verificationPending: Boolean(verificationPending) })
      verificationPending ||= result.changed && project.verifyCommand !== ''
      taskTip = result.tip
    }
    if (verificationPending && project.verifyCommand !== '') {
      if (tree === null || !(await taskMatches())) return record('blocked', 'Verification is owed, but the registered task worktree or tip is unavailable.')
      if (halted('check')) return
      step('check')
      const controller = new AbortController()
      checks.add(controller)
      let checked
      try {
        checked = await check(project.verifyCommand, tree, { timeoutMs: config.verifyTimeoutMs, signal: controller.signal })
      } finally {
        checks.delete(controller)
      }
      if (halted('the merge')) return
      if (!checked.ok) return record('check-failed', `The check failed after rebasing ${branch} onto ${base}; nothing was merged. The branch keeps the rebase.`, { detail: checked.output, verificationPending: true })
    }

    if (halted('the merge')) return
    const { task: current, project: currentProject } = await service.integrationTarget({ projectId, taskId: task.id })
    if (current.status !== wanted) {
      logger?.warn?.(`roadmap-board: not merging ${task.id}: task ${task.id} is ${current.status}, not ${wanted}. Nothing was merged.`)
      return
    }
    if (current.integrationToken !== task.integrationToken || currentProject.commonDir !== project.commonDir || currentProject.baseBranch !== base || currentProject.verifyCommand !== project.verifyCommand ||
        current.target?.branch !== branch || current.target?.worktree !== worktree || !(await baseMatches(baseTip)) || !(await taskMatches()) ||
        (tree !== null && notReady(await git.worktreeStatus(tree, gitOptions), branch) !== null)) {
      return record('blocked', 'The confirmed settings, base checkout, or task checkout changed. Nothing was merged.')
    }
    if (halted('the merge')) return

    let commit = baseTip
    if (!already) {
      step('merge')
      const merged = await git.mergeNoFf(root, branch, `Merge ${task.id} ${task.title}`, { ...gitOptions, commonDir: project.commonDir, baseBranch: base, baseTip, taskTip })
      if (!merged.ok) return record('conflict', `Merging ${branch} into ${base} stopped; it was aborted.`, { detail: conflictDetail(merged) })
      commit = merged.commit
    }
    if (!(await baseMatches(commit)) || !(await git.commitInBranch(root, taskTip, base, gitOptions))) {
      return record('blocked', 'Could not verify that the base checkout contains the exact task tip; cleanup was skipped.')
    }

    const notes = []
    try {
      step('cleanup')
      if (!(await baseMatches(commit)) || !(await taskMatches()) || !(await git.commitInBranch(root, taskTip, base, gitOptions))) {
        throw new Error('The base or task checkout changed after merge.')
      }
      if (tree !== null) {
        const removed = await git.removeWorktree(root, tree, gitOptions)
        notes.push(removed.ok ? `Removed worktree ${worktree}.` : `Kept worktree ${worktree}: ${removed.message}`)
      }
      const deleted = await git.deleteBranch(root, branch, { ...gitOptions, commonDir: project.commonDir, baseBranch: base, baseTip: commit, taskTip })
      notes.push(deleted.ok ? `Deleted branch ${branch}.` : `Kept branch ${branch}: ${deleted.message}`)
    } catch (error) {
      notes.push(`Cleanup stopped: ${String(error?.message ?? error)}`)
    }
    await record('merged', already ? `${branch} was already in ${base}.` : `Merged ${branch} into ${base} as ${String(commit).slice(0, 7)}.`, { commit, detail: notes.join('\n'), verificationPending: false })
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
    /** @param {{ projectId: string, taskId: string, confirmation?: string }} op @returns {Promise<boolean>} */
    approve: ({ projectId, taskId, confirmation }) => begin(String(projectId), String(taskId), 'approve', confirmation),
    /** @param {{ projectId: string, taskId: string, confirmation?: string }} op */
    async merge({ projectId, taskId, confirmation }) {
      await begin(String(projectId), String(taskId), 'merge', confirmation)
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
