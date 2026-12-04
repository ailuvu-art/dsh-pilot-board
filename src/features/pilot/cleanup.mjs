import * as gitModule from '../../core/git.mjs'
import { applyCleanup, applyCleanupDismiss, cleanupKept, expectCleanupNeeded, expectPhase } from './model.mjs'

const messageOf = error => String(error?.message ?? error)

/**
 * Teardown of a merged pilot (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md §4):
 * record what the merge pipeline and the session archive left, then retry or
 * dismiss only those items. Nothing here forces: Git refuses dirty trees and
 * unmerged branches, and the registry refuses a busy session.
 */
export function createPilotCleanup({ kernel, requirePilot, saveRow, pilotPorts, pilotProject, git = gitModule, gitTimeoutMs = 5000 }) {
  const gitOptions = { timeoutMs: gitTimeoutMs }

  /** Archive outside `kernel.serialize`: the archive event re-enters the service (releaseSession). */
  async function archiveSession(id) {
    const archive = pilotPorts.sessions?.archive
    if (typeof archive !== 'function') return { state: 'kept', id, message: 'Session archiving is unavailable on this Host.' }
    try {
      const result = await archive(id)
      return result?.ok === true ? { state: 'removed', id } : { state: 'kept', id, message: String(result?.message || 'The session could not be archived.') }
    } catch (error) {
      return { state: 'kept', id, message: messageOf(error) }
    }
  }

  async function retryWorktree(root, project, row, item) {
    try {
      const tree = await git.integrationWorktree(root, item.path, project.commonDir, row.branch, gitOptions)
      if (tree === null) return { state: 'removed', path: item.path }
      if (tree === false) return { ...item, message: `${item.path} is not the registered worktree of ${row.branch}; it was left alone.` }
      const status = await git.worktreeStatus(tree, gitOptions)
      if (status.operation !== null) return { ...item, message: `A ${status.operation} is in progress.` }
      if (status.dirty.length > 0) return { ...item, message: `It has uncommitted changes: ${status.dirty.slice(0, 10).join(', ')}` }
      const removed = await git.removeWorktree(root, tree, gitOptions)
      return removed.ok ? { state: 'removed', path: item.path } : { ...item, message: removed.message }
    } catch (error) {
      return { ...item, message: messageOf(error) }
    }
  }

  async function retryBranch(root, project, item) {
    try {
      const head = await git.branchHead(root, item.name, gitOptions)
      if (head === null) return { state: 'removed', name: item.name }
      if (!(await git.commitInBranch(root, head, project.baseBranch, gitOptions))) {
        return { ...item, message: `${item.name} has commits that are not in ${project.baseBranch}; it was kept.` }
      }
      const deleted = await git.deleteBranch(root, item.name, gitOptions)
      return deleted.ok ? { state: 'removed', name: item.name } : { ...item, message: deleted.message }
    } catch (error) {
      return { ...item, message: messageOf(error) }
    }
  }

  /** After a verified merge: archive the session, then record the per-item result. */
  async function pilotRecordCleanup({ pilotId, cleanup }) {
    const row = await requirePilot(pilotId)
    expectPhase(row, ['done'], 'recording cleanup')
    const missing = 'The merge reported no cleanup result.'
    const worktree = cleanup?.worktree ?? { state: 'kept', path: row.worktree, message: missing }
    const branch = cleanup?.branch ?? { state: 'kept', name: row.branch, message: missing }
    const session = await archiveSession(row.sessionId)
    return kernel.serialize(row.projectId, async () =>
      saveRow(applyCleanup(await requirePilot(pilotId), { worktree, branch, session }, kernel.now())))
  }

  /** Retry only the kept items; approving the merge already authorised exactly these names. */
  async function pilotRetryCleanup({ pilotId }) {
    const row = await requirePilot(pilotId)
    expectCleanupNeeded(row)
    kernel.assertNotIntegrating(row.projectId)
    const kept = new Set(cleanupKept(row.cleanup))
    const session = kept.has('session') ? await archiveSession(row.sessionId) : row.cleanup.session
    return kernel.serialize(row.projectId, async () => {
      const current = await requirePilot(pilotId)
      expectCleanupNeeded(current)
      // Again under the lock: a merge reserves inside serialize, so one may have started since the early check.
      kernel.assertNotIntegrating(current.projectId)
      const project = pilotProject(current.projectId)
      const root = git.mainWorktreeRoot(project.commonDir)
      const next = { ...current.cleanup, session }
      const noRoot = 'The repository has no main working tree.'
      if (kept.has('worktree')) next.worktree = root === null ? { ...next.worktree, message: noRoot } : await retryWorktree(root, project, current, next.worktree)
      if (kept.has('branch')) next.branch = root === null ? { ...next.branch, message: noRoot } : await retryBranch(root, project, next.branch)
      return saveRow(applyCleanup(current, next, kernel.now(), 'human'))
    })
  }

  async function pilotDismissCleanup({ pilotId }) {
    const row = await requirePilot(pilotId)
    return kernel.serialize(row.projectId, async () =>
      saveRow(applyCleanupDismiss(await requirePilot(pilotId), {}, kernel.now())))
  }

  return { pilotRecordCleanup, pilotRetryCleanup, pilotDismissCleanup }
}
