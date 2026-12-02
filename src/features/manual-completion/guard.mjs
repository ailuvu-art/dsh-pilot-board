/**
 * The roadmap guard for manual completion. Pure: no I/O, no ledger.
 *
 * The view shows a dropped milestone's To Do tasks as `dropped`, but the
 * ledger only sees `todo`, so the ledger cannot refuse them. The guard runs
 * inside the same serialized commit, on the roadmap snapshot that commit read.
 */

/**
 * Whether `taskId` may be completed: its milestone must exist and not be dropped.
 * @param {{ milestones?: Array<{ id: string, dropped?: unknown }>, index?: Map<string, { milestoneId?: string }> }} snapshot
 * @param {string} taskId
 * @returns {{ ok: boolean, milestoneId: string|null }} `milestoneId` names the dropped milestone when refused
 */
export function refuseDroppedMilestone({ milestones, index } = {}, taskId) {
  const list = Array.isArray(milestones) ? milestones : []
  const milestoneId = index?.get?.(taskId)?.milestoneId
  if (typeof milestoneId !== 'string' || milestoneId === '') return { ok: true, milestoneId: null }
  const milestone = list.find(item => item?.id === milestoneId)
  if (milestone === undefined) return { ok: true, milestoneId: null }
  return milestone.dropped === null || milestone.dropped === undefined ? { ok: true, milestoneId: null } : { ok: false, milestoneId }
}
