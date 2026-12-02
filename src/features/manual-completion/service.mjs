/**
 * Manual completion (spec 2026-12-02-mark-task-done-design): a human records
 * work finished outside the board. The ledger owns the transition and its
 * preconditions; this service adds the roadmap guard and writes through the
 * kernel's one serialized commit path, so the checked state and the written
 * event cannot drift apart.
 */
import { fail } from '../../core/errors.mjs'
import { refuseDroppedMilestone } from './guard.mjs'

/** @param {unknown} value @returns {string} */
function taskIdOf(value) {
  const id = String(value ?? '').trim()
  if (id === '') throw fail('unknown-task', 'taskId is required')
  return id
}

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 */
export function extendService(kernel) {
  return {
    /**
     * Mark one unclaimed To Do task Done. No branch is merged or cleaned up,
     * and no claim, review, or QA report is invented.
     * @param {{ projectId: string, taskId: string }} input
     */
    async markTaskDone({ projectId, taskId }) {
      const id = taskIdOf(taskId)
      return kernel.commit(projectId, [{ kind: 'mark-done', taskId: id, actor: 'human' }], (record, roadmap) => {
        // Fail closed: without the snapshot this commit read, the milestone cannot be checked.
        if (roadmap === undefined || roadmap === null) throw new Error('manual-completion: commit passed no roadmap snapshot')
        const verdict = refuseDroppedMilestone({ milestones: roadmap.telemetry?.parsed?.milestones, index: roadmap.index }, id)
        if (verdict.ok !== true) {
          throw fail('milestone-dropped', `task ${id} is in dropped milestone ${verdict.milestoneId}; restore the milestone first`)
        }
      })
    },
  }
}
