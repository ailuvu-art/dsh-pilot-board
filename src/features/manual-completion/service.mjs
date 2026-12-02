/**
 * Manual completion (spec 2026-12-02-mark-task-done-design): a human records
 * work finished outside the board. The ledger owns the transition; this
 * service adds the roadmap guard (a dropped milestone is never completed) and
 * writes through the kernel's one serialized commit path, so the checked
 * state and the written event cannot drift apart.
 */
import { fail } from '../../core/errors.mjs'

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
      return kernel.commit(projectId, [{ kind: 'mark-done', taskId: id, actor: 'human' }], (_record, { telemetry, index } = {}) => {
        // The view shows a dropped milestone's todo task as dropped; the ledger only
        // sees `todo`, so the milestone guard belongs here, with the roadmap in hand.
        const milestoneId = index?.get?.(id)?.milestoneId
        const milestones = telemetry?.parsed?.milestones ?? []
        const milestone = milestones.find(item => item.id === milestoneId)
        if (milestone?.dropped) {
          throw fail('milestone-dropped', `task ${id} is in dropped milestone ${milestoneId}; restore the milestone first`)
        }
      })
    },
  }
}
