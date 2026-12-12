/**
 * Sync mode setting, remote detection, and pushing the base branch to its
 * remote with a recorded outcome and Retry (M17.1; docs/features/origin-sync.md).
 *
 * `local` (the default) behaves exactly as before: nothing is ever pushed.
 * `origin` pushes the base branch after its local commit and never forces, so a
 * rejected or offline push keeps the local commit and records the reason.
 *
 * The `.roadmap/` push (`src/features/project-sync`) takes the non-writing
 * `pushMain` port and writes the outcome in its own record update, so one
 * `kernel.serialize` slot owns the commit and its push result together.
 */
import * as gitModule from '../../core/git.mjs'
import * as gitRemoteModule from '../../core/git-remote.mjs'
import { fail } from './errors.mjs'
import { remoteNameOf, syncModeOf } from '../../core/sync-settings.mjs'
import { isRetryable, pushOutcomeOf, remoteView } from './model.mjs'

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ git?: typeof gitModule, gitRemote?: typeof gitRemoteModule, originSyncPorts?: Record<string, any> }} [deps]
 */
export function extendService(kernel, deps = {}) {
  const git = deps.git ?? gitModule
  const remote = deps.gitRemote ?? gitRemoteModule
  const gitOptions = { timeoutMs: kernel.config.gitTimeoutMs }
  // A real network push gets the integration-sized budget, not the read timeout.
  const pushOptions = { timeoutMs: Math.max(kernel.config.gitTimeoutMs ?? 0, 120_000) }

  /** Probe the record's configured remote (a missing remote is `exists: false`). */
  async function probeRemote(record) {
    const name = remoteNameOf(record)
    return remoteView(name, await remote.remoteUrl(record.commonDir, name, gitOptions))
  }

  /** The status answer shared by `GET /origin` and the push/retry responses. */
  async function statusOf(record) {
    const detected = await probeRemote(record)
    const syncMode = syncModeOf(record)
    return {
      syncMode,
      remoteName: detected.name,
      remote: detected,
      push: pushOutcomeOf(record),
      retryable: syncMode === 'origin' && isRetryable(record),
      configVersion: record.configVersion ?? 1,
    }
  }

  /**
   * Push the record's base branch and return the outcome without writing.
   * Never forces; a rejected, offline, or missing-remote push is a recorded
   * failure, not a throw, so the local commit always survives.
   * @param {any} record
   */
  async function pushMain(record) {
    const branch = record.baseBranch
    const name = remoteNameOf(record)
    let commit = null
    try {
      commit = await git.baseHead(record.commonDir, branch, gitOptions)
    } catch (error) {
      return failure(error, name, branch, commit)
    }
    let outcome
    try {
      if (commit === null) {
        outcome = { ok: false, reason: `Branch ${branch} has no commit to push.` }
      } else {
        const url = await remote.remoteUrl(record.commonDir, name, gitOptions)
        outcome = url === null
          ? { ok: false, reason: `No Git remote "${name}" is configured for this project.` }
          : await remote.pushBranch(record.commonDir, name, branch, pushOptions)
      }
    } catch (error) {
      return failure(error, name, branch, commit)
    }
    return {
      outcome: outcome.ok ? 'pushed' : 'failed',
      reason: outcome.ok ? null : String(outcome.reason ?? 'git push failed').slice(0, 500),
      at: kernel.now(),
      commit,
      branch,
      remote: name,
    }
  }

  /** A push that could not even run (timeout, broken repository) is still a recorded failure. */
  function failure(error, remote, branch, commit) {
    return {
      outcome: 'failed',
      reason: String(error?.message ?? error ?? 'git push failed').slice(0, 500),
      at: kernel.now(),
      commit,
      branch,
      remote,
    }
  }

  /** Store the outcome and answer the board after a manual push or Retry. */
  async function pushAndPublish(projectId) {
    const result = await kernel.serialize(projectId, async () => {
      kernel.assertNotIntegrating(projectId)
      const record = kernel.requireRecord(projectId)
      if (syncModeOf(record) !== 'origin') {
        throw fail('origin-mode-required', 'This project syncs locally; switch it to origin mode to push.', { syncMode: 'local' })
      }
      const push = await pushMain(record)
      await kernel.table.put(projectId, { ...record, originPush: push, updatedAt: push.at })
      return { push: pushOutcomeOf({ originPush: push }), commit: push.commit }
    })
    const view = await kernel.refresh(projectId, { force: true })
    return { ...(await statusOf(kernel.requireRecord(projectId))), commit: result.commit, view }
  }

  if (deps.originSyncPorts && typeof deps.originSyncPorts === 'object') {
    deps.originSyncPorts.pushMain = pushMain
  }

  return {
    /** `GET /projects/:projectId/origin`: the setting, the remote, and the last push outcome. */
    async originStatus(projectId) {
      return statusOf(kernel.requireRecord(projectId))
    },

    /** `POST /projects/:projectId/origin/push`: push the base branch now (origin mode only). */
    originPush: (projectId) => pushAndPublish(projectId),

    /** `POST /projects/:projectId/origin/retry`: push again with the same recorded remote. */
    originRetry(projectId) {
      return pushAndPublish(projectId)
    },
  }
}
