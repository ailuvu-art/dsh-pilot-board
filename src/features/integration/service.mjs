/**
 * Merge an approved task's branch into the base branch and clean up
 * (docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md §2):
 * preflight → rebase → check → merge --no-ff → cleanup → record.
 * One integration runs per project; it continues after the HTTP answer and
 * reports its step through `service.setIntegrating`.
 */
import { fail } from '../../core/errors.mjs'
import * as gitModule from '../../core/git.mjs'
import { runCheck, runMergePipeline, tail } from '../../core/integrate.mjs'

export { runCheck, tail }

/**
 * @param {object} options
 * @param {any} options.service RoadmapService
 * @param {{ gitTimeoutMs: number, verifyTimeoutMs: number }} options.config
 * @param {typeof gitModule} [options.git]
 * @param {typeof runCheck} [options.check]
 * @param {{ warn?: Function }} [options.logger]
 * @param {(projectId: string, label: string) => Promise<void>} [options.onMerged]
 */
export function createIntegrator({ service, config, git = gitModule, check = runCheck, logger, onMerged } = {}) {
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
    // Inside the project write slot the setting is settled: a settings write
    // queued before this reservation has run, so origin mode is seen as it is.
    const target = await service.reserveIntegration({ projectId, taskId, mode, confirmation, unavailable: () => stopped,
      guard: () => {
        if (service.forgeSyncModeOf?.(projectId) === 'origin') {
          throw fail('forge-merge-required', 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.')
        }
      } })
    if (target === null) return false
    const { task, project, verificationPending } = target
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

    let cancelled = false
    const result = await runMergePipeline({
      project, target: { branch, worktree, mergeTitle: `Merge ${task.id} ${task.title}` }, verificationPending,
      config, git, check, checks, halted, onStep: step,
      missingBranchMessage: `Branch ${branch} does not exist. Nothing was changed. If it was merged by hand, approve without merging.`,
      mergedEarlier: (root, base) => mergedEarlier(root, task, base),
      onPendingVerification: () => record('blocked', 'Verification is pending if the rebase changes the task branch.', { verificationPending: true }),
      revalidate: async () => {
        const { task: current, project: currentProject } = await service.integrationTarget({ projectId, taskId: task.id })
        if (current.status !== wanted) {
          logger?.warn?.(`roadmap-board: not merging ${task.id}: task ${task.id} is ${current.status}, not ${wanted}. Nothing was merged.`)
          cancelled = true
          return false
        }
        return current.integrationToken === task.integrationToken && currentProject.commonDir === project.commonDir &&
          currentProject.baseBranch === base && currentProject.verifyCommand === project.verifyCommand &&
          current.target?.branch === branch && current.target?.worktree === worktree
      },
      onVerifiedMerge: async ({ commit, summary, notes }) => {
        try {
          await record('merged', summary, { commit, detail: notes.join('\n'), verificationPending: false })
          return true
        } catch (error) {
          logger?.warn?.(`roadmap-board: could not record verified merge of ${task.id}; cleanup skipped: ${String(error?.message ?? error)}`)
          return false
        }
      },
    })
    const { outcome, text, detail, commit, notes } = result
    if (cancelled || outcome === 'halted') return
    const extra = { ...(detail === undefined ? {} : { detail }),
      ...(result.verificationPending === undefined ? {} : { verificationPending: result.verificationPending }) }
    if (outcome !== 'merged' && outcome !== 'already-merged') return record(outcome, text, extra)
    if (detail !== undefined) {
      await record('merged', text, { ...extra, commit }).catch(error => {
        logger?.warn?.(`roadmap-board: could not record cleanup details for ${task.id}: ${String(error?.message ?? error)}`)
      })
    }
    const approved = await approveMerged(projectId, task, mode, { base, commit, notes })
    if (approved && typeof onMerged === 'function') {
      try {
        await onMerged(projectId, `${task.id} ${task.title}`)
      } catch (error) {
        logger?.warn?.(`roadmap-board: post-merge auto-sync failed for ${task.id}: ${String(error?.message ?? error)}`)
      }
    }
  }

  /**
   * Whether the task's last integration merged a commit that the base branch still contains.
   * @param {string} root @param {any} task @param {string} base
   */
  async function mergedEarlier(root, task, base) {
    const last = task.integration
    if (last?.outcome !== 'merged' || typeof last.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(last.commit)) return null
    return await git.commitInBranch(root, last.commit, base, gitOptions) ? { commit: last.commit } : null
  }

  /**
   * In approve mode, approve the merged task. A failure leaves it in review, and a retry only approves.
   * @param {string} projectId @param {any} task @param {'approve'|'merge'} mode
   * @param {{ base: string, commit: string, notes: string[] }} merged
   */
  async function approveMerged(projectId, task, mode, merged) {
    if (mode !== 'approve') return true
    try {
      await service.approve({ projectId, taskId: task.id, merged })
      return true
    } catch (error) {
      logger?.warn?.(`roadmap-board: ${task.id} was merged but could not be approved: ${String(error?.message ?? error)}`)
      return false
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
